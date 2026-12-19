// Users: accounts, roles and site assignments (PRD IAM-01–04, DECISIONS B-19, B-21, B-22).
// Users are disabled, never deleted. Every change is audited in its transaction; audit details
// never contain a password or hash.

import type { Kysely, Selectable, Transaction } from 'kysely';
import type { UserRole } from '../../../shared/domain/permissions.ts';
import { checkAccountChange } from '../../../shared/domain/users.ts';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { CreateUser, UpdateUser, User, UserListQuery } from '../../../shared/schemas/users.ts';
import { type AuditActor, audit, changedFields, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import { isUniqueViolation } from '../../db/errors.ts';
import type { Database, UsersTable } from '../../db/schema.ts';
import { likeContains } from '../../db/sql.ts';
import { hashPassword } from '../auth/service.ts';

type Trx = Kysely<Database> | Transaction<Database>;

export type NewUser = {
  email: string;
  name: string;
  role: UserRole;
  /** Null: no password (a user auto-provisioned through SSO, B-103 point 6). */
  password_hash: string | null;
  is_password_temporary: boolean;
  /** Provider identity of a user auto-provisioned through SSO (B-103 point 2). */
  oidc?: { issuer: string; subject: string };
  /** Ignored for admins, who are global. */
  site_ids?: string[];
  /** Idempotency key: a second create with it returns the first user. */
  op_id?: string;
};

function emailTaken(email: string): AppError {
  return new AppError('EMAIL_TAKEN', `A user with email ${email} already exists.`, { email });
}

/** Refuses unknown or archived sites with a validation error on `site_ids`. */
async function checkSites(trx: Trx, siteIds: string[]): Promise<void> {
  if (siteIds.length === 0) return;
  const found = await trx
    .selectFrom('sites')
    .select('id')
    .where('id', 'in', siteIds)
    .where('archived_at', 'is', null)
    .execute();
  if (found.length !== siteIds.length) {
    throw new AppError('VALIDATION_FAILED', 'The request is invalid.', {
      issues: [{ path: 'site_ids', message: 'contains an unknown or archived site' }],
    });
  }
}

/** Replaces the user's sites. */
export async function assignSites(trx: Trx, userId: string, siteIds: string[], now: Date) {
  await trx.deleteFrom('user_sites').where('user_id', '=', userId).execute();
  if (siteIds.length > 0) {
    await trx
      .insertInto('user_sites')
      .values(siteIds.map((siteId) => ({ user_id: userId, site_id: siteId, created_at: now })))
      .execute();
  }
}

/**
 * Inserts a user with its sites and `user.create` audit event, in the caller's transaction.
 * `created` is false when `op_id` had already created this user (nothing new is written).
 * A duplicate email throws 409 EMAIL_TAKEN.
 */
export async function createUser(
  trx: Trx,
  ctx: { now: Date; actor: AuditActor },
  input: NewUser,
  auditDetails: Record<string, unknown> = {},
): Promise<{ id: string; created: boolean }> {
  const siteIds = input.role === 'admin' ? [] : (input.site_ids ?? []);
  await checkSites(trx, siteIds);
  const id = newId();
  let inserted: { id: string } | undefined;
  try {
    inserted = await trx
      .insertInto('users')
      .values({
        id,
        op_id: input.op_id ?? null,
        email: input.email,
        name: input.name,
        role: input.role,
        password_hash: input.password_hash,
        is_password_temporary: input.is_password_temporary,
        oidc_issuer: input.oidc?.issuer ?? null,
        oidc_subject: input.oidc?.subject ?? null,
        created_at: ctx.now,
        updated_at: ctx.now,
      })
      .onConflict((oc) => oc.column('op_id').doNothing())
      .returning('id')
      .executeTakeFirst();
  } catch (err) {
    if (isUniqueViolation(err, 'users_email_key')) throw emailTaken(input.email);
    throw err;
  }
  if (!inserted) {
    const existing = await trx
      .selectFrom('users')
      .select('id')
      .where('op_id', '=', input.op_id ?? null)
      .executeTakeFirstOrThrow();
    return { id: existing.id, created: false };
  }
  await assignSites(trx, id, siteIds, ctx.now);
  await audit(trx, ctx, {
    action: 'user.create',
    entity_type: 'user',
    entity_id: id,
    details: { role: input.role, email: input.email, site_ids: siteIds, ...auditDetails },
  });
  return { id, created: true };
}

// ── Admin API ───────────────────────────────────────────────────────

export type UsersContext = { db: Db; now: Date; user: SessionUser };

function toUser(row: Selectable<UsersTable>, siteIds: string[]): User {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    site_ids: siteIds,
    is_password_temporary: row.is_password_temporary,
    disabled_at: row.disabled_at?.toISOString() ?? null,
    sso_linked: row.oidc_subject !== null,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

async function sitesOf(trx: Trx, userIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>(userIds.map((id) => [id, []]));
  if (userIds.length === 0) return map;
  const rows = await trx
    .selectFrom('user_sites')
    .select(['user_id', 'site_id'])
    .where('user_id', 'in', userIds)
    .orderBy('site_id')
    .execute();
  for (const row of rows) map.get(row.user_id)?.push(row.site_id);
  return map;
}

async function loadUser(trx: Trx, id: string): Promise<User> {
  const row = await trx.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirst();
  if (!row) throw new AppError('NOT_FOUND', 'User not found.', { id });
  return toUser(row, (await sitesOf(trx, [id])).get(id) ?? []);
}

export async function listUsers(
  ctx: UsersContext,
  query: UserListQuery,
): Promise<ListResponse<User>> {
  let base = ctx.db.selectFrom('users');
  if (query.q) {
    const pattern = likeContains(query.q);
    base = base.where((eb) => eb.or([eb('name', 'ilike', pattern), eb('email', 'ilike', pattern)]));
  }
  if (query.role) base = base.where('role', '=', query.role);
  if (query.status === 'active') base = base.where('disabled_at', 'is', null);
  if (query.status === 'disabled') base = base.where('disabled_at', 'is not', null);
  if (query.site_id) {
    const siteId = query.site_id;
    base = base.where((eb) =>
      eb.exists(
        eb
          .selectFrom('user_sites')
          .select('user_sites.user_id')
          .whereRef('user_sites.user_id', '=', 'users.id')
          .where('user_sites.site_id', '=', siteId),
      ),
    );
  }
  const { total } = await base
    .select((eb) => eb.fn.countAll<number>().as('total'))
    .executeTakeFirstOrThrow();
  const rows = await base
    .selectAll()
    .orderBy('name')
    .orderBy('id')
    .limit(query.limit)
    .offset(query.offset)
    .execute();
  const sites = await sitesOf(
    ctx.db,
    rows.map((r) => r.id),
  );
  return { items: rows.map((r) => toUser(r, sites.get(r.id) ?? [])), total };
}

export async function getUser(ctx: UsersContext, id: string): Promise<User> {
  return loadUser(ctx.db, id);
}

/** Admin creates a user with a temporary password (B-21); retry-safe through `op_id`. */
export async function createUserByAdmin(ctx: UsersContext, input: CreateUser): Promise<User> {
  const passwordHash = await hashPassword(input.temporary_password);
  return ctx.db.transaction().execute(async (trx) => {
    const { id } = await createUser(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        email: input.email,
        name: input.name,
        role: input.role,
        password_hash: passwordHash,
        is_password_temporary: true,
        site_ids: input.site_ids,
        op_id: input.op_id,
      },
    );
    return loadUser(trx, id);
  });
}

/** Locks the target row; 404 if missing. */
async function lockUser(trx: Trx, id: string): Promise<Selectable<UsersTable>> {
  const row = await trx
    .selectFrom('users')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw new AppError('NOT_FOUND', 'User not found.', { id });
  return row;
}

/**
 * Applies the B-22 rules. The enabled admins are locked, so two admins demoting each other at
 * the same time cannot both succeed.
 */
async function enforceAccountRules(
  trx: Trx,
  actor: SessionUser,
  target: Selectable<UsersTable>,
  after: { role: UserRole; disabled: boolean },
): Promise<void> {
  const admins = await trx
    .selectFrom('users')
    .select('id')
    .where('role', '=', 'admin')
    .where('disabled_at', 'is', null)
    .forUpdate()
    .execute();
  const refusal = checkAccountChange({
    actorId: actor.id,
    targetId: target.id,
    before: { role: target.role, disabled: target.disabled_at !== null },
    after,
    enabledAdminCount: admins.length,
  });
  if (refusal === 'SELF') {
    throw new AppError(
      'CANNOT_CHANGE_SELF',
      'You cannot disable your own account or change your own role.',
    );
  }
  if (refusal === 'LAST_ADMIN') {
    throw new AppError(
      'LAST_ADMIN',
      'At least one enabled administrator must remain. Make another user an administrator first.',
    );
  }
}

/** Same ids, ignoring order. */
export function sameIds(a: readonly string[], b: readonly string[]): boolean {
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.length === sb.length && sa.every((id, i) => id === sb[i]);
}

export async function updateUser(ctx: UsersContext, id: string, input: UpdateUser): Promise<User> {
  try {
    return await ctx.db.transaction().execute(async (trx) => {
      const current = await lockUser(trx, id);
      const currentSites = (await sitesOf(trx, [id])).get(id) ?? [];
      if (current.version !== input.version) {
        throw new AppError('VERSION_CONFLICT', 'The user was changed by someone else.', {
          current: toUser(current, currentSites),
        });
      }
      const role = input.role ?? current.role;
      if (role !== current.role) {
        await enforceAccountRules(trx, ctx.user, current, {
          role,
          disabled: current.disabled_at !== null,
        });
      }
      // Admins are global; anyone else keeps their sites unless new ones are given.
      const siteIds =
        role === 'admin' ? [] : (input.site_ids ?? (current.role === 'admin' ? [] : currentSites));
      await checkSites(trx, siteIds);

      const changes: Record<string, { from: unknown; to: unknown }> = changedFields(current, {
        email: input.email,
        name: input.name,
        role: input.role,
      });
      if (!sameIds(currentSites, siteIds)) changes.site_ids = { from: currentSites, to: siteIds };
      if (Object.keys(changes).length === 0) return toUser(current, currentSites);

      await trx
        .updateTable('users')
        .set({
          ...(input.email !== undefined ? { email: input.email } : {}),
          ...(input.name !== undefined ? { name: input.name } : {}),
          role,
          version: current.version + 1,
          updated_at: ctx.now,
        })
        .where('id', '=', id)
        .execute();
      if (changes.site_ids) await assignSites(trx, id, siteIds, ctx.now);
      await audit(
        trx,
        { now: ctx.now, actor: userActor(ctx.user) },
        { action: 'user.update', entity_type: 'user', entity_id: id, details: { changes } },
      );
      return loadUser(trx, id);
    });
  } catch (err) {
    if (isUniqueViolation(err, 'users_email_key')) throw emailTaken(input.email ?? '');
    throw err;
  }
}

/** Disables (ending every session at once) or enables an account. Repeating changes nothing. */
export async function setUserDisabled(
  ctx: UsersContext,
  id: string,
  disabled: boolean,
): Promise<User> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockUser(trx, id);
    if ((current.disabled_at !== null) === disabled) return loadUser(trx, id);
    await enforceAccountRules(trx, ctx.user, current, { role: current.role, disabled });
    await trx
      .updateTable('users')
      .set({
        disabled_at: disabled ? ctx.now : null,
        version: current.version + 1,
        updated_at: ctx.now,
      })
      .where('id', '=', id)
      .execute();
    if (disabled) await trx.deleteFrom('sessions').where('user_id', '=', id).execute();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      { action: disabled ? 'user.disable' : 'user.enable', entity_type: 'user', entity_id: id },
    );
    return loadUser(trx, id);
  });
}

