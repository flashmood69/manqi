// The parts catalog and its stock per site (PRD INV-01, INV-02, DECISIONS B-15, B-61, B-62).
// Parts are global: staff read them (`parts_catalog.view`), Admins and Managers change them
// (`parts_catalog.manage`). Stock belongs to a site: its staff read it (`parts.view`), its
// Admins and Managers stock a part there and set the reorder point (`parts.manage`).
// `on_hand` is changed only by stock movements (movements.ts), never here.

import type { Selectable } from 'kysely';
import { sql } from 'kysely';
import { isLowStock, nextLowSince } from '../../../shared/domain/inventory.ts';
import { can } from '../../../shared/domain/permissions.ts';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type {
  CreatePart,
  LinkedAsset,
  Part,
  PartDetail,
  PartListQuery,
  PartStock,
  SetPartStock,
  UpdatePart,
} from '../../../shared/schemas/inventory.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import { isUniqueViolation } from '../../db/errors.ts';
import type { PartStockTable, PartsTable } from '../../db/schema.ts';
import { likeContains } from '../../db/sql.ts';
import { siteScope } from '../../http/authorize.ts';

export type InventoryContext = {
  db: Db;
  now: Date;
  user: SessionUser;
  /** `occurred_at` of the movement: the offline push's device time (B-81); `now` otherwise. */
  occurredAt?: Date;
};

type PartRow = Selectable<PartsTable> & { unit_code: string; unit_label: string };

function notFound(id: string): AppError {
  return new AppError('NOT_FOUND', 'Part not found.', { id });
}

function invalid(path: string, message: string): AppError {
  return new AppError('VALIDATION_FAILED', 'The request is invalid.', {
    issues: [{ path, message }],
  });
}

function codeTaken(code: string): AppError {
  return new AppError(
    'CODE_TAKEN',
    `The code ${code} is already used by another part (possibly an archived one).`,
    { code },
  );
}

export function partArchived(id: string): AppError {
  return new AppError('PART_ARCHIVED', 'The part is archived. Restore it first.', { id });
}

/** Lower-case code and name for ILIKE search (ARCHITECTURE §6.2). */
function searchText(code: string, name: string): string {
  return `${code}\n${name}`.toLowerCase();
}

export function toPartStock(
  row: Omit<Selectable<PartStockTable>, 'notified_low_since'> & { site_code: string },
): PartStock {
  return {
    id: row.id,
    site_id: row.site_id,
    site_code: row.site_code,
    on_hand: row.on_hand,
    reorder_point: row.reorder_point,
    is_low: isLowStock(row.on_hand, row.reorder_point),
    low_since: row.low_since?.toISOString() ?? null,
    version: row.version,
    updated_at: row.updated_at.toISOString(),
  };
}

function toPart(row: PartRow, stock: PartStock[]): Part {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    unit_id: row.unit_id,
    unit_code: row.unit_code,
    unit_label: row.unit_label,
    version: row.version,
    archived_at: row.archived_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
    stock,
  };
}

function partsWithUnit(db: Db) {
  return db
    .selectFrom('parts as p')
    .innerJoin('lookups as u', 'u.id', 'p.unit_id')
    .selectAll('p')
    .select(['u.code as unit_code', 'u.label as unit_label']);
}

/** Stock rows of `partIds` in `sites` (null: every site), by part, ordered by site code. */
async function stockByPart(
  db: Db,
  partIds: string[],
  sites: readonly string[] | null,
): Promise<Map<string, PartStock[]>> {
  const result = new Map<string, PartStock[]>();
  if (partIds.length === 0 || sites?.length === 0) return result;
  let query = db
    .selectFrom('part_stock as s')
    .innerJoin('sites as st', 'st.id', 's.site_id')
    .selectAll('s')
    .select('st.code as site_code')
    .where('s.part_id', 'in', partIds);
  if (sites !== null) query = query.where('s.site_id', 'in', sites);
  const rows = await query.orderBy('st.code').orderBy('s.id').execute();
  for (const row of rows) {
    const list = result.get(row.part_id) ?? [];
    list.push(toPartStock(row));
    result.set(row.part_id, list);
  }
  return result;
}

/**
 * Parts ordered by code; `q` searches code and name. Each part carries the stock of the
 * user's sites; with `site_id`, only parts stocked in that site, with that site's stock.
 */
