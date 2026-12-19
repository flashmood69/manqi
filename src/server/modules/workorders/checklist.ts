// Checklist steps of a work order (PRD WO-04, DECISIONS B-42): add, rename, mark required and
// reorder. Defining the steps is planning (`work_orders.plan`). Recording results is execution
// (B-04, B-50): each result is an append-only `checklist_result` event, and a step's current
// result is its latest one. Steps are never deleted.

import type { Selectable } from 'kysely';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type {
  AddChecklistItem,
  ChecklistItem,
  ChecklistResult,
  ReorderChecklist,
  SetChecklistResult,
  UpdateChecklistItem,
} from '../../../shared/schemas/work-orders.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import type { WoChecklistItemsTable } from '../../db/schema.ts';
import {
  inWorkOrderOrder,
  lockOpenWorkOrder,
  readableWorkOrder,
  type WorkOrdersContext,
} from './service.ts';

type ItemRow = Selectable<WoChecklistItemsTable>;

type LatestResult = {
  result: ChecklistResult | null;
  value: number | null;
  user_name: string;
  occurred_at: Date;
};

function toItem(row: ItemRow, latest: LatestResult | undefined): ChecklistItem {
  return {
    id: row.id,
    wo_id: row.wo_id,
    sort_order: row.sort_order,
    label: row.label,
    is_required: row.is_required,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
    result: latest?.result ?? null,
    value: latest?.value ?? null,
    result_by_name: latest?.user_name ?? null,
    result_at: latest?.occurred_at.toISOString() ?? null,
  };
}

/** The latest result of each step of the work orders (the newest `checklist_result` event). */
async function latestResults(db: Db, woIds: readonly string[]) {
  const latest = await db
    .selectFrom('wo_events as e')
    .innerJoin('users as u', 'u.id', 'e.user_id')
    .distinctOn('e.checklist_item_id')
    .select(['e.checklist_item_id', 'e.result', 'e.value', 'u.name as user_name', 'e.occurred_at'])
    .where('e.wo_id', 'in', woIds)
    .where('e.event_type', '=', 'checklist_result')
    .orderBy('e.checklist_item_id')
    .orderBy('e.occurred_at', 'desc')
    .orderBy('e.id', 'desc')
    .execute();
  return new Map(latest.map((r) => [r.checklist_item_id, r]));
}

/** The steps with the latest result of each. */
async function withResults(db: Db, woId: string, rows: ItemRow[]): Promise<ChecklistItem[]> {
  const byItem = await latestResults(db, [woId]);
  return rows.map((row) => toItem(row, byItem.get(row.id)));
}

async function withResult(db: Db, woId: string, row: ItemRow): Promise<ChecklistItem> {
  const [item] = await withResults(db, woId, [row]);
  return item as ChecklistItem;
}

function invalid(path: string, message: string): AppError {
  return new AppError('VALIDATION_FAILED', 'The request is invalid.', {
    issues: [{ path, message }],
  });
}

function itemsOf(db: Db, woId: string) {
  return db
    .selectFrom('wo_checklist_items')
    .selectAll()
    .where('wo_id', '=', woId)
    .orderBy('sort_order')
    .orderBy('id')
    .execute();
}

/** The checklist of a WO the user may view, in order. */
export async function listChecklist(
  ctx: WorkOrdersContext,
  woId: string,
): Promise<ChecklistItem[]> {
  await readableWorkOrder(ctx, woId);
  return withResults(ctx.db, woId, await itemsOf(ctx.db, woId));
}

/**
 * The checklists of several work orders in two queries, for the offline work package (B-81,
 * M16 load test): the caller has already read these work orders within the user's sites. The
 * same items as `listChecklist` for each, in the order of `woIds`.
 */
export async function listChecklistsOf(db: Db, woIds: readonly string[]): Promise<ChecklistItem[]> {
  if (woIds.length === 0) return [];
  const rows = await db
    .selectFrom('wo_checklist_items')
    .selectAll()
    .where('wo_id', 'in', woIds)
    .orderBy('sort_order')
    .orderBy('id')
    .execute();
  const byItem = await latestResults(db, woIds);
  return inWorkOrderOrder(woIds, rows).map((row) => toItem(row, byItem.get(row.id)));
}

/** Appends a step; a retry with the same op_id returns the step it added. */
export async function addChecklistItem(
  ctx: WorkOrdersContext,
  woId: string,
  input: AddChecklistItem,
): Promise<ChecklistItem> {
  return ctx.db.transaction().execute(async (trx) => {
    const wo = await lockOpenWorkOrder(ctx, trx, woId, 'work_orders.plan');
    const existing = await trx
      .selectFrom('wo_checklist_items')
      .selectAll()
      .where('op_id', '=', input.op_id)
      .executeTakeFirst();
    if (existing) {
      if (existing.wo_id !== woId) {
        throw invalid('op_id', 'was already used for another work order');
      }
      return withResult(trx, woId, existing);
    }
    const last = await trx
      .selectFrom('wo_checklist_items')
      .select((eb) => eb.fn.max('sort_order').as('max'))
      .where('wo_id', '=', woId)
      .executeTakeFirstOrThrow();
    const row = await trx
      .insertInto('wo_checklist_items')
      .values({
        id: newId(),
        op_id: input.op_id,
        wo_id: woId,
        sort_order: (last.max ?? 0) + 1,
        label: input.label,
        is_required: input.is_required,
        created_at: ctx.now,
        updated_at: ctx.now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'work_order.checklist_add',
        entity_type: 'work_order',
        entity_id: woId,
        site_id: wo.site_id,
        details: { item_id: row.id, label: row.label, is_required: row.is_required },
      },
    );
    return toItem(row, undefined);
  });
}

