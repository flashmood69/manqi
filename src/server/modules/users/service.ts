// Users. This first part creates accounts for first-run setup and `manqi create-admin`; the
// users admin (M2) adds editing, disabling, roles and sites.

import type { Kysely, Transaction } from 'kysely';
import type { UserRole } from '../../../shared/domain/permissions.ts';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import { isUniqueViolation } from '../../db/errors.ts';
import type { Database } from '../../db/schema.ts';

export type NewUser = {
  email: string;
  name: string;
  role: UserRole;
  password_hash: string;
  is_password_temporary: boolean;
};

/** How an account came to exist, recorded in its audit event. */
export type CreatedVia = 'setup' | 'cli';

/**
 * Inserts a user and its `user.create` audit event in the caller's transaction (or as two
 * statements on a plain connection; pass a transaction when both must commit together).
 * The actor is `system`: setup and the CLI act before anyone is signed in.
 * A duplicate email throws 409 EMAIL_TAKEN.
 */
export async function createUser(
  db: Kysely<Database> | Transaction<Database>,
  now: Date,
  input: NewUser,
  via: CreatedVia,
): Promise<string> {
  const id = newId();
  try {
    await db
      .insertInto('users')
      .values({ id, ...input, created_at: now, updated_at: now })
      .execute();
  } catch (err) {
    if (isUniqueViolation(err, 'users_email_key')) {
      throw new AppError('EMAIL_TAKEN', `A user with email ${input.email} already exists.`);
    }
    throw err;
  }
  // The audit() helper (M2) replaces this direct insert.
  await db
    .insertInto('audit_events')
    .values({
      id: newId(),
      occurred_at: now,
      actor_type: 'system',
      actor_id: null,
      action: 'user.create',
      entity_type: 'user',
      entity_id: id,
      site_id: null,
      details: JSON.stringify({ role: input.role, email: input.email, via }),
    })
    .execute();
  return id;
}
