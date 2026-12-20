// Work orders (PRD WO-01–03, WO-08, DECISIONS B-02, B-03, B-30, B-38–B-41, B-52): create, read
// and edit, including assignment, priority and the planning fields, and status transitions
// checked by shared/domain/workorder.ts (and completion.ts before `complete`) and recorded as
// `wo_events`. Never deleted: cancelled instead.

import type { Insertable, Selectable } from 'kysely';
import { checkCompletion, DEFAULT_COMPLETION_SETTINGS } from '../../../shared/domain/completion.ts';
import { can } from '../../../shared/domain/permissions.ts';
import {
  allowsFollowUp,
  checkTransition,
  DEFAULT_WORK_ORDER_SETTINGS,
  type TransitionProblem,
  WO_TRANSITIONS,
  type WorkOrderSettings,
  workOrderSettingsFor,
} from '../../../shared/domain/workorder.ts';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import {
  type CreateWorkOrder,
  type TransitionWorkOrder,
  type UpdateWorkOrder,
  WO_FAILURE_CATEGORY,
  WO_FAILURE_FIELDS,
  WO_PLANNING_FIELDS,
  type WoFailureField,
  type WorkOrder,
  type WorkOrderListItem,
} from '../../../shared/schemas/work-orders.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import type { WorkOrdersTable } from '../../db/schema.ts';
import { notifyWorkOrder } from './notify.ts';

export type WorkOrdersContext = {
  db: Db;
  now: Date;
  user: SessionUser;
  /**
   * When the change happened, for `occurred_at` of the timeline entry it writes: set by the
   * offline push to the device's time (`offlineOccurredAt()`, B-81); `now` otherwise.
   */
  occurredAt?: Date;
};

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
    failure_problem_id: row.failure_problem_id,
    failure_cause_id: row.failure_cause_id,
    failure_remedy_id: row.failure_remedy_id,
    parent_wo_id: row.parent_wo_id,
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

function closed(status: WorkOrderRow['status']): AppError {
  return new AppError('WO_CLOSED', 'A verified or cancelled work order cannot be changed.', {
    status,
  });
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
export async function checkCategory(trx: Db, categoryId: string | null): Promise<void> {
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
 * `work_orders.plan` (a technician's corrective WO is unplanned, PRD §13). A follow-up names
 * its parent: a closed WO of the same site the user can see (B-53).
 */
export async function createWorkOrder(
  ctx: WorkOrdersContext,
  input: CreateWorkOrder,
  settings: WorkOrderSettings = DEFAULT_WORK_ORDER_SETTINGS,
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
    await checkParent(ctx, trx, input.site_id, input.parent_wo_id, settings);

    const row = await insertWorkOrder(ctx, trx, {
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
      parent_wo_id: input.parent_wo_id,
    });
    if (row) return toWorkOrder(row);
    // A concurrent retry with the same op_id won the insert.
    const winner = await trx
      .selectFrom('work_orders')
      .selectAll()
      .where('op_id', '=', input.op_id)
      .executeTakeFirstOrThrow();
    return toWorkOrder(winner);
  });
}

/**
 * Inserts a WO created by the user, with its `work_order.create` audit event, inside the
 * caller's transaction. Returns null when a concurrent insert with the same op_id won.
 * The caller checks permissions and references.
 */
export async function insertWorkOrder(
  ctx: WorkOrdersContext,
  trx: Db,
  values: Omit<Insertable<WorkOrdersTable>, 'id' | 'created_by' | 'created_at' | 'updated_at'>,
): Promise<WorkOrderRow | null> {
  const row = await trx
    .insertInto('work_orders')
    .values({
      ...values,
      id: newId(),
      created_by: ctx.user.id,
      created_at: ctx.now,
      updated_at: ctx.now,
    })
    .onConflict((oc) => oc.column('op_id').doNothing())
    .returningAll()
    .executeTakeFirst();
  if (!row) return null;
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
        request_id: row.request_id,
        priority: row.priority,
        assignee_id: row.assignee_id,
        planned_start_on: row.planned_start_on,
        due_on: row.due_on,
        estimated_minutes: row.estimated_minutes,
        parent_wo_id: row.parent_wo_id,
      },
    },
  );
  await notifyWorkOrder(trx, ctx.now, { before: null, after: row, actorId: ctx.user.id });
  return row;
}

/** The parent of a follow-up: a closed WO of the same site the user can see (B-53). */
async function checkParent(
  ctx: WorkOrdersContext,
  trx: Db,
  siteId: string,
  parentId: string | null,
  settings: WorkOrderSettings,
): Promise<void> {
  if (parentId === null) return;
  const parent = await trx
    .selectFrom('work_orders')
    .select(['site_id', 'status'])
    .where('id', '=', parentId)
    .executeTakeFirst();
  if (!parent || !can(ctx.user, 'work_orders.view', { site_id: parent.site_id })) {
    throw invalid('parent_wo_id', 'must be a work order you can see');
  }
  if (parent.site_id !== siteId) {
    throw invalid('parent_wo_id', 'must be a work order of the same site');
  }
  if (!allowsFollowUp(parent.status, settings)) {
    throw invalid(
      'parent_wo_id',
      settings.require_verification
        ? 'must be verified or cancelled (reopen a completed work order instead)'
        : 'must be completed, verified or cancelled',
    );
  }
}

