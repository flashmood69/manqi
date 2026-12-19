// Stock movements (PRD INV-02, INV-03; DECISIONS B-15, B-61, B-63): the append-only ledger.
// Admins and Managers of a site receive and adjust stock there (`parts.manage`); those who
// execute a work order consume parts on it and return them (`work_orders.execute`, in the WO's
// site). Every movement writes its ledger row and changes `on_hand` by the same quantity with a
// relative update in one transaction, so `on_hand` always equals the sum of the ledger. The
// unique `op_id` makes retries (and later the offline outbox) write once.

import type { Selectable } from 'kysely';
import { sql } from 'kysely';
import {
  checkMovement,
  DEFAULT_INVENTORY_SETTINGS,
  type InventorySettings,
  nextLowSince,
} from '../../../shared/domain/inventory.ts';
import { can } from '../../../shared/domain/permissions.ts';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type {
  CreateStockMovement,
  MovementListQuery,
  StockMovement,
  StockMovementResult,
  StockMovementType,
  WoPartMovement,
} from '../../../shared/schemas/inventory.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import { isUniqueViolation } from '../../db/errors.ts';
import type { PartsTable } from '../../db/schema.ts';
import { siteScope } from '../../http/authorize.ts';
import { inWorkOrderOrder, lockOpenWorkOrder, readableWorkOrder } from '../workorders/service.ts';
import { type InventoryContext, partArchived, toPartStock } from './parts.ts';

function invalid(path: string, message: string): AppError {
  return new AppError('VALIDATION_FAILED', 'The request is invalid.', {
    issues: [{ path, message }],
  });
}

function movementsQuery(db: Db) {
  return db
    .selectFrom('stock_movements as m')
    .innerJoin('parts as p', 'p.id', 'm.part_id')
    .innerJoin('lookups as u', 'u.id', 'p.unit_id')
    .innerJoin('sites as st', 'st.id', 'm.site_id')
    .innerJoin('users as us', 'us.id', 'm.user_id')
    .leftJoin('work_orders as w', 'w.id', 'm.wo_id')
    .select([
      'm.id',
      'm.part_id',
      'p.code as part_code',
      'p.name as part_name',
      'u.code as unit_code',
      'm.site_id',
      'st.code as site_code',
      'm.movement_type',
      'm.quantity',
      'm.reason',
      'm.wo_id',
      'w.number as wo_number',
      'm.user_id',
      'us.name as user_name',
      'm.occurred_at',
      'm.created_at',
    ]);
}

type MovementRow = Awaited<ReturnType<ReturnType<typeof movementsQuery>['execute']>>[number];

function toMovement(row: MovementRow): StockMovement {
  return {
    ...row,
    occurred_at: row.occurred_at.toISOString(),
    created_at: row.created_at.toISOString(),
  };
}

/** One movement to write: `quantity` is the signed change of `on_hand`. */
type Movement = {
  op_id: string;
  part: Selectable<PartsTable>;
  site: { id: string; code: string };
  movement_type: StockMovementType;
  quantity: number;
  reason: string | null;
  wo_id: string | null;
};

async function result(trx: Db, movementId: string, stockId: string, siteCode: string) {
  const movement = await movementsQuery(trx)
    .where('m.id', '=', movementId)
    .executeTakeFirstOrThrow();
  const stock = await trx
    .selectFrom('part_stock')
    .selectAll()
    .where('id', '=', stockId)
    .executeTakeFirstOrThrow();
  return { movement: toMovement(movement), stock: toPartStock({ ...stock, site_code: siteCode }) };
}

/**
 * Writes one movement inside `trx` (B-63): locks the stock row, answers a retry with the same
 * `op_id` with the movement it wrote, applies the archived-part, return and negative-stock
 * rules, stocks the part in the site on its first movement there, then writes the ledger row,
 * the relative `on_hand` update (with the low-stock crossing) and the audit event.
 */
