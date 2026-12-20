// The work-order state machine of DECISIONS B-02 (and B-39). Pure: no I/O, no clock. Shared by
// the server's transition endpoint, the offline outbox (start / hold / resume / complete) and
// the browser, which shows only the transitions the user may do now.
//
// Who may do a transition comes from the permission matrix (PRD §13): executing work is
// `work_orders.execute` (assignee, or any technician of the site with
// `wo.technician_execute_any`), verify and reopen are `work_orders.verify`, cancel is
// `work_orders.plan`. The completion rules of B-04 (`completion.ts`, B-52) are checked by the
// caller after `complete` passes here; this module does not know about checklists or labor.

import type { WoHoldReason, WoStatus } from '../schemas/work-orders.ts';
import {
  type Action,
  can,
  DEFAULT_PERMISSION_SETTINGS,
  type PermissionSettings,
  type PermissionUser,
} from './permissions.ts';

/** Admin settings that change the state machine; the matrix settings are included. */
export type WorkOrderSettings = PermissionSettings & {
  /** `wo.self_assign`: a technician starting an unassigned WO becomes its assignee (B-02). */
  self_assign: boolean;
  /** `wo.verify_not_self`: the verifier must not be the user who completed the WO (B-02). */
  verify_not_self: boolean;
  /** `wo.require_verification`: off removes the verify step; `completed` is final (B-39). */
  require_verification: boolean;
};

export const DEFAULT_WORK_ORDER_SETTINGS: WorkOrderSettings = {
  ...DEFAULT_PERMISSION_SETTINGS,
  self_assign: true,
  verify_not_self: true,
  require_verification: true,
};

/**
 * The work-order settings that apply to `user`: the matrix settings of their session (B-110);
 * the others are fixed in release 1.
 */
export function workOrderSettingsFor(user: PermissionUser): WorkOrderSettings {
  return { ...DEFAULT_WORK_ORDER_SETTINGS, ...user.permission_settings };
}

/**
 * What a transition needs besides its permission:
 * - `none`: nothing (an optional text is still recorded);
 * - `hold`: a hold reason code (parts / access / other), text optional;
 * - `text`: a non-blank reason text.
 */
type ReasonRule = 'none' | 'hold' | 'text';

type Transition = {
  from: readonly WoStatus[];
  to: WoStatus;
  permission: Action;
  reason: ReasonRule;
};

/** B-02. The names are also the offline command types (ARCHITECTURE §10). */
export const WO_TRANSITIONS = {
  start: { from: ['open'], to: 'in_progress', permission: 'work_orders.execute', reason: 'none' },
  hold: { from: ['in_progress'], to: 'on_hold', permission: 'work_orders.execute', reason: 'hold' },
  resume: {
    from: ['on_hold'],
    to: 'in_progress',
    permission: 'work_orders.execute',
    reason: 'none',
  },
  complete: {
    from: ['in_progress'],
    to: 'completed',
    permission: 'work_orders.execute',
    reason: 'none',
  },
  verify: { from: ['completed'], to: 'verified', permission: 'work_orders.verify', reason: 'none' },
  reopen: {
    from: ['completed'],
    to: 'in_progress',
    permission: 'work_orders.verify',
    reason: 'text',
  },
  cancel: {
    from: ['open', 'in_progress', 'on_hold'],
    to: 'cancelled',
    permission: 'work_orders.plan',
    reason: 'text',
  },
} as const satisfies Record<string, Transition>;

export type WoTransitionName = keyof typeof WO_TRANSITIONS;

export const WO_TRANSITION_NAMES = Object.keys(WO_TRANSITIONS) as WoTransitionName[];

/** The parts of a work order the state machine reads. */
export type TransitionWorkOrder = {
  site_id: string;
  status: WoStatus;
  assignee_id: string | null;
  /** User of the latest change to `completed`; only read by `verify`. */
  completed_by: string | null;
};