/** Renames a step or changes its required flag. */
export async function updateChecklistItem(
  ctx: WorkOrdersContext,
  woId: string,
  itemId: string,
  input: UpdateChecklistItem,
): Promise<ChecklistItem> {
  return ctx.db.transaction().execute(async (trx) => {
    const wo = await lockOpenWorkOrder(ctx, trx, woId, 'work_orders.plan');
    const current = await trx
      .selectFrom('wo_checklist_items')
      .selectAll()
      .where('id', '=', itemId)
      .where('wo_id', '=', woId)
      .executeTakeFirst();
    if (!current) {
      throw new AppError('NOT_FOUND', 'Checklist item not found.', { id: itemId });
    }
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    if (input.label !== undefined && input.label !== current.label) {
      changes.label = { from: current.label, to: input.label };
    }
    if (input.is_required !== undefined && input.is_required !== current.is_required) {
      changes.is_required = { from: current.is_required, to: input.is_required };
    }
    if (Object.keys(changes).length === 0) return withResult(trx, woId, current);

    const row = await trx
      .updateTable('wo_checklist_items')
      .set({
        label: input.label ?? current.label,
        is_required: input.is_required ?? current.is_required,
        updated_at: ctx.now,
      })
      .where('id', '=', itemId)
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'work_order.checklist_update',
        entity_type: 'work_order',
        entity_id: woId,
        site_id: wo.site_id,
        details: { item_id: itemId, changes },
      },
    );
    return withResult(trx, woId, row);
  });
}

/** Puts the steps in the given order; `item_ids` must list every step of the WO once. */
export async function reorderChecklist(
  ctx: WorkOrdersContext,
  woId: string,
  input: ReorderChecklist,
): Promise<ChecklistItem[]> {
  return ctx.db.transaction().execute(async (trx) => {
    const wo = await lockOpenWorkOrder(ctx, trx, woId, 'work_orders.plan');
    const current = await itemsOf(trx, woId);
    const ids = new Set(current.map((item) => item.id));
    const complete =
      input.item_ids.length === current.length &&
      new Set(input.item_ids).size === current.length &&
      input.item_ids.every((id) => ids.has(id));
    if (!complete) {
      throw invalid('item_ids', 'must list every checklist item of the work order once');
    }
    if (current.every((item, index) => item.id === input.item_ids[index])) {
      return withResults(trx, woId, current);
    }

    for (const [index, id] of input.item_ids.entries()) {
      await trx
        .updateTable('wo_checklist_items')
        .set({ sort_order: index + 1, updated_at: ctx.now })
        .where('id', '=', id)
        .execute();
    }
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'work_order.checklist_reorder',
        entity_type: 'work_order',
        entity_id: woId,
        site_id: wo.site_id,
        details: { from: current.map((item) => item.id), to: input.item_ids },
      },
    );
    return withResults(trx, woId, await itemsOf(trx, woId));
  });
}

/**
 * Records a result for a step (execution). A retry with the same op_id records nothing; the
 * answer is the step with its latest result.
 */
export async function setChecklistResult(
  ctx: WorkOrdersContext,
  woId: string,
  itemId: string,
  input: SetChecklistResult,
): Promise<ChecklistItem> {
  return ctx.db.transaction().execute(async (trx) => {
    const wo = await lockOpenWorkOrder(ctx, trx, woId, 'work_orders.execute');
    const item = await trx
      .selectFrom('wo_checklist_items')
      .selectAll()
      .where('id', '=', itemId)
      .where('wo_id', '=', woId)
      .executeTakeFirst();
    if (!item) throw new AppError('NOT_FOUND', 'Checklist item not found.', { id: itemId });
    const existing = await trx
      .selectFrom('wo_events')
      .select(['wo_id', 'event_type', 'checklist_item_id'])
      .where('op_id', '=', input.op_id)
      .executeTakeFirst();
    if (existing) {
      if (existing.event_type !== 'checklist_result' || existing.checklist_item_id !== itemId) {
        throw invalid('op_id', 'was already used for another change');
      }
      return withResult(trx, woId, item);
    }
    const id = newId();
    const value = input.result === 'value' ? (input.value ?? null) : null;
    await trx
      .insertInto('wo_events')
      .values({
        id,
        op_id: input.op_id,
        wo_id: woId,
        user_id: ctx.user.id,
        event_type: 'checklist_result',
        checklist_item_id: itemId,
        result: input.result,
        value,
        occurred_at: ctx.occurredAt ?? ctx.now,
        created_at: ctx.now,
      })
      .execute();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'work_order.checklist_result',
        entity_type: 'work_order',
        entity_id: woId,
        site_id: wo.site_id,
        details: { event_id: id, item_id: itemId, result: input.result, value },
      },
    );
    return withResult(trx, woId, item);
  });
}