export async function listParts(
  ctx: InventoryContext,
  query: PartListQuery,
): Promise<ListResponse<Part>> {
  const scope = siteScope(ctx.user);
  let sites = scope;
  if (query.site_id !== undefined) {
    sites = scope === null || scope.includes(query.site_id) ? [query.site_id] : [];
  }
  let base = ctx.db.selectFrom('parts as p');
  if (!query.include_archived) base = base.where('p.archived_at', 'is', null);
  if (query.q) base = base.where('p.search_text', 'ilike', likeContains(query.q.toLowerCase()));
  if (query.site_id !== undefined) {
    const stocked = sites ?? [];
    base =
      stocked.length === 0
        ? base.where(sql<boolean>`false`)
        : base.where((eb) =>
            eb.exists(
              eb
                .selectFrom('part_stock as s')
                .select('s.id')
                .whereRef('s.part_id', '=', 'p.id')
                .where('s.site_id', 'in', stocked),
            ),
          );
  }
  const { total } = await base
    .select((eb) => eb.fn.countAll<number>().as('total'))
    .executeTakeFirstOrThrow();
  const rows = await base
    .innerJoin('lookups as u', 'u.id', 'p.unit_id')
    .selectAll('p')
    .select(['u.code as unit_code', 'u.label as unit_label'])
    .orderBy('p.code')
    .orderBy('p.id')
    .limit(query.limit)
    .offset(query.offset)
    .execute();
  const stock = await stockByPart(
    ctx.db,
    rows.map((r) => r.id),
    sites,
  );
  return { items: rows.map((r) => toPart(r, stock.get(r.id) ?? [])), total };
}

async function readPart(db: Db, user: SessionUser, id: string): Promise<Part> {
  const row = await partsWithUnit(db).where('p.id', '=', id).executeTakeFirst();
  if (!row) throw notFound(id);
  const stock = await stockByPart(db, [id], siteScope(user));
  return toPart(row, stock.get(id) ?? []);
}

/** A part with its stock and linked assets in the user's sites. */
export async function getPart(ctx: InventoryContext, id: string): Promise<PartDetail> {
  const part = await readPart(ctx.db, ctx.user, id);
  const scope = siteScope(ctx.user);
  let assets: LinkedAsset[] = [];
  if (scope === null || scope.length > 0) {
    let query = ctx.db
      .selectFrom('asset_parts as ap')
      .innerJoin('assets as a', 'a.id', 'ap.asset_id')
      .select(['a.id', 'a.site_id', 'a.code', 'a.name', 'a.archived_at'])
      .where('ap.part_id', '=', id);
    if (scope !== null) query = query.where('a.site_id', 'in', scope);
    const rows = await query.orderBy('a.code').orderBy('a.id').execute();
    assets = rows.map((a) => ({ ...a, archived_at: a.archived_at?.toISOString() ?? null }));
  }
  return { ...part, assets };
}

/** A newly chosen unit must be an active `unit` lookup (A-24, B-61). */
async function checkUnit(trx: Db, id: string): Promise<void> {
  const row = await trx
    .selectFrom('lookups')
    .select('id')
    .where('id', '=', id)
    .where('category', '=', 'unit')
    .where('archived_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw invalid('unit_id', 'must be an active unit');
}

/** Creates a part; a retry with the same op_id returns the part it created. */
export async function createPart(ctx: InventoryContext, input: CreatePart): Promise<Part> {
  try {
    return await ctx.db.transaction().execute(async (trx) => {
      const existing = await trx
        .selectFrom('parts')
        .select('id')
        .where('op_id', '=', input.op_id)
        .executeTakeFirst();
      if (existing) return readPart(trx, ctx.user, existing.id);
      await checkUnit(trx, input.unit_id);
      const row = await trx
        .insertInto('parts')
        .values({
          id: newId(),
          op_id: input.op_id,
          code: input.code,
          name: input.name,
          unit_id: input.unit_id,
          search_text: searchText(input.code, input.name),
          created_at: ctx.now,
          updated_at: ctx.now,
        })
        .onConflict((oc) => oc.column('op_id').doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!row) {
        // A concurrent retry with the same op_id won the insert.
        const winner = await trx
          .selectFrom('parts')
          .select('id')
          .where('op_id', '=', input.op_id)
          .executeTakeFirstOrThrow();
        return readPart(trx, ctx.user, winner.id);
      }
      await audit(
        trx,
        { now: ctx.now, actor: userActor(ctx.user) },
        {
          action: 'part.create',
          entity_type: 'part',
          entity_id: row.id,
          details: { code: input.code, name: input.name, unit_id: input.unit_id },
        },
      );
      return readPart(trx, ctx.user, row.id);
    });
  } catch (err) {
    if (isUniqueViolation(err, 'parts_code_key')) throw codeTaken(input.code);
    throw err;
  }
}

async function lockPart(trx: Db, id: string): Promise<Selectable<PartsTable>> {
  const row = await trx
    .selectFrom('parts')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw notFound(id);
  return row;
}

/**
 * Edits the name or the unit; `version` must match. The unit is fixed once the part has stock
 * movements: their quantities are in it (B-62).
 */
export async function updatePart(
  ctx: InventoryContext,
  id: string,
  input: UpdatePart,
): Promise<Part> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockPart(trx, id);
    if (current.version !== input.version) {
      throw new AppError('VERSION_CONFLICT', 'The part was changed by someone else.', {
        current: await readPart(trx, ctx.user, id),
      });
    }
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    if (input.name !== undefined && input.name !== current.name) {
      changes.name = { from: current.name, to: input.name };
    }
    if (input.unit_id !== undefined && input.unit_id !== current.unit_id) {
      changes.unit_id = { from: current.unit_id, to: input.unit_id };
    }
    if (Object.keys(changes).length === 0) return readPart(trx, ctx.user, id);

    if (changes.unit_id) {
      await checkUnit(trx, input.unit_id as string);
      const moved = await trx
        .selectFrom('stock_movements')
        .select('id')
        .where('part_id', '=', id)
        .limit(1)
        .executeTakeFirst();
      if (moved) {
        throw new AppError(
          'UNIT_IN_USE',
          'The part has stock movements in its current unit, so the unit cannot change.',
          { id },
        );
      }
    }
    const name = input.name ?? current.name;
    await trx
      .updateTable('parts')
      .set({
        name,
        unit_id: input.unit_id ?? current.unit_id,
        search_text: searchText(current.code, name),
        version: current.version + 1,
        updated_at: ctx.now,
      })
      .where('id', '=', id)
      .execute();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      { action: 'part.update', entity_type: 'part', entity_id: id, details: { changes } },
    );
    return readPart(trx, ctx.user, id);
  });
}

