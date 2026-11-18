// Optimistic local apply (ARCHITECTURE §10, DECISIONS B-83): what the work package looks like
// with the ops still waiting in the outbox. The stored snapshot stays the server's; every read
// replays the pending ops over it, in queue order, so a pull can replace the snapshot at any time
// without losing an unsynced change, and a pushed op simply stops being replayed.
//
// `applyOp()` is also the check before an op is queued: it runs the same shared rules as the
// server (state machine, completion, negative stock, permissions) on the local state and refuses
// with the server's error code. Pure: no I/O; the op carries its own time.

import { checkCompletion } from '../../shared/domain/completion.ts';
import { addQuantity, checkMovement, isLowStock } from '../../shared/domain/inventory.ts';
import { can } from '../../shared/domain/permissions.ts';
import { checkTransition, type TransitionProblem } from '../../shared/domain/workorder.ts';
import type { ErrorCode } from '../../shared/errors.ts';
import type { SessionUser } from '../../shared/schemas/auth.ts';
import type { PartStock, StockMovement } from '../../shared/schemas/inventory.ts';
import { woPartMovementSchema } from '../../shared/schemas/inventory.ts';
import type { SyncOp } from '../../shared/schemas/sync.ts';
import {
  addNoteSchema,
  attachPhotoSchema,
  logLaborSchema,
  setChecklistResultSchema,
  transitionWorkOrderSchema,
  type WoEvent,
  type WorkOrderListItem,
} from '../../shared/schemas/work-orders.ts';
import type { WorkPackage } from './snapshot.ts';

/** The package as the screens show it: with the ids of the entries not synced yet. */
export type LocalPackage = WorkPackage & {
  /** Timeline entries and part movements made on this device and not pushed yet (op ids). */
  pending_ids: string[];
};

export type ApplyResult =
  | { ok: true; pkg: LocalPackage }
  | { ok: false; code: ErrorCode; details: Record<string, unknown> };

/** The server's error code of each state-machine refusal (B-41). */
const TRANSITION_ERROR: Record<TransitionProblem, ErrorCode> = {
  FORBIDDEN: 'FORBIDDEN',
  INVALID_TRANSITION: 'WO_INVALID_TRANSITION',
  HOLD_REASON_REQUIRED: 'VALIDATION_FAILED',
  REASON_REQUIRED: 'VALIDATION_FAILED',
  NO_ASSIGNEE: 'WO_NO_ASSIGNEE',
  VERIFIER_IS_COMPLETER: 'WO_VERIFIER_IS_COMPLETER',
  VERIFICATION_DISABLED: 'WO_VERIFICATION_DISABLED',
};

/** The payload field a missing reason belongs to (B-41: `400` on `hold_reason` / `reason`). */
const REASON_PATH: Partial<Record<TransitionProblem, string>> = {
  HOLD_REASON_REQUIRED: 'payload.hold_reason',
  REASON_REQUIRED: 'payload.reason',
};

function refuse(code: ErrorCode, details: Record<string, unknown> = {}): ApplyResult {
  return { ok: false, code, details };
}

/** The package with the pending ops of `entries` applied in order; refused ones are skipped. */
export function overlay(
  pkg: WorkPackage,
  entries: readonly { op: SyncOp; rejected?: unknown }[],
  user: SessionUser,
): LocalPackage {
  let local: LocalPackage = { ...pkg, pending_ids: [] };
  for (const entry of entries) {
    if (entry.rejected !== undefined) continue;
    const result = applyOp(local, entry.op, user);
    // An op the local state refuses (e.g. after a pull showed the work cancelled) is not shown;
    // the server decides when it is pushed.
    if (result.ok) local = result.pkg;
  }
  return local;
}