/** The row of a WO the user may view; one of a site the user cannot view is not found. */
/**
 * Rows of several work orders regrouped in the order of `woIds`, keeping each one's own order:
 * the offline package lists children work order by work order (B-81).
 */
export function inWorkOrderOrder<T extends { wo_id: string | null }>(
  woIds: readonly string[],
  rows: readonly T[],
): T[] {
  const byWo = new Map<string, T[]>();
  for (const row of rows) {
    if (row.wo_id === null) continue;
    const list = byWo.get(row.wo_id);
    if (list) list.push(row);
    else byWo.set(row.wo_id, [row]);
  }
  return woIds.flatMap((id) => byWo.get(id) ?? []);
}

export async function readableWorkOrder(ctx: WorkOrdersContext, id: string): Promise<WorkOrderRow> {
  const row = await ctx.db
    .selectFrom('work_orders')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst();
  if (!row || !can(ctx.user, 'work_orders.view', { site_id: row.site_id })) throw notFound(id);
  return row;
}

/** One work order, with the asset and assignee names the detail page shows. */
export async function getWorkOrder(ctx: WorkOrdersContext, id: string): Promise<WorkOrderListItem> {
  const row = await readableWorkOrder(ctx, id);
  const names = await ctx.db
    .selectFrom('work_orders as wo')
    .leftJoin('assets as a', 'a.id', 'wo.asset_id')
    .leftJoin('users as u', 'u.id', 'wo.assignee_id')
    .leftJoin('work_orders as p', 'p.id', 'wo.parent_wo_id')
    .select([
      'a.code as asset_code',
      'a.name as asset_name',
      'u.name as assignee_name',
      'p.number as parent_number',
    ])
    .where('wo.id', '=', id)
    .executeTakeFirstOrThrow();
  return { ...toWorkOrder(row), ...names };
}

/**
 * Locks a WO for a change to its checklist or timeline: not found when the user cannot view
 * it, `403` without `action` on it (execute: the assignee unless the setting allows any
 * technician), `409 WO_CLOSED` when verified or cancelled (B-40, B-42).
 */
export async function lockOpenWorkOrder(
  ctx: WorkOrdersContext,
  trx: Db,
  id: string,
  action: 'work_orders.plan' | 'work_orders.execute',
): Promise<WorkOrderRow> {
  const row = await trx
    .selectFrom('work_orders')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!row || !can(ctx.user, 'work_orders.view', { site_id: row.site_id })) throw notFound(id);
  if (!can(ctx.user, action, { site_id: row.site_id, assignee_id: row.assignee_id })) {
    throw forbidden(action);
  }
  if (row.status === 'verified' || row.status === 'cancelled') throw closed(row.status);
  return row;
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
      throw closed(current.status);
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
    await notifyWorkOrder(trx, ctx.now, { before: current, after: row, actorId: ctx.user.id });
    return toWorkOrder(row);
  });
}

/** The API error for a transition `checkTransition` refused. */
function transitionError(
  problem: TransitionProblem,
  input: TransitionWorkOrder,
  status: WorkOrderRow['status'],
): AppError {
  switch (problem) {
    case 'FORBIDDEN':
      return forbidden(WO_TRANSITIONS[input.transition].permission);
    case 'INVALID_TRANSITION':
      return new AppError('WO_INVALID_TRANSITION', 'The work order status does not allow this.', {
        status,
        transition: input.transition,
      });
    case 'HOLD_REASON_REQUIRED':
      return invalid('hold_reason', 'is required');
    case 'REASON_REQUIRED':
      return invalid('reason', 'is required');
    case 'NO_ASSIGNEE':
      return new AppError('WO_NO_ASSIGNEE', 'Assign the work order before starting it.');
    case 'VERIFIER_IS_COMPLETER':
      return new AppError(
        'WO_VERIFIER_IS_COMPLETER',
        'Work must be verified by someone other than the person who completed it.',
      );
    case 'VERIFICATION_DISABLED':
      return new AppError('WO_VERIFICATION_DISABLED', 'Verification is switched off.');
  }
}

type FailureCodes = Record<WoFailureField, string | null>;

/**
 * Before `complete` (B-04, B-52): checks the failure codes sent, then the completion rules of
 * `checkCompletion()` with the codes the WO will have. Returns those codes.
 */
