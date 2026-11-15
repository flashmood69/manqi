// Sites: the root scope of every site-owned record (ARCHITECTURE §7). Archived, never deleted.

import type { Selectable } from 'kysely';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { CreateSite, Site, UpdateSite } from '../../../shared/schemas/sites.ts';
import { audit, changedFields, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import { isUniqueViolation } from '../../db/errors.ts';
import type { SitesTable } from '../../db/schema.ts';
import { siteScope } from '../../http/authorize.ts';
import { hashPassword } from '../auth/service.ts';

export type SitesContext = { db: Db; now: Date; user: SessionUser };

function toSite(row: Selectable<SitesTable>): Site {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    time_zone: row.time_zone,
    is_portal_enabled: row.is_portal_enabled,
    is_portal_without_qr: row.is_portal_without_qr,
    has_portal_pin: row.portal_pin_hash !== null,
    version: row.version,
    archived_at: row.archived_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function codeTaken(code: string): AppError {
  return new AppError('CODE_TAKEN', `A site with code ${code} already exists.`, { code });
}

/** Sites the user may see (admins: all; others: their own), ordered by code. */
export async function listSites(
  ctx: SitesContext,
  query: { include_archived: boolean; limit: number; offset: number },
): Promise<ListResponse<Site>> {
  const scope = siteScope(ctx.user);
  if (scope !== null && scope.length === 0) return { items: [], total: 0 };

  let base = ctx.db.selectFrom('sites');
  if (scope !== null) base = base.where('id', 'in', scope);
  if (!query.include_archived) base = base.where('archived_at', 'is', null);

  const { total } = await base
    .select((eb) => eb.fn.countAll<number>().as('total'))
    .executeTakeFirstOrThrow();
  const rows = await base
    .selectAll()
    .orderBy('code')
    .orderBy('id')
    .limit(query.limit)
    .offset(query.offset)
    .execute();
  return { items: rows.map(toSite), total };
}

/** Creates a site; a retry with the same op_id returns the site it created. */
export async function createSite(ctx: SitesContext, input: CreateSite): Promise<Site> {
  try {
    return await ctx.db.transaction().execute(async (trx) => {
      const row = await trx
        .insertInto('sites')
        .values({
          id: newId(),
          op_id: input.op_id,
          code: input.code,
          name: input.name,
          time_zone: input.time_zone,
          created_at: ctx.now,
          updated_at: ctx.now,
        })
        .onConflict((oc) => oc.column('op_id').doNothing())
        .returningAll()
        .executeTakeFirst();
      if (!row) {
        const existing = await trx
          .selectFrom('sites')
          .selectAll()
          .where('op_id', '=', input.op_id)
          .executeTakeFirstOrThrow();
        return toSite(existing);
      }
      await audit(
        trx,
        { now: ctx.now, actor: userActor(ctx.user) },
        {
          action: 'site.create',
          entity_type: 'site',
          entity_id: row.id,
          site_id: row.id,
          details: { code: row.code, name: row.name, time_zone: row.time_zone },
        },
      );
      return toSite(row);
    });
  } catch (err) {
    if (isUniqueViolation(err, 'sites_code_key')) throw codeTaken(input.code);
    throw err;
  }
}

async function lockSite(trx: Db, id: string): Promise<Selectable<SitesTable>> {
  const row = await trx
    .selectFrom('sites')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw new AppError('NOT_FOUND', 'Site not found.', { id });
  return row;
}

/** Edits code, name or time zone; `version` must match (409 VERSION_CONFLICT otherwise). */
export async function updateSite(ctx: SitesContext, id: string, input: UpdateSite): Promise<Site> {
  try {
    return await ctx.db.transaction().execute(async (trx) => {
      const current = await lockSite(trx, id);
      if (current.version !== input.version) {
        throw new AppError('VERSION_CONFLICT', 'The site was changed by someone else.', {
          current: toSite(current),
        });
      }
      const changes = changedFields(current, {
        code: input.code,
        name: input.name,
        time_zone: input.time_zone,
        is_portal_enabled: input.is_portal_enabled,
        is_portal_without_qr: input.is_portal_without_qr,
      });
      // The PIN is audited as set or not set, never its value. A new PIN is always a change.
      let pinHash: string | null | undefined;
      if (
        input.portal_pin !== undefined &&
        !(input.portal_pin === null && current.portal_pin_hash === null)
      ) {
        pinHash = input.portal_pin === null ? null : await hashPassword(input.portal_pin);
        changes.portal_pin = { from: current.portal_pin_hash !== null, to: pinHash !== null };
      }
      if (Object.keys(changes).length === 0) return toSite(current);

      const row = await trx
        .updateTable('sites')
        .set({
          ...(input.code !== undefined ? { code: input.code } : {}),
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.time_zone !== undefined ? { time_zone: input.time_zone } : {}),
          ...(input.is_portal_enabled !== undefined
            ? { is_portal_enabled: input.is_portal_enabled }
            : {}),
          ...(input.is_portal_without_qr !== undefined
            ? { is_portal_without_qr: input.is_portal_without_qr }
            : {}),
          ...(pinHash !== undefined ? { portal_pin_hash: pinHash } : {}),
          version: current.version + 1,
          updated_at: ctx.now,
        })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await audit(
        trx,
        { now: ctx.now, actor: userActor(ctx.user) },
        {
          action: 'site.update',
          entity_type: 'site',
          entity_id: id,
          site_id: id,
          details: { changes },
        },
      );
      return toSite(row);
    });
  } catch (err) {
    if (isUniqueViolation(err, 'sites_code_key')) throw codeTaken(input.code ?? '');
    throw err;
  }
}

/** Archives (`archived: true`) or restores a site. Repeating it changes nothing. */
export async function setSiteArchived(
  ctx: SitesContext,
  id: string,
  archived: boolean,
): Promise<Site> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockSite(trx, id);
    if ((current.archived_at !== null) === archived) return toSite(current);
    const row = await trx
      .updateTable('sites')
      .set({
        archived_at: archived ? ctx.now : null,
        version: current.version + 1,
        updated_at: ctx.now,
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: archived ? 'site.archive' : 'site.restore',
        entity_type: 'site',
        entity_id: id,
        site_id: id,
      },
    );
    return toSite(row);
  });
}