/** `op` applied to `pkg`, or the server's error code for refusing it. */
export function applyOp(pkg: LocalPackage, op: SyncOp, user: SessionUser): ApplyResult {
  // Work requests are not offline yet (B-84).
  if (op.wo_id === null) return refuse('BAD_REQUEST', { type: op.type });
  const wo = pkg.work_orders.find((w) => w.id === op.wo_id);
  if (!wo) return refuse('NOT_FOUND', { id: op.wo_id });
  const at = new Date(op.created_at).toISOString();
  const payload: Record<string, unknown> = { ...op.payload, op_id: op.op_id };
  const base = { pkg, op, user, wo, at };

  switch (op.type) {
    case 'start':
    case 'hold':
    case 'resume':
    case 'complete': {
      const parsed = transitionWorkOrderSchema.safeParse({ ...payload, transition: op.type });
      if (!parsed.success) return invalid(parsed.error.issues);
      return transition(base, parsed.data);
    }
    case 'add_note': {
      const parsed = addNoteSchema.safeParse(payload);
      if (!parsed.success) return invalid(parsed.error.issues);
      return addEvent(base, { event_type: 'note', body: parsed.data.body });
    }
    case 'log_labor': {
      const parsed = logLaborSchema.safeParse(payload);
      if (!parsed.success) return invalid(parsed.error.issues);
      return addEvent(base, {
        event_type: 'labor',
        minutes: parsed.data.minutes,
        labor_category_id: parsed.data.labor_category_id ?? null,
      });
    }
    case 'set_checklist_result': {
      const { item_id, ...rest } = payload;
      const parsed = setChecklistResultSchema.safeParse(rest);
      if (!parsed.success) return invalid(parsed.error.issues);
      return checklistResult(base, String(item_id), parsed.data);
    }
    case 'consume_part': {
      const parsed = woPartMovementSchema.safeParse({ ...payload, movement_type: 'consume' });
      if (!parsed.success) return invalid(parsed.error.issues);
      return consume(base, parsed.data.part_id, parsed.data.quantity);
    }
    case 'attach_photo': {
      const parsed = attachPhotoSchema.safeParse(payload);
      if (!parsed.success) return invalid(parsed.error.issues);
      return addEvent(base, { event_type: 'photo', file_id: parsed.data.file_id });
    }
    case 'create_request':
      // Never with a work order (the op schema refuses that combination).
      return refuse('BAD_REQUEST', { type: op.type });
  }
}

type Base = {
  pkg: LocalPackage;
  op: SyncOp;
  user: SessionUser;
  wo: WorkOrderListItem;
  at: string;
};

function invalid(issues: readonly { path: PropertyKey[]; message: string }[]): ApplyResult {
  return refuse('VALIDATION_FAILED', {
    issues: issues.map((i) => ({ path: ['payload', ...i.path].join('.'), message: i.message })),
  });
}

/** Execution on the WO (notes, labor, results, parts, photos): permission and not closed. */
function executable(base: Base): ApplyResult | null {
  const { wo, user, pkg } = base;
  const resource = { site_id: wo.site_id, assignee_id: wo.assignee_id };
  if (!can(user, 'work_orders.execute', resource, pkg.settings.work_orders)) {
    return refuse('FORBIDDEN', { action: 'work_orders.execute' });
  }
  if (wo.status === 'verified' || wo.status === 'cancelled') {
    return refuse('WO_CLOSED', { status: wo.status });
  }
  return null;
}

function newEvent(base: Base, fields: Partial<WoEvent>): WoEvent {
  return {
    id: base.op.op_id,
    wo_id: base.wo.id,
    user_id: base.user.id,
    user_name: base.user.name,
    event_type: 'note',
    from_status: null,
    to_status: null,
    hold_reason: null,
    body: null,
    file_id: null,
    minutes: null,
    labor_category_id: null,
    checklist_item_id: null,
    result: null,
    value: null,
    occurred_at: base.at,
    ...fields,
  };
}

function withEvent(base: Base, event: WoEvent, patch: Partial<LocalPackage> = {}): ApplyResult {
  return {
    ok: true,
    pkg: {
      ...base.pkg,
      ...patch,
      events: [...base.pkg.events, event],
      pending_ids: [...base.pkg.pending_ids, base.op.op_id],
    },
  };
}

function addEvent(base: Base, fields: Partial<WoEvent>): ApplyResult {
  return executable(base) ?? withEvent(base, newEvent(base, fields));
}

