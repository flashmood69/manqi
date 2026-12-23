// Passwords and server-side sessions (DECISIONS A-11, ARCHITECTURE §9).
//
// Passwords: crypto.scrypt, stored as `scrypt$N$r$p$<salt b64>$<key b64>` so the parameters can
// be raised later without breaking existing hashes. Sessions: a random 32-byte token lives only
// in the cookie; the database stores its SHA-256. Expiry slides: 14 days after the last use,
// written at most every 5 minutes.

import { createHash, randomBytes, type ScryptOptions, scrypt, timingSafeEqual } from 'node:crypto';
import { AppError } from '../../../shared/errors.ts';
import type { Locale } from '../../../shared/i18n/locales.ts';
import { newId } from '../../../shared/ids.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import { audit } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import { readPermissionSettings } from '../settings/service.ts';

export type AuthContext = { db: Db; now: Date };

export const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
/** A session's expiry is pushed forward only when it was last refreshed longer ago than this. */
export const SESSION_REFRESH_MS = 5 * 60 * 1000;

const SCRYPT = { N: 2 ** 15, r: 8, p: 1 } as const;
const SALT_BYTES = 16;
const KEY_BYTES = 64;
/** Limits for parameters read from a stored hash (bounds memory and CPU of a verification). */
const MAX_N = 2 ** 17;
const MAX_R_P = 16;

function scryptAsync(password: string, salt: Buffer, keyLength: number, options: ScryptOptions) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, keyLength, options, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

/** scrypt needs 128·N·r bytes; Node's default limit (32 MiB) is exactly that for N=2^15, r=8. */
function maxmem(N: number, r: number): number {
  return 256 * N * r;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await scryptAsync(password, salt, KEY_BYTES, {
    ...SCRYPT,
    maxmem: maxmem(SCRYPT.N, SCRYPT.r),
  });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

const HASH_FORMAT = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([A-Za-z0-9+/]+={0,2})\$([A-Za-z0-9+/]+={0,2})$/;

/**
 * False for a wrong password, for any malformed or out-of-bounds stored hash, and for a user
 * without a password (null, B-103 point 6).
 */
export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (stored === null) return false;
  const m = HASH_FORMAT.exec(stored);
  if (!m) return false;
  const [N, r, p] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const isPowerOfTwo = N >= 2 && (N & (N - 1)) === 0;
  if (!isPowerOfTwo || N > MAX_N || r < 1 || r > MAX_R_P || p < 1 || p > MAX_R_P) return false;
  const salt = Buffer.from(m[4] as string, 'base64');
  const expected = Buffer.from(m[5] as string, 'base64');
  const actual = await scryptAsync(password, salt, expected.length, {
    N,
    r,
    p,
    maxmem: maxmem(N, r),
  });
  return timingSafeEqual(actual, expected);
}

/** Verified when the email is unknown, so response time does not reveal which emails exist. */
let dummyHash: Promise<string> | undefined;
function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword(randomBytes(16).toString('hex'));
  return dummyHash;
}

function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export type AuthMethod = 'password' | 'oidc';

/**
 * The session's user. In an SSO session the temporary-password flag reads as false: the
 * password-change gate (B-21) applies to password sessions only (DECISIONS B-103 point 7).
 */
async function loadSessionUser(
  db: Db,
  userId: string,
  method: AuthMethod = 'password',
): Promise<SessionUser> {
  const user = await db
    .selectFrom('users')
    .select(['id', 'email', 'name', 'role', 'is_password_temporary', 'locale'])
    .where('id', '=', userId)
    .executeTakeFirstOrThrow();
  const sites = await db
    .selectFrom('user_sites')
    .select('site_id')
    .where('user_id', '=', userId)
    .orderBy('site_id')
    .execute();
  return {
    ...user,
    is_password_temporary: method === 'password' && user.is_password_temporary,
    site_ids: sites.map((s) => s.site_id),
    // Read with every session, so an admin's change applies to everyone's next request (B-110).
    permission_settings: await readPermissionSettings(db),
  };
}

export type LoginResult = { token: string; user: SessionUser };

/**
 * Checks the credentials and opens a session. Null for an unknown email, a wrong password or a
 * disabled account; the caller answers all three the same way.
 */
export async function login(
  ctx: AuthContext,
  email: string,
  password: string,
): Promise<LoginResult | null> {
  const row = await ctx.db
    .selectFrom('users')
    .select(['id', 'password_hash', 'disabled_at'])
    .where('email', '=', email.toLowerCase())
    .executeTakeFirst();
  const ok = await verifyPassword(password, row?.password_hash ?? (await getDummyHash()));
  if (!row || !ok || row.disabled_at !== null) return null;
  const userId = row.id;
  return ctx.db.transaction().execute(async (trx) => {
    const result = await createSession({ db: trx, now: ctx.now }, userId);
    // Successful sign-ins are audited (IAM-06); failed ones only go to the server log, because
    // they have no account to attribute them to and could flood the audit table.
    await audit(
      trx,
      { now: ctx.now, actor: { type: 'user', id: userId } },
      { action: 'auth.login', entity_type: 'user', entity_id: userId },
    );
    return result;
  });
}

/**
 * Opens a session with a new random id for a user whose credentials were already checked
 * (login, first-run setup, SSO).
 */
