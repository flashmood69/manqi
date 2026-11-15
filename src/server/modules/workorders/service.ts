// Work orders (PRD WO-01, WO-02, DECISIONS B-02, B-03, B-30, B-38, B-40): create, read and edit,
// including assignment, priority and the planning fields. Status changes are transitions
// (shared/domain/workorder.ts) with their own endpoint. Never deleted: cancelled instead.

import type { Selectable } from 'kysely';
import { can } from '../../../shared/domain/permissions.ts';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import {
  type CreateWorkOrder,
  type UpdateWorkOrder,
  WO_PLANNING_FIELDS,
  type WorkOrder,
} from '../../../shared/schemas/work-orders.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import type { WorkOrdersTable } from '../../db/schema.ts';

export type WorkOrdersContext = { db: Db; now: Date; user: SessionUser };

type WorkOrderRow = Selectable<WorkOrdersTable>;

export function toWorkOrder(row: WorkOrderRow): WorkOrder {
  return {
    id: row.id,
    number: row.number,
    site_id: row.site_id,
    asset_id: row.asset_id,
    category_id: row.category_id,
    request_id: row.request_id,
    kind: row.kind,
    title: row.title,
    description: row.description,
    priority: row.priority,
    status: row.status,
    hold_reason: row.hold_reason,
    assignee_id: row.assignee_id,
    planned_start_on: row.planned_start_on,
    due_on: row.due_on,
    estimated_minutes: row.estimated_minutes,
    created_by: row.created_by,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function invalid(path: string, message: string): AppError {
  return new AppError('VALIDATION_FAILED', 'The request is invalid.', {
    issues: [{ path, message }],
  });
}

function forbidden(action: string): AppError {
  return new AppError('FORBIDDEN', 'You are not allowed to do this.', { action });
}

function notFound(id: string): AppError {
  return new AppError('NOT_FOUND', 'Work order not found.', { id });
}

/** A newly chosen asset must be an active asset of the WO's site. */
async function checkAsset(trx: Db, siteId: string, assetId: string | null): Promise<void> {
  if (assetId === null) return;
  const row = await trx
    .selectFrom('assets')
    .select('id')
    .where('id', '=', assetId)
    .where('site_id', '=', siteId)
    .where('archived_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw invalid('asset_id', 'must be an active asset of the site');
}

/** A newly chosen category must be an active `work_category` lookup (B-30). */
async function checkCategory(trx: Db, categoryId: string | null): Promise<void> {
  if (categoryId === null) return;
  const row = await trx
    .selectFrom('lookups')
    .select('id')
    .where('id', '=', categoryId)
    .where('category', '=', 'work_category')
    .where('archived_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw invalid('category_id', 'must be an active work category');
}

/** A newly chosen assignee must be an enabled technician of the WO's site (B-03, B-40). */
async function checkAssignee(trx: Db, siteId: string, userId: string | null): Promise<void> {
  if (userId === null) return;
  const row = await trx
    .selectFrom('users as u')
    .innerJoin('user_sites as us', 'us.user_id', 'u.id')
    .select('u.id')
    .where('u.id', '=', userId)
    .where('u.role', '=', 'technician')
    .where('u.disabled_at', 'is', null)
    .where('us.site_id', '=', siteId)
    .executeTakeFirst();
  if (!row) throw invalid('assignee_id', 'must be an enabled technician of the site');
}

/**
 * Creates a work order; a retry with the same op_id returns the WO it created. Creating needs
 * `work_orders.create` for the site and kind; setting any planning field also needs
 * `work_orders.plan` (a technician's corrective WO is unplanned, PRD §13).
 */
export async function createWorkOrder(
  ctx: WorkOrdersContext,
  input: CreateWorkOrder,
): Promise<WorkOrder> {
  if (!can(ctx.user, 'work_orders.create', { site_id: input.site_id, wo_kind: input.kind })) {
    throw forbidden('work_orders.create');
  }
  const plans = WO_PLANNING_FIELDS.some((field) => input[field] !== undefined);
  if (plans && !can(ctx.user, 'work_orders.plan', { site_id: input.site_id })) {
    throw forbidden('work_orders.plan');
  }

  return ctx.db.transaction().execute(async (trx) => {
    const existing = await trx
      .selectFrom('work_orders')
      .selectAll()
      .where('op_id', '=', input.op_id)
      .executeTakeFirst();
    if (existing) return toWorkOrder(existing);

    const site = await trx
      .selectFrom('sites')
      .select('id')
      .where('id', '=', input.site_id)
      .where('archived_at', 'is', null)
      .executeTakeFirst();
    if (!site) throw invalid('site_id', 'must be an active site');
    await checkAsset(trx, input.site_id, input.asset_id);
    await checkCategory(trx, input.category_id);
    const assigneeId = input.assignee_id ?? null;
    await checkAssignee(trx, input.site_id, assigneeId);

    const row = await trx
      .insertInto('work_orders')
      .values({
        id: newId(),
        op_id: input.op_id,
        site_id: input.site_id,
        asset_id: input.asset_id,
        category_id: input.category_id,
        kind: input.kind,
        title: input.title,
        description: input.description,
        priority: input.priority ?? 'medium',
        assignee_id: assigneeId,
        planned_start_on: input.planned_start_on ?? null,
        due_on: input.due_on ?? null,
        estimated_minutes: input.estimated_minutes ?? null,
        created_by: ctx.user.id,
        created_at: ctx.now,
        updated_at: ctx.now,
      })
      .onConflict((oc) => oc.column('op_id').doNothing())
      .returningAll()
      .executeTakeFirst();
    if (!row) {
      // A concurrent retry with the same op_id won the insert.
      const winner = await trx
        .selectFrom('work_orders')
        .selectAll()
        .where('op_id', '=', input.op_id)
        .executeTakeFirstOrThrow();
      return toWorkOrder(winner);
    }
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'work_order.create',
        entity_type: 'work_order',
        entity_id: row.id,
        site_id: row.site_id,
        details: {
          number: row.number,
          kind: row.kind,
          title: row.title,
          asset_id: row.asset_id,
          category_id: row.category_id,
          priority: row.priority,
          assignee_id: row.assignee_id,
          planned_start_on: row.planned_start_on,
          due_on: row.due_on,
          estimated_minutes: row.estimated_minutes,
        },
      },
    );
    return toWorkOrder(row);
  });
}

/** One work order; one of a site the user cannot view is reported as not found. */
export async function getWorkOrder(ctx: WorkOrdersContext, id: string): Promise<WorkOrder> {
  const row = await ctx.db
    .selectFrom('work_orders')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst();
  if (!row || !can(ctx.user, 'work_orders.view', { site_id: row.site_id })) throw notFound(id);
  return toWorkOrder(row);
}

const EDITABLE_FIELDS = [
  'title',
  'description',
  'asset_id',
  'category_id',
  'priority',
  'assignee_id',
  'planned_start_on',
  'due_on',
  'estimated_minutes',
] as const;

/**
 * Edits, assigns, prioritizes and plans a work order (`work_orders.plan`); `version` must match.
 * Verified and cancelled WOs are final (B-02) and cannot be edited (B-40). Only newly chosen
 * references are checked, so a WO keeps an asset, category or assignee archived since.
 */
export async function updateWorkOrder(
  ctx: WorkOrdersContext,
  id: string,
  input: UpdateWorkOrder,
): Promise<WorkOrder> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await trx
      .selectFrom('work_orders')
      .selectAll()
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!current || !can(ctx.user, 'work_orders.plan', { site_id: current.site_id })) {
      throw notFound(id);
    }
    if (current.version !== input.version) {
      throw new AppError('VERSION_CONFLICT', 'The work order was changed by someone else.', {
        current: toWorkOrder(current),
      });
    }
    if (current.status === 'verified' || current.status === 'cancelled') {
      throw new AppError('WO_CLOSED', 'A verified or cancelled work order cannot be changed.', {
        status: current.status,
      });
    }

    const changes: Record<string, { from: unknown; to: unknown }> = {};
    const next: Partial<Pick<WorkOrderRow, (typeof EDITABLE_FIELDS)[number]>> = {};
    for (const key of EDITABLE_FIELDS) {
      const to = input[key];
      if (to !== undefined && to !== current[key]) {
        changes[key] = { from: current[key], to };
        Object.assign(next, { [key]: to });
      }
    }
    if (Object.keys(changes).length === 0) return toWorkOrder(current);

    if (next.asset_id !== undefined) await checkAsset(trx, current.site_id, next.asset_id);
    if (next.category_id !== undefined) await checkCategory(trx, next.category_id);
    if (next.assignee_id !== undefined) {
      await checkAssignee(trx, current.site_id, next.assignee_id);
    }

    const row = await trx
      .updateTable('work_orders')
      .set({ ...next, version: current.version + 1, updated_at: ctx.now })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'work_order.update',
        entity_type: 'work_order',
        entity_id: id,
        site_id: row.site_id,
        details: { changes },
      },
    );
    return toWorkOrder(row);
  });
}