async function applyMovement(
  ctx: InventoryContext,
  trx: Db,
  m: Movement,
  settings: InventorySettings,
): Promise<StockMovementResult> {
  let stock = await trx
    .selectFrom('part_stock')
    .selectAll()
    .where('part_id', '=', m.part.id)
    .where('site_id', '=', m.site.id)
    .forUpdate()
    .executeTakeFirst();

  const existing = await trx
    .selectFrom('stock_movements')
    .selectAll()
    .where('op_id', '=', m.op_id)
    .executeTakeFirst();
  if (existing) {
    const same =
      existing.part_id === m.part.id &&
      existing.site_id === m.site.id &&
      existing.movement_type === m.movement_type &&
      existing.quantity === m.quantity &&
      existing.wo_id === m.wo_id;
    if (!same || !stock) throw invalid('op_id', 'was already used for another change');
    return result(trx, existing.id, stock.id, m.site.code);
  }

  const archived = m.part.archived_at !== null;
  // An archived part is no longer bought or stocked anywhere new (B-62, B-63); what is on
  // hand can still be used, returned and corrected.
  if (archived && (m.movement_type === 'receive' || !stock)) throw partArchived(m.part.id);

  if (m.movement_type === 'return') {
    const { total } = await trx
      .selectFrom('stock_movements')
      .select((eb) => eb.fn.coalesce(eb.fn.sum<number>('quantity'), sql<number>`0`).as('total'))
      .where('wo_id', '=', m.wo_id)
      .where('part_id', '=', m.part.id)
      .executeTakeFirstOrThrow();
    const used = -Number(total);
    if (m.quantity > used) {
      throw new AppError(
        'RETURN_EXCEEDS_USE',
        'More would be returned than the work order used of this part.',
        { part_id: m.part.id, used },
      );
    }
  }

  const audited = { now: ctx.now, actor: userActor(ctx.user) };
  if (!stock) {
    stock = await trx
      .insertInto('part_stock')
      .values({
        id: newId(),
        part_id: m.part.id,
        site_id: m.site.id,
        created_at: ctx.now,
        updated_at: ctx.now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(trx, audited, {
      action: 'part_stock.create',
      entity_type: 'part_stock',
      entity_id: stock.id,
      site_id: m.site.id,
      details: { part_id: m.part.id, part_code: m.part.code, reorder_point: null },
    });
  }

  const check = checkMovement(stock.on_hand, m.quantity, settings);
  if (!check.ok && check.reason === 'out_of_range') {
    throw invalid('quantity', 'would take stock beyond the largest quantity');
  }
  if (!check.ok) {
    throw new AppError('INSUFFICIENT_STOCK', 'There is not enough stock for this.', {
      part_id: m.part.id,
      site_id: m.site.id,
      on_hand: stock.on_hand,
    });
  }

  const id = newId();
  await trx
    .insertInto('stock_movements')
    .values({
      id,
      op_id: m.op_id,
      part_id: m.part.id,
      site_id: m.site.id,
      movement_type: m.movement_type,
      quantity: m.quantity,
      reason: m.reason,
      wo_id: m.wo_id,
      user_id: ctx.user.id,
      occurred_at: ctx.occurredAt ?? ctx.now,
      created_at: ctx.now,
    })
    .execute();
  await trx
    .updateTable('part_stock')
    .set({
      on_hand: sql<number>`on_hand + ${m.quantity}`,
      low_since: nextLowSince(check.on_hand, stock.reorder_point, stock.low_since, ctx.now),
      updated_at: ctx.now,
    })
    .where('id', '=', stock.id)
    .execute();
  await audit(trx, audited, {
    action: `stock.${m.movement_type}`,
    entity_type: 'stock_movement',
    entity_id: id,
    site_id: m.site.id,
    details: {
      part_id: m.part.id,
      part_code: m.part.code,
      quantity: m.quantity,
      ...(m.reason !== null ? { reason: m.reason } : {}),
      ...(m.wo_id !== null ? { wo_id: m.wo_id } : {}),
    },
  });
  return result(trx, id, stock.id, m.site.code);
}

/**
 * Runs `write` in a transaction. Two first attempts with the same `op_id` can both pass the
 * retry check; the loser hits the unique key and runs once more, now finding the winner's row.
 */
async function withOpRetry<T>(db: Db, write: (trx: Db) => Promise<T>): Promise<T> {
  try {
    return await db.transaction().execute(write);
  } catch (err) {
    if (!isUniqueViolation(err, 'stock_movements_op_id_key')) throw err;
    return db.transaction().execute(write);
  }
}

async function sharePart(trx: Db, id: string): Promise<Selectable<PartsTable> | undefined> {
  return trx.selectFrom('parts').selectAll().where('id', '=', id).forShare().executeTakeFirst();
}

/** Receives or adjusts stock of a part in a site the user manages (B-15). */
export async function createStockMovement(
  ctx: InventoryContext,
  partId: string,
  input: CreateStockMovement,
  settings: InventorySettings = DEFAULT_INVENTORY_SETTINGS,
): Promise<StockMovementResult> {
  const site = await ctx.db
    .selectFrom('sites')
    .select(['id', 'code'])
    .where('id', '=', input.site_id)
    .executeTakeFirst();
  if (!site || !can(ctx.user, 'parts.manage', { site_id: site.id })) {
    throw new AppError('NOT_FOUND', 'Site not found.', { id: input.site_id });
  }
  return withOpRetry(ctx.db, async (trx) => {
    const part = await sharePart(trx, partId);
    if (!part) throw new AppError('NOT_FOUND', 'Part not found.', { id: partId });
    return applyMovement(
      ctx,
      trx,
      {
        op_id: input.op_id,
        part,
        site,
        movement_type: input.movement_type,
        quantity: input.quantity,
        reason: input.movement_type === 'adjust' ? input.reason : null,
        wo_id: null,
      },
      settings,
    );
  });
}

/**
 * Consumes a part on a work order or returns it to stock, in the WO's site (INV-03). Like
 * notes and labor, this is execution on a WO that is not verified or cancelled (B-63).
 */
export async function recordWoPartMovement(
  ctx: InventoryContext,
  woId: string,
  input: WoPartMovement,
  settings: InventorySettings = DEFAULT_INVENTORY_SETTINGS,
): Promise<StockMovementResult> {
  return withOpRetry(ctx.db, async (trx) => {
    const wo = await lockOpenWorkOrder(ctx, trx, woId, 'work_orders.execute');
    const part = await sharePart(trx, input.part_id);
    if (!part) throw invalid('part_id', 'must be a part');
    const site = await trx
      .selectFrom('sites')
      .select(['id', 'code'])
      .where('id', '=', wo.site_id)
      .executeTakeFirstOrThrow();
    return applyMovement(
      ctx,
      trx,
      {
        op_id: input.op_id,
        part,
        site,
        movement_type: input.movement_type,
        quantity: input.movement_type === 'consume' ? -input.quantity : input.quantity,
        reason: null,
        wo_id: wo.id,
      },
      settings,
    );
  });
}

/** The ledger of a part in the user's sites (or one of them), newest first. */
export async function listPartMovements(
  ctx: InventoryContext,
  partId: string,
  query: MovementListQuery,
): Promise<ListResponse<StockMovement>> {
  const part = await ctx.db
    .selectFrom('parts')
    .select('id')
    .where('id', '=', partId)
    .executeTakeFirst();
  if (!part) throw new AppError('NOT_FOUND', 'Part not found.', { id: partId });
  const scope = siteScope(ctx.user);
  let sites = scope;
  if (query.site_id !== undefined) {
    sites = scope === null || scope.includes(query.site_id) ? [query.site_id] : [];
  }
  if (sites?.length === 0) return { items: [], total: 0 };
  let base = ctx.db.selectFrom('stock_movements as m').where('m.part_id', '=', partId);
  if (sites !== null) base = base.where('m.site_id', 'in', sites);
  const { total } = await base
    .select((eb) => eb.fn.countAll<number>().as('total'))
    .executeTakeFirstOrThrow();
  let rows = movementsQuery(ctx.db).where('m.part_id', '=', partId);
  if (sites !== null) rows = rows.where('m.site_id', 'in', sites);
  const items = await rows
    .orderBy('m.occurred_at', 'desc')
    .orderBy('m.created_at', 'desc')
    .orderBy('m.id', 'desc')
    .limit(query.limit)
    .offset(query.offset)
    .execute();
  return { items: items.map(toMovement), total: Number(total) };
}

/** The parts used and returned on a work order the user may view, oldest first (B-61). */
export async function listWoPartMovements(
  ctx: InventoryContext,
  woId: string,
): Promise<ListResponse<StockMovement>> {
  await readableWorkOrder(ctx, woId);
  const rows = await movementsQuery(ctx.db)
    .where('m.wo_id', '=', woId)
    .orderBy('m.occurred_at')
    .orderBy('m.created_at')
    .orderBy('m.id')
    .execute();
  return { items: rows.map(toMovement), total: rows.length };
}

/**
 * The parts used and returned on several work orders in one query, for the offline work
 * package (B-81, M16 load test): the caller has already read these work orders within the
 * user's sites. The same movements as `listWoPartMovements` for each, in the order of `woIds`.
 */
export async function listWoPartMovementsOf(
  db: Db,
  woIds: readonly string[],
): Promise<StockMovement[]> {
  if (woIds.length === 0) return [];
  const rows = await movementsQuery(db)
    .where('m.wo_id', 'in', woIds)
    .orderBy('m.occurred_at')
    .orderBy('m.created_at')
    .orderBy('m.id')
    .execute();
  return inWorkOrderOrder(woIds, rows).map(toMovement);
}