export async function createSession(
  ctx: AuthContext,
  userId: string,
  method: AuthMethod = 'password',
): Promise<LoginResult> {
  const token = randomBytes(32).toString('base64url');
  await ctx.db
    .insertInto('sessions')
    .values({
      id: newId(),
      token_hash: tokenHash(token),
      user_id: userId,
      created_at: ctx.now,
      last_seen_at: ctx.now,
      expires_at: new Date(ctx.now.getTime() + SESSION_TTL_MS),
      auth_method: method,
    })
    .execute();
  return { token, user: await loadSessionUser(ctx.db, userId, method) };
}

export type AuthenticateResult = {
  user: SessionUser;
  /** The session's id (push subscriptions belong to it, B-68). */
  sessionId: string;
  /** True when the expiry was pushed forward; the caller sends the cookie again. */
  refreshed: boolean;
};

function validSession(ctx: AuthContext, token: string) {
  return ctx.db
    .selectFrom('sessions')
    .innerJoin('users', 'users.id', 'sessions.user_id')
    .select(['sessions.id', 'sessions.user_id', 'sessions.last_seen_at', 'sessions.auth_method'])
    .where('sessions.token_hash', '=', tokenHash(token))
    .where('sessions.expires_at', '>', ctx.now)
    .where('users.disabled_at', 'is', null)
    .executeTakeFirst();
}

/**
 * Like authenticate(), but never moves the expiry: for long-lived connections (the event
 * stream) that re-check their session and cannot send a refreshed cookie.
 */
export async function currentSessionUser(
  ctx: AuthContext,
  token: string,
): Promise<SessionUser | null> {
  const session = await validSession(ctx, token);
  return session ? loadSessionUser(ctx.db, session.user_id, session.auth_method) : null;
}

/** The user of a valid session, or null (unknown, expired, or the user is disabled). */
export async function authenticate(
  ctx: AuthContext,
  token: string,
): Promise<AuthenticateResult | null> {
  const session = await validSession(ctx, token);
  if (!session) return null;

  const refreshed = ctx.now.getTime() - session.last_seen_at.getTime() > SESSION_REFRESH_MS;
  if (refreshed) {
    await ctx.db
      .updateTable('sessions')
      .set({ last_seen_at: ctx.now, expires_at: new Date(ctx.now.getTime() + SESSION_TTL_MS) })
      .where('id', '=', session.id)
      .execute();
  }
  return {
    user: await loadSessionUser(ctx.db, session.user_id, session.auth_method),
    sessionId: session.id,
    refreshed,
  };
}

/** The SHA-256 the sessions table stores for a session token. */
export function sessionTokenHash(token: string): string {
  return tokenHash(token);
}

/** Ends the session of this token, if any, and audits the sign-out of its user. */
export async function logout(ctx: AuthContext, token: string): Promise<void> {
  await ctx.db.transaction().execute(async (trx) => {
    const ended = await trx
      .deleteFrom('sessions')
      .where('token_hash', '=', tokenHash(token))
      .returning('user_id')
      .executeTakeFirst();
    if (!ended) return;
    await audit(
      trx,
      { now: ctx.now, actor: { type: 'user', id: ended.user_id } },
      { action: 'auth.logout', entity_type: 'user', entity_id: ended.user_id },
    );
  });
}

/**
 * The signed-in user changes their own password: the current one must be right. Clears the
 * temporary-password flag (B-21) and ends the user's other sessions; this one stays signed in.
 */
export async function changePassword(
  ctx: AuthContext,
  userId: string,
  currentToken: string,
  input: { current_password: string; new_password: string },
): Promise<SessionUser> {
  const row = await ctx.db
    .selectFrom('users')
    .select(['password_hash', 'version'])
    .where('id', '=', userId)
    .executeTakeFirstOrThrow();
  if (!(await verifyPassword(input.current_password, row.password_hash))) {
    throw new AppError('WRONG_PASSWORD', 'The current password is wrong.');
  }
  const passwordHash = await hashPassword(input.new_password);
  await ctx.db.transaction().execute(async (trx) => {
    await trx
      .updateTable('users')
      .set({
        password_hash: passwordHash,
        is_password_temporary: false,
        version: row.version + 1,
        updated_at: ctx.now,
      })
      .where('id', '=', userId)
      .execute();
    await trx
      .deleteFrom('sessions')
      .where('user_id', '=', userId)
      .where('token_hash', '<>', tokenHash(currentToken))
      .execute();
    await audit(
      trx,
      { now: ctx.now, actor: { type: 'user', id: userId } },
      { action: 'user.password_change', entity_type: 'user', entity_id: userId },
    );
  });
  return loadSessionUser(ctx.db, userId);
}

/**
 * The signed-in user chooses their own UI language (B-114); null follows the browser. The same
 * value again changes nothing and writes no audit event, so the request needs no `op_id`.
 */
export async function changeLocale(
  ctx: AuthContext,
  userId: string,
  locale: Locale | null,
): Promise<void> {
  await ctx.db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom('users')
      .select(['locale', 'version'])
      .where('id', '=', userId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    if (row.locale === locale) return;
    await trx
      .updateTable('users')
      .set({ locale, version: row.version + 1, updated_at: ctx.now })
      .where('id', '=', userId)
      .execute();
    await audit(
      trx,
      { now: ctx.now, actor: { type: 'user', id: userId } },
      {
        action: 'user.locale_change',
        entity_type: 'user',
        entity_id: userId,
        details: { before: row.locale, after: locale },
      },
    );
  });
}