export type TransitionInput = {
  user: PermissionUser;
  transition: WoTransitionName;
  wo: TransitionWorkOrder;
  hold_reason?: WoHoldReason | undefined;
  reason?: string | undefined;
  settings: WorkOrderSettings;
};

export type TransitionProblem =
  /** The user may not do this transition on this WO. */
  | 'FORBIDDEN'
  /** The WO's status does not allow it. */
  | 'INVALID_TRANSITION'
  | 'HOLD_REASON_REQUIRED'
  | 'REASON_REQUIRED'
  /** Start needs an assignee, and self-assignment does not apply. */
  | 'NO_ASSIGNEE'
  /** `wo.verify_not_self` is on and the user completed the WO. */
  | 'VERIFIER_IS_COMPLETER'
  /** `wo.require_verification` is off. */
  | 'VERIFICATION_DISABLED';

export type TransitionResult =
  | {
      ok: true;
      from: WoStatus;
      to: WoStatus;
      /** Recorded on the event (and the WO) for `hold` only. */
      hold_reason: WoHoldReason | null;
      /** Trimmed reason text, or null when blank. */
      reason: string | null;
      /** The user to make the assignee (self-assignment on start), or null for no change. */
      assign_to: string | null;
    }
  | { ok: false; problem: TransitionProblem };

/**
 * Whether `user` may move `wo` by `transition` now, and what to record. Checks, in order:
 * permission, current status, required reasons, then the conditions of B-02.
 */
export function checkTransition(input: TransitionInput): TransitionResult {
  const { user, wo, settings } = input;
  const t: Transition = WO_TRANSITIONS[input.transition];

  const selfAssign =
    input.transition === 'start' &&
    wo.status === 'open' &&
    wo.assignee_id === null &&
    user.role === 'technician' &&
    settings.self_assign;
  const assigneeId = selfAssign ? user.id : wo.assignee_id;
  if (!can(user, t.permission, { site_id: wo.site_id, assignee_id: assigneeId }, settings)) {
    return { ok: false, problem: 'FORBIDDEN' };
  }
  if (!t.from.includes(wo.status)) return { ok: false, problem: 'INVALID_TRANSITION' };

  const reason = input.reason?.trim() || null;
  const holdReason = t.reason === 'hold' ? (input.hold_reason ?? null) : null;
  if (t.reason === 'hold' && holdReason === null) {
    return { ok: false, problem: 'HOLD_REASON_REQUIRED' };
  }
  if (t.reason === 'text' && reason === null) return { ok: false, problem: 'REASON_REQUIRED' };

  if (assigneeId === null && input.transition === 'start') {
    return { ok: false, problem: 'NO_ASSIGNEE' };
  }
  if (input.transition === 'verify') {
    if (!settings.require_verification) return { ok: false, problem: 'VERIFICATION_DISABLED' };
    if (settings.verify_not_self && wo.completed_by === user.id) {
      return { ok: false, problem: 'VERIFIER_IS_COMPLETER' };
    }
  }

  return {
    ok: true,
    from: wo.status,
    to: t.to,
    hold_reason: holdReason,
    reason,
    assign_to: selfAssign ? user.id : null,
  };
}

/**
 * The transitions `user` may do on `wo` now, in table order, assuming any required reason is
 * entered. For showing actions; the server always runs `checkTransition` again.
 */
export function availableTransitions(
  user: PermissionUser,
  wo: TransitionWorkOrder,
  settings: WorkOrderSettings,
): WoTransitionName[] {
  return WO_TRANSITION_NAMES.filter(
    (transition) =>
      checkTransition({ user, transition, wo, hold_reason: 'parts', reason: '-', settings }).ok,
  );
}

/**
 * Whether further work on a WO in `status` is a follow-up (B-02, B-53): it is closed — verified
 * or cancelled, or completed when verification is switched off. While verification is on, a
 * completed WO is reopened instead.
 */
export function allowsFollowUp(status: WoStatus, settings: WorkOrderSettings): boolean {
  if (status === 'verified' || status === 'cancelled') return true;
  return status === 'completed' && !settings.require_verification;
}