async function checkCompletable(
  trx: Db,
  wo: WorkOrderRow,
  input: TransitionWorkOrder,
): Promise<FailureCodes> {
  const codes: FailureCodes = {
    failure_problem_id: wo.failure_problem_id,
    failure_cause_id: wo.failure_cause_id,
    failure_remedy_id: wo.failure_remedy_id,
  };
  for (const field of WO_FAILURE_FIELDS) {
    const id = input[field];
    if (id === undefined) continue;
    if (wo.kind !== 'corrective') throw invalid(field, 'is not used for preventive work');
    const lookup = await trx
      .selectFrom('lookups')
      .select('id')
      .where('id', '=', id)
      .where('category', '=', WO_FAILURE_CATEGORY[field])
      .where('archived_at', 'is', null)
      .executeTakeFirst();
    if (!lookup) throw invalid(field, `must be an active ${WO_FAILURE_CATEGORY[field]} code`);
    codes[field] = id;
  }

  const required = await trx
    .selectFrom('wo_checklist_items')
    .select('id')
    .where('wo_id', '=', wo.id)
    .where('is_required', '=', true)
    .orderBy('sort_order')
    .orderBy('id')
    .execute();
  const answered = new Set(
    (
      await trx
        .selectFrom('wo_events')
        .select('checklist_item_id')
        .distinct()
        .where('wo_id', '=', wo.id)
        .where('event_type', '=', 'checklist_result')
        .execute()
    ).map((r) => r.checklist_item_id),
  );
  const counts = await trx
    .selectFrom('wo_events')
    .select((eb) => [
      eb.fn.countAll<number>().filterWhere('event_type', '=', 'labor').as('labor'),
      eb.fn.countAll<number>().filterWhere('event_type', '=', 'photo').as('photo'),
    ])
    .where('wo_id', '=', wo.id)
    .executeTakeFirstOrThrow();
  const check = checkCompletion(
    {
      kind: wo.kind,
      required_steps: required.map((s) => ({ id: s.id, has_result: answered.has(s.id) })),
      labor_count: Number(counts.labor),
      photo_count: Number(counts.photo),
      failure: {
        problem: codes.failure_problem_id,
        cause: codes.failure_cause_id,
        remedy: codes.failure_remedy_id,
      },
    },
    DEFAULT_COMPLETION_SETTINGS,
  );
  if (!check.ok) {
    throw new AppError('WO_COMPLETION_INCOMPLETE', 'The work order is not ready to complete.', {
      missing: check.missing,
      checklist_item_ids: check.checklist_item_ids,
    });
  }
  return codes;
}

/**
 * Applies a B-02 transition: checks it against the WO's current state with the shared state
 * machine, then updates the WO (status, hold reason, self-assignment, version), appends one
 * `wo_events` row and one audit event in the same transaction. A retry with the same op_id
 * returns the WO as it is now and records nothing.
 *
 * The completion rules of B-04 are added to `complete` in M5. The WO settings are not stored
 * yet (admin settings come later); the defaults of B-02 and B-39 apply.
 */
export async function transitionWorkOrder(
  ctx: WorkOrdersContext,
  id: string,
  input: TransitionWorkOrder,
): Promise<WorkOrder> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await trx
      .selectFrom('work_orders')
      .selectAll()
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!current || !can(ctx.user, 'work_orders.view', { site_id: current.site_id })) {
      throw notFound(id);
    }
    const done = await trx
      .selectFrom('wo_events')
      .select('wo_id')
      .where('op_id', '=', input.op_id)
      .executeTakeFirst();
    if (done) {
      if (done.wo_id !== id) throw invalid('op_id', 'was already used for another work order');
      return toWorkOrder(current);
    }

    // Who completed the WO last (for wo.verify_not_self).
    const completion = await trx
      .selectFrom('wo_events')
      .select('user_id')
      .where('wo_id', '=', id)
      .where('event_type', '=', 'status_change')
      .where('to_status', '=', 'completed')
      .orderBy('occurred_at', 'desc')
      .orderBy('id', 'desc')
      .executeTakeFirst();
    const result = checkTransition({
      user: ctx.user,
      transition: input.transition,
      wo: {
        site_id: current.site_id,
        status: current.status,
        assignee_id: current.assignee_id,
        completed_by: completion?.user_id ?? null,
      },
      hold_reason: input.hold_reason,
      reason: input.reason,
      settings: workOrderSettingsFor(ctx.user),
    });
    if (!result.ok) throw transitionError(result.problem, input, current.status);
    const failure =
      input.transition === 'complete' ? await checkCompletable(trx, current, input) : null;

    const row = await trx
      .updateTable('work_orders')
      .set({
        status: result.to,
        hold_reason: result.hold_reason,
        ...(result.assign_to !== null ? { assignee_id: result.assign_to } : {}),
        ...(failure ?? {}),
        version: current.version + 1,
        updated_at: ctx.now,
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('wo_events')
      .values({
        id: newId(),
        op_id: input.op_id,
        wo_id: id,
        user_id: ctx.user.id,
        event_type: 'status_change',
        from_status: result.from,
        to_status: result.to,
        hold_reason: result.hold_reason,
        body: result.reason,
        occurred_at: ctx.occurredAt ?? ctx.now,
        created_at: ctx.now,
      })
      .execute();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'work_order.transition',
        entity_type: 'work_order',
        entity_id: id,
        site_id: row.site_id,
        details: {
          transition: input.transition,
          from: result.from,
          to: result.to,
          hold_reason: result.hold_reason,
          reason: result.reason,
          ...(result.assign_to !== null ? { assign_to: result.assign_to } : {}),
          ...(failure ?? {}),
        },
      },
    );
    return toWorkOrder(row);
  });
}