/**
 * Archives (`archived: true`) or restores a part; repeating it changes nothing. Its stock rows
 * and links stay, but it takes no new stock, reorder points or links while archived (B-62).
 */
export async function setPartArchived(
  ctx: InventoryContext,
  id: string,
  archived: boolean,
): Promise<Part> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockPart(trx, id);
    if ((current.archived_at !== null) === archived) return readPart(trx, ctx.user, id);
    await trx
      .updateTable('parts')
      .set({
        archived_at: archived ? ctx.now : null,
        version: current.version + 1,
        updated_at: ctx.now,
      })
      .where('id', '=', id)
      .execute();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: archived ? 'part.archive' : 'part.restore',
        entity_type: 'part',
        entity_id: id,
        details: { code: current.code },
      },
    );
    return readPart(trx, ctx.user, id);
  });
}

/**
 * Stocks the part in the site (no stock row yet, no `version`) or changes its reorder point
 * (`version` must match). `low_since` follows the new reorder point: it starts when the stock
 * becomes low and clears when it is not (B-61, B-63).
 */
export async function setPartStock(
  ctx: InventoryContext,
  partId: string,
  siteId: string,
  input: SetPartStock,
): Promise<PartStock> {
  const site = await ctx.db
    .selectFrom('sites')
    .select(['id', 'code'])
    .where('id', '=', siteId)
    .executeTakeFirst();
  if (!site || !can(ctx.user, 'parts.manage', { site_id: siteId })) {
    throw new AppError('NOT_FOUND', 'Site not found.', { id: siteId });
  }
  return ctx.db.transaction().execute(async (trx) => {
    const part = await lockPart(trx, partId);
    const current = await trx
      .selectFrom('part_stock')
      .selectAll()
      .where('part_id', '=', partId)
      .where('site_id', '=', siteId)
      .forUpdate()
      .executeTakeFirst();
    if (current?.version !== input.version) {
      throw new AppError('VERSION_CONFLICT', 'The stock was changed by someone else.', {
        current: current ? toPartStock({ ...current, site_code: site.code }) : null,
      });
    }
    if (current && current.reorder_point === input.reorder_point) {
      return toPartStock({ ...current, site_code: site.code });
    }
    if (part.archived_at !== null) throw partArchived(partId);
    const actor = { now: ctx.now, actor: userActor(ctx.user) };

    if (!current) {
      const row = await trx
        .insertInto('part_stock')
        .values({
          id: newId(),
          part_id: partId,
          site_id: siteId,
          reorder_point: input.reorder_point,
          low_since: nextLowSince(0, input.reorder_point, null, ctx.now),
          created_at: ctx.now,
          updated_at: ctx.now,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await audit(trx, actor, {
        action: 'part_stock.create',
        entity_type: 'part_stock',
        entity_id: row.id,
        site_id: siteId,
        details: { part_id: partId, part_code: part.code, reorder_point: input.reorder_point },
      });
      return toPartStock({ ...row, site_code: site.code });
    }

    const row = await trx
      .updateTable('part_stock')
      .set({
        reorder_point: input.reorder_point,
        low_since: nextLowSince(current.on_hand, input.reorder_point, current.low_since, ctx.now),
        version: current.version + 1,
        updated_at: ctx.now,
      })
      .where('id', '=', current.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(trx, actor, {
      action: 'part_stock.update',
      entity_type: 'part_stock',
      entity_id: row.id,
      site_id: siteId,
      details: {
        part_id: partId,
        part_code: part.code,
        changes: { reorder_point: { from: current.reorder_point, to: input.reorder_point } },
      },
    });
    return toPartStock({ ...row, site_code: site.code });
  });
}