function transition(
  base: Base,
  input: {
    transition: 'start' | 'hold' | 'resume' | 'complete' | 'verify' | 'reopen' | 'cancel';
    hold_reason?: 'parts' | 'access' | 'other' | undefined;
    reason?: string | undefined;
    failure_problem_id?: string | undefined;
    failure_cause_id?: string | undefined;
    failure_remedy_id?: string | undefined;
  },
): ApplyResult {
  const { pkg, wo, user } = base;
  const result = checkTransition({
    user,
    transition: input.transition,
    // `completed_by` is only read by verify, which is not an offline command.
    wo: { site_id: wo.site_id, status: wo.status, assignee_id: wo.assignee_id, completed_by: null },
    hold_reason: input.hold_reason,
    reason: input.reason,
    settings: pkg.settings.work_orders,
  });
  if (!result.ok) {
    const path = REASON_PATH[result.problem];
    if (path !== undefined) {
      return refuse('VALIDATION_FAILED', { issues: [{ path, message: 'is required' }] });
    }
    return refuse(TRANSITION_ERROR[result.problem], {
      status: wo.status,
      transition: input.transition,
    });
  }
  const failure = {
    failure_problem_id: input.failure_problem_id ?? wo.failure_problem_id,
    failure_cause_id: input.failure_cause_id ?? wo.failure_cause_id,
    failure_remedy_id: input.failure_remedy_id ?? wo.failure_remedy_id,
  };
  if (input.transition === 'complete') {
    const mine = (e: WoEvent) => e.wo_id === wo.id;
    const check = checkCompletion(
      {
        kind: wo.kind,
        required_steps: pkg.checklist_items
          .filter((i) => i.wo_id === wo.id && i.is_required)
          .map((i) => ({ id: i.id, has_result: i.result !== null })),
        labor_count: pkg.events.filter((e) => mine(e) && e.event_type === 'labor').length,
        photo_count: pkg.events.filter((e) => mine(e) && e.event_type === 'photo').length,
        failure: {
          problem: failure.failure_problem_id,
          cause: failure.failure_cause_id,
          remedy: failure.failure_remedy_id,
        },
      },
      pkg.settings.completion,
    );
    if (!check.ok) {
      return refuse('WO_COMPLETION_INCOMPLETE', {
        missing: check.missing,
        checklist_item_ids: check.checklist_item_ids,
      });
    }
  }
  const updated: WorkOrderListItem = {
    ...wo,
    status: result.to,
    hold_reason: result.hold_reason,
    ...(result.assign_to !== null
      ? { assignee_id: result.assign_to, assignee_name: user.name }
      : {}),
    ...(input.transition === 'complete' ? failure : {}),
  };
  const event = newEvent(base, {
    event_type: 'status_change',
    from_status: result.from,
    to_status: result.to,
    hold_reason: result.hold_reason,
    body: result.reason,
  });
  return withEvent(base, event, {
    work_orders: pkg.work_orders.map((w) => (w.id === wo.id ? updated : w)),
  });
}

function checklistResult(
  base: Base,
  itemId: string,
  input: { result: 'ok' | 'not_ok' | 'n_a' | 'value'; value?: number | undefined },
): ApplyResult {
  const refused = executable(base);
  if (refused) return refused;
  const { pkg, wo, user, at } = base;
  const item = pkg.checklist_items.find((i) => i.id === itemId && i.wo_id === wo.id);
  if (!item) {
    return refuse('VALIDATION_FAILED', {
      issues: [{ path: 'payload.item_id', message: 'must be a step of this work order' }],
    });
  }
  const value = input.value ?? null;
  const event = newEvent(base, {
    event_type: 'checklist_result',
    checklist_item_id: item.id,
    result: input.result,
    value,
  });
  return withEvent(base, event, {
    checklist_items: pkg.checklist_items.map((i) =>
      i.id === item.id
        ? { ...i, result: input.result, value, result_by_name: user.name, result_at: at }
        : i,
    ),
  });
}

function consume(base: Base, partId: string, quantity: number): ApplyResult {
  const refused = executable(base);
  if (refused) return refused;
  const { pkg, wo, user, op, at } = base;
  const part = pkg.parts.find((p) => p.id === partId);
  if (!part) {
    return refuse('VALIDATION_FAILED', {
      issues: [{ path: 'payload.part_id', message: 'must be a part' }],
    });
  }
  const stock = part.stock.find((s) => s.site_id === wo.site_id) ?? null;
  // Without stock in the site there is nothing to take (B-63).
  const check = checkMovement(stock?.on_hand ?? 0, -quantity, pkg.settings.inventory);
  if (stock === null || !check.ok) {
    if (check.ok || check.reason === 'negative_stock') {
      return refuse('INSUFFICIENT_STOCK', {
        part_id: part.id,
        site_id: wo.site_id,
        on_hand: stock?.on_hand ?? 0,
      });
    }
    return refuse('VALIDATION_FAILED', {
      issues: [
        { path: 'payload.quantity', message: 'would take stock beyond the largest quantity' },
      ],
    });
  }
  const movement: StockMovement = {
    id: op.op_id,
    part_id: part.id,
    part_code: part.code,
    part_name: part.name,
    unit_code: part.unit_code,
    site_id: wo.site_id,
    site_code: stock.site_code,
    movement_type: 'consume',
    quantity: -quantity,
    reason: null,
    wo_id: wo.id,
    wo_number: wo.number,
    user_id: user.id,
    user_name: user.name,
    occurred_at: at,
    created_at: at,
  };
  const onHand = addQuantity(stock.on_hand, -quantity);
  const lower = (s: PartStock): PartStock =>
    s.site_id === wo.site_id
      ? { ...s, on_hand: onHand, is_low: isLowStock(onHand, s.reorder_point) }
      : s;
  return {
    ok: true,
    pkg: {
      ...pkg,
      part_movements: [...pkg.part_movements, movement],
      parts: pkg.parts.map((p) => (p.id === part.id ? { ...p, stock: p.stock.map(lower) } : p)),
      asset_parts: pkg.asset_parts.map((p) =>
        p.part_id === part.id && p.stock !== null ? { ...p, stock: lower(p.stock) } : p,
      ),
      pending_ids: [...pkg.pending_ids, op.op_id],
    },
  };
}
