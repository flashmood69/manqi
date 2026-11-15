// Users CSV import (PRD PLT-04, DECISIONS B-21, B-22, B-26): columns email, name, role, sites.
// `sites` is site codes separated by `|` (empty for admins). An existing email updates name,
// role and sites (never the password or the enabled state); a new email creates the user with a
// generated temporary password, returned once. The B-22 rules apply to role changes.

import { sql } from 'kysely';
import { z } from 'zod';
import { ROLES, type UserRole } from '../../../shared/domain/permissions.ts';
import { checkAccountChange } from '../../../shared/domain/users.ts';
import { generatePassword } from '../../../shared/password.ts';
import { emailSchema } from '../../../shared/schemas/auth.ts';
import { codeSchema } from '../../../shared/schemas/common.ts';
import type { ImportRowError } from '../../../shared/schemas/import.ts';
import { personNameSchema } from '../../../shared/schemas/setup.ts';
import { audit, changedFields, userActor } from '../../audit.ts';
import type { Importer, PlannedRow } from '../../import/framework.ts';
import { hashPassword } from '../auth/service.ts';
import { assignSites, createUser, sameIds } from './service.ts';

export const USER_COLUMNS = ['email', 'name', 'role', 'sites'] as const;

/** `ALPHA|BRAVO` → ['ALPHA', 'BRAVO']: trimmed, upper-cased, empty parts dropped, unique. */
const siteCodesSchema = z
  .string()
  .transform((text) => [
    ...new Set(
      text
        .split('|')
        .map((c) => c.trim().toUpperCase())
        .filter(Boolean),
    ),
  ])
  .pipe(z.array(codeSchema));

const rowSchema = z
  .object({
    email: emailSchema,
    name: personNameSchema,
    role: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.enum(ROLES, { error: `must be one of ${ROLES.join(', ')}` })),
    sites: siteCodesSchema,
  })
  .refine((r) => r.role !== 'admin' || r.sites.length === 0, {
    message: 'must be empty for administrators (they work on every site)',
    path: ['sites'],
  });
type UserRow = z.infer<typeof rowSchema>;

type Existing = {
  id: string;
  name: string;
  role: UserRole;
  version: number;
  disabled: boolean;
  site_ids: string[];
};
type Extra = { siteIds: string[]; existing: Existing | null };

export type UsersImportResult = { passwords: Array<{ email: string; temporary_password: string }> };

/** Hashes in small parallel batches (scrypt runs on the libuv thread pool). */
async function hashAll(passwords: string[]): Promise<string[]> {
  const hashes: string[] = [];
  for (let i = 0; i < passwords.length; i += 4) {
    hashes.push(...(await Promise.all(passwords.slice(i, i + 4).map((p) => hashPassword(p)))));
  }
  return hashes;
}

