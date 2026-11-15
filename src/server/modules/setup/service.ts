// First-run setup (ARCHITECTURE §9 Bootstrap). On start-up with no users, main.ts generates a
// one-time token, keeps it in memory only and prints it to the log. POST /api/v1/setup with that
// token creates the first admin; after that, setup is closed for good (a restart of a database
// that has users issues no token). `manqi create-admin` is the alternative and the recovery path.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { sql } from 'kysely';
import { AppError } from '../../../shared/errors.ts';
import type { SetupRequest } from '../../../shared/schemas/setup.ts';
import type { Db } from '../../db/connection.ts';
import { createSession, hashPassword, type LoginResult } from '../auth/service.ts';
import { createUser } from '../users/service.ts';

export type SetupState = {
  /** The one-time token while setup is open; null once a user exists. */
  token: string | null;
  /** The finished setup, so a retry of the same op_id returns the same admin. */
  completed: { opId: string; tokenHash: string; userId: string } | null;
};

export function createSetupState(token: string | null = null): SetupState {
  return { token, completed: null };
}

/** 24 URL-safe characters (18 random bytes): copied from the log into the setup page. */
export function newSetupToken(): string {
  return randomBytes(18).toString('base64url');
}

export async function hasUsers(db: Db): Promise<boolean> {
  const row = await db.selectFrom('users').select('id').limit(1).executeTakeFirst();
  return row !== undefined;
}

/**
 * Whether setup is still open. A user created another way since start-up (`manqi create-admin`
 * while the server runs) closes it, so the sign-in page never sends anyone to /setup in vain.
 */
export async function isSetupNeeded(db: Db, state: SetupState): Promise<boolean> {
  if (state.token === null) return false;
  if (await hasUsers(db)) {
    state.token = null;
    return false;
  }
  return true;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Constant-time comparison (of the hashes, so lengths always match). */
function sameToken(given: string, expectedHash: string): boolean {
  return timingSafeEqual(Buffer.from(sha256(given), 'hex'), Buffer.from(expectedHash, 'hex'));
}

const SETUP_COMPLETE_MESSAGE = 'Setup is already complete. Sign in instead.';

export async function completeSetup(
  ctx: { db: Db; now: Date },
  state: SetupState,
  input: SetupRequest,
): Promise<LoginResult> {
  // Idempotent retry: same operation and the same token as the setup that succeeded.
  const done = state.completed;
  if (done && done.opId === input.op_id && sameToken(input.setup_token, done.tokenHash)) {
    return createSession(ctx, done.userId);
  }
  if (state.token === null) throw new AppError('SETUP_COMPLETE', SETUP_COMPLETE_MESSAGE);
  // Taken now: a concurrent request may clear state.token while this one awaits.
  const tokenHash = sha256(state.token);
  if (!sameToken(input.setup_token, tokenHash)) {
    throw new AppError('FORBIDDEN', 'The setup token is wrong. Copy it from the server log.');
  }

  const passwordHash = await hashPassword(input.password);
  const userId = await ctx.db.transaction().execute(async (trx) => {
    // Serializes concurrent setup requests: the second one sees the first admin and stops.
    await sql`lock table users in share row exclusive mode`.execute(trx);
    const existing = await trx.selectFrom('users').select('id').limit(1).executeTakeFirst();
    if (existing) return null;
    const created = await createUser(
      trx,
      // No one is signed in yet: the actor is the system.
      { now: ctx.now, actor: { type: 'system' } },
      {
        email: input.email,
        name: input.name,
        role: 'admin',
        password_hash: passwordHash,
        is_password_temporary: false,
      },
      { via: 'setup' },
    );
    return created.id;
  });

  state.token = null;
  if (userId === null) throw new AppError('SETUP_COMPLETE', SETUP_COMPLETE_MESSAGE);
  state.completed = { opId: input.op_id, tokenHash, userId };
  return createSession(ctx, userId);
}