/**
 * Sets a temporary password (B-21): the user must change it at the next sign-in, and all their
 * sessions end now.
 */
export async function setTemporaryPassword(
  ctx: UsersContext,
  id: string,
  password: string,
): Promise<User> {
  const passwordHash = await hashPassword(password);
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockUser(trx, id);
    await trx
      .updateTable('users')
      .set({
        password_hash: passwordHash,
        is_password_temporary: true,
        version: current.version + 1,
        updated_at: ctx.now,
      })
      .where('id', '=', id)
      .execute();
    await trx.deleteFrom('sessions').where('user_id', '=', id).execute();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      { action: 'user.password_reset', entity_type: 'user', entity_id: id },
    );
    return loadUser(trx, id);
  });
}

/**
 * Unbinds the user from their SSO identity (DECISIONS B-103 point 6): the next SSO sign-in
 * matches by email again. Sessions stay. Repeating changes nothing and writes no event.
 */
export async function unlinkSso(ctx: UsersContext, id: string): Promise<User> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockUser(trx, id);
    if (current.oidc_issuer === null) return loadUser(trx, id);
    await trx
      .updateTable('users')
      .set({
        oidc_issuer: null,
        oidc_subject: null,
        version: current.version + 1,
        updated_at: ctx.now,
      })
      .where('id', '=', id)
      .execute();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'user.sso_unlink',
        entity_type: 'user',
        entity_id: id,
        details: { issuer: current.oidc_issuer },
      },
    );
    return loadUser(trx, id);
  });
}