export const usersImporter: Importer<UserRow, Extra, UsersImportResult> = {
  required: USER_COLUMNS,
  optional: [],
  rowSchema,
  key: (row) => row.email,
  keyColumn: 'email',
  lock: async (trx) => {
    await sql`lock table users in share row exclusive mode`.execute(trx);
    await sql`lock table sites in share mode`.execute(trx);
  },
  plan: async (trx, ctx, rows) => {
    const emails = rows.map((r) => r.data.email);
    const codes = [...new Set(rows.flatMap((r) => r.data.sites))];
    const users =
      emails.length === 0
        ? []
        : await trx
            .selectFrom('users')
            .select(['id', 'email', 'name', 'role', 'version', 'disabled_at'])
            .where('email', 'in', emails)
            .execute();
    const userSites =
      users.length === 0
        ? []
        : await trx
            .selectFrom('user_sites')
            .select(['user_id', 'site_id'])
            .where(
              'user_id',
              'in',
              users.map((u) => u.id),
            )
            .execute();
    const sites =
      codes.length === 0
        ? []
        : await trx
            .selectFrom('sites')
            .select(['id', 'code', 'archived_at'])
            .where('code', 'in', codes)
            .execute();
    const siteByCode = new Map(sites.map((s) => [s.code, s]));
    const byEmail = new Map(
      users.map((u) => [
        u.email,
        {
          id: u.id,
          name: u.name,
          role: u.role,
          version: u.version,
          disabled: u.disabled_at !== null,
          site_ids: userSites.filter((s) => s.user_id === u.id).map((s) => s.site_id),
        },
      ]),
    );

    // B-22 across the whole file: count the enabled admins after every row's change.
    const enabledAdmins = await trx
      .selectFrom('users')
      .select('id')
      .where('role', '=', 'admin')
      .where('disabled_at', 'is', null)
      .execute();
    let adminCount =
      enabledAdmins.length +
      rows.filter((r) => {
        const e = byEmail.get(r.data.email);
        return r.data.role === 'admin' && (!e || (e.role !== 'admin' && !e.disabled));
      }).length;

    return rows.map(({ row, data }): PlannedRow<UserRow, Extra> => {
      const errors: ImportRowError[] = [];
      const siteIds: string[] = [];
      for (const code of data.sites) {
        const site = siteByCode.get(code);
        if (!site) errors.push({ row, column: 'sites', message: `unknown site code ${code}` });
        else if (site.archived_at)
          errors.push({ row, column: 'sites', message: `site ${code} is archived` });
        else siteIds.push(site.id);
      }
      const existing = byEmail.get(data.email) ?? null;
      if (existing && existing.role !== data.role) {
        const refusal = checkAccountChange({
          actorId: ctx.user.id,
          targetId: existing.id,
          before: { role: existing.role, disabled: existing.disabled },
          after: { role: data.role, disabled: existing.disabled },
          enabledAdminCount: adminCount,
        });
        if (refusal === 'SELF') {
          errors.push({ row, column: 'role', message: 'you cannot change your own role' });
        } else if (refusal === 'LAST_ADMIN') {
          errors.push({
            row,
            column: 'role',
            message: 'at least one enabled administrator must remain',
          });
        } else if (existing.role === 'admin' && !existing.disabled) {
          adminCount -= 1;
        }
      }
      if (errors.length > 0) return { row, errors };
      if (!existing) return { row, data, action: 'create', extra: { siteIds, existing: null } };
      const same =
        existing.name === data.name &&
        existing.role === data.role &&
        sameIds(existing.site_ids, siteIds);
      return { row, data, action: same ? 'unchanged' : 'update', extra: { siteIds, existing } };
    });
  },
  apply: async (trx, ctx, rows) => {
    const actor = { now: ctx.now, actor: userActor(ctx.user) };
    const creates = rows.filter((r) => r.extra.existing === null);
    const passwords = creates.map(() => generatePassword());
    const hashes = await hashAll(passwords);
    const result: UsersImportResult = { passwords: [] };

    for (const [i, { data, extra }] of creates.entries()) {
      await createUser(
        trx,
        actor,
        {
          email: data.email,
          name: data.name,
          role: data.role,
          password_hash: hashes[i] as string,
          is_password_temporary: true,
          site_ids: extra.siteIds,
        },
        { via: 'import' },
      );
      result.passwords.push({ email: data.email, temporary_password: passwords[i] as string });
    }

    for (const { data, extra } of rows) {
      const existing = extra.existing;
      if (!existing) continue;
      const changes: Record<string, { from: unknown; to: unknown }> = changedFields(existing, {
        name: data.name,
        role: data.role,
      });
      if (!sameIds(existing.site_ids, extra.siteIds)) {
        changes.site_ids = { from: existing.site_ids, to: extra.siteIds };
        await assignSites(trx, existing.id, extra.siteIds, ctx.now);
      }
      await trx
        .updateTable('users')
        .set({
          name: data.name,
          role: data.role,
          version: existing.version + 1,
          updated_at: ctx.now,
        })
        .where('id', '=', existing.id)
        .execute();
      await audit(trx, actor, {
        action: 'user.update',
        entity_type: 'user',
        entity_id: existing.id,
        details: { changes, via: 'import' },
      });
    }
    return result;
  },
};
