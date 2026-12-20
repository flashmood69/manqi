import { describe, expect, test } from 'vitest';
import { WO_STATUSES, type WoStatus } from '../schemas/work-orders.ts';
import type { PermissionUser } from './permissions.ts';
import {
  allowsFollowUp,
  availableTransitions,
  checkTransition,
  DEFAULT_WORK_ORDER_SETTINGS,
  type TransitionInput,
  WO_TRANSITION_NAMES,
  WO_TRANSITIONS,
  type WorkOrderSettings,
  type WoTransitionName,
  workOrderSettingsFor,
} from './workorder.ts';

const SITE = 'site-1';
const OTHER_SITE = 'site-2';

const admin: PermissionUser = { id: 'admin', role: 'admin', site_ids: [] };
const manager: PermissionUser = { id: 'manager', role: 'manager', site_ids: [SITE] };
const foreignManager: PermissionUser = { id: 'manager-2', role: 'manager', site_ids: [OTHER_SITE] };
const tech: PermissionUser = { id: 'tech', role: 'technician', site_ids: [SITE] };
const otherTech: PermissionUser = { id: 'tech-2', role: 'technician', site_ids: [SITE] };
const foreignTech: PermissionUser = { id: 'tech-3', role: 'technician', site_ids: [OTHER_SITE] };
const requester: PermissionUser = { id: 'requester', role: 'requester', site_ids: [SITE] };

/** A WO of SITE assigned to `tech`, completed by `tech` (only read by `verify`). */
function input(
  user: PermissionUser,
  transition: WoTransitionName,
  status: WoStatus,
  overrides: Partial<TransitionInput> = {},
): TransitionInput {
  return {
    user,
    transition,
    wo: { site_id: SITE, status, assignee_id: tech.id, completed_by: tech.id },
    hold_reason: 'parts',
    reason: 'Because',
    settings: DEFAULT_WORK_ORDER_SETTINGS,
    ...overrides,
  };
}

describe('WO_TRANSITIONS: the B-02 table', () => {
  test('lists exactly the transitions of B-02', () => {
    const table = WO_TRANSITION_NAMES.map((name) => {
      const t = WO_TRANSITIONS[name];
      return [name, t.from.join('|'), t.to, t.permission, t.reason];
    });
    expect(table).toEqual([
      ['start', 'open', 'in_progress', 'work_orders.execute', 'none'],
      ['hold', 'in_progress', 'on_hold', 'work_orders.execute', 'hold'],
      ['resume', 'on_hold', 'in_progress', 'work_orders.execute', 'none'],
      ['complete', 'in_progress', 'completed', 'work_orders.execute', 'none'],
      ['verify', 'completed', 'verified', 'work_orders.verify', 'none'],
      ['reopen', 'completed', 'in_progress', 'work_orders.verify', 'text'],
      ['cancel', 'open|in_progress|on_hold', 'cancelled', 'work_orders.plan', 'text'],
    ]);
  });

  test('verified and cancelled are terminal', () => {
    for (const name of WO_TRANSITION_NAMES) {
      expect(WO_TRANSITIONS[name].from).not.toContain('verified');
      expect(WO_TRANSITIONS[name].from).not.toContain('cancelled');
    }
  });
});

describe('checkTransition: every transition × status × role', () => {
  // Who may do each transition by B-02 (an assigned WO, default settings).
  const WHO: Record<WoTransitionName, readonly PermissionUser[]> = {
    start: [admin, manager, tech],
    hold: [admin, manager, tech],
    resume: [admin, manager, tech],
    complete: [admin, manager, tech],
    // verify: tech completed the WO, so manager/admin verifying is fine.
    verify: [admin, manager],
    reopen: [admin, manager],
    cancel: [admin, manager],
  };
  const everyone = [admin, manager, foreignManager, tech, otherTech, foreignTech, requester];

  for (const name of WO_TRANSITION_NAMES) {
    for (const status of WO_STATUSES) {
      for (const user of everyone) {
        const from: readonly WoStatus[] = WO_TRANSITIONS[name].from;
        const allowedFrom = from.includes(status);
        const allowedUser = WHO[name].includes(user);
        const expected = !allowedUser ? 'FORBIDDEN' : allowedFrom ? 'ok' : 'INVALID_TRANSITION';
        test(`${name} from ${status} by ${user.id} → ${expected}`, () => {
          const result = checkTransition(input(user, name, status));
          expect(result.ok ? 'ok' : result.problem).toBe(expected);
        });
      }
    }
  }
});

describe('checkTransition: results', () => {
  test('an allowed transition gives from, to and the reason to record', () => {
    expect(
      checkTransition(input(manager, 'cancel', 'on_hold', { reason: '  Duplicate  ' })),
    ).toEqual({
      ok: true,
      from: 'on_hold',
      to: 'cancelled',
      hold_reason: null,
      reason: 'Duplicate',
      assign_to: null,
    });
  });

  test('a hold records its reason code and an optional text', () => {
    expect(
      checkTransition(input(tech, 'hold', 'in_progress', { hold_reason: 'access', reason: '' })),
    ).toMatchObject({ ok: true, to: 'on_hold', hold_reason: 'access', reason: null });
    expect(
      checkTransition(input(tech, 'hold', 'in_progress', { hold_reason: 'other', reason: 'Rain' })),
    ).toMatchObject({ ok: true, hold_reason: 'other', reason: 'Rain' });
  });

  test('a hold reason given to another transition is not recorded', () => {
    expect(
      checkTransition(input(tech, 'start', 'open', { hold_reason: 'parts', reason: undefined })),
    ).toMatchObject({ ok: true, hold_reason: null, reason: null });
  });
});

describe('checkTransition: required reasons', () => {
  test('hold needs a reason code', () => {
    const result = checkTransition(input(tech, 'hold', 'in_progress', { hold_reason: undefined }));
    expect(result).toEqual({ ok: false, problem: 'HOLD_REASON_REQUIRED' });
  });

  test('reopen and cancel need a reason text; blank text does not count', () => {
    for (const [name, status] of [
      ['reopen', 'completed'],
      ['cancel', 'open'],
    ] as const) {
      for (const reason of [undefined, '', '   ']) {
        expect(checkTransition(input(manager, name, status, { reason }))).toEqual({
          ok: false,
          problem: 'REASON_REQUIRED',
        });
      }
    }
  });

  test('an invalid transition is reported before a missing reason', () => {
    expect(checkTransition(input(manager, 'cancel', 'verified', { reason: '' }))).toEqual({
      ok: false,
      problem: 'INVALID_TRANSITION',
    });
  });
});

describe('checkTransition: start and assignment', () => {
  const unassigned = (user: PermissionUser, settings: Partial<WorkOrderSettings> = {}) =>
    input(user, 'start', 'open', {
      wo: { site_id: SITE, status: 'open', assignee_id: null, completed_by: null },
      settings: { ...DEFAULT_WORK_ORDER_SETTINGS, ...settings },
    });

  test('a technician starting an unassigned WO is assigned to it (wo.self_assign on)', () => {
    expect(checkTransition(unassigned(tech))).toMatchObject({ ok: true, assign_to: tech.id });
  });

  test('self-assignment works with technician_execute_any on as well', () => {
    expect(checkTransition(unassigned(tech, { technician_execute_any: true }))).toMatchObject({
      ok: true,
      assign_to: tech.id,
    });
  });

  test('a technician of another site cannot self-assign', () => {
    expect(checkTransition(unassigned(foreignTech))).toEqual({ ok: false, problem: 'FORBIDDEN' });
  });

  test('with wo.self_assign off, a technician cannot start an unassigned WO', () => {
    expect(checkTransition(unassigned(tech, { self_assign: false }))).toEqual({
      ok: false,
      problem: 'FORBIDDEN',
    });
    // Allowed to execute any WO, but the WO still needs an assignee.
    expect(
      checkTransition(unassigned(tech, { self_assign: false, technician_execute_any: true })),
    ).toEqual({ ok: false, problem: 'NO_ASSIGNEE' });
  });

  test('managers and admins cannot start an unassigned WO (they are not self-assigned)', () => {
    for (const user of [manager, admin]) {
      expect(checkTransition(unassigned(user))).toEqual({ ok: false, problem: 'NO_ASSIGNEE' });
    }
  });

  test('a manager starting an assigned WO does not change the assignee', () => {
    expect(checkTransition(input(manager, 'start', 'open'))).toMatchObject({
      ok: true,
      assign_to: null,
    });
  });

  test('technician_execute_any lets any technician of the site execute an assigned WO', () => {
    const settings = { ...DEFAULT_WORK_ORDER_SETTINGS, technician_execute_any: true };
    for (const [name, status] of [
      ['start', 'open'],
      ['hold', 'in_progress'],
      ['resume', 'on_hold'],
      ['complete', 'in_progress'],
    ] as const) {
      expect(checkTransition(input(otherTech, name, status, { settings }))).toMatchObject({
        ok: true,
        assign_to: null,
      });
      expect(checkTransition(input(foreignTech, name, status, { settings }))).toEqual({
        ok: false,
        problem: 'FORBIDDEN',
      });
    }
  });
});

describe('checkTransition: verification', () => {
  test('wo.verify_not_self: the completer cannot verify their own work', () => {
    const own = { site_id: SITE, status: 'completed' as const, assignee_id: tech.id };
    expect(
      checkTransition(
        input(manager, 'verify', 'completed', { wo: { ...own, completed_by: manager.id } }),
      ),
    ).toEqual({ ok: false, problem: 'VERIFIER_IS_COMPLETER' });
    expect(
      checkTransition(
        input(admin, 'verify', 'completed', { wo: { ...own, completed_by: admin.id } }),
      ),
    ).toEqual({ ok: false, problem: 'VERIFIER_IS_COMPLETER' });
  });

  test('with wo.verify_not_self off, the completer may verify', () => {
    const settings = { ...DEFAULT_WORK_ORDER_SETTINGS, verify_not_self: false };
    const wo = {
      site_id: SITE,
      status: 'completed' as const,
      assignee_id: null,
      completed_by: manager.id,
    };
    expect(checkTransition(input(manager, 'verify', 'completed', { wo, settings }))).toMatchObject({
      ok: true,
      to: 'verified',
    });
  });

  test('an unknown completer does not block verification', () => {
    const wo = {
      site_id: SITE,
      status: 'completed' as const,
      assignee_id: null,
      completed_by: null,
    };
    expect(checkTransition(input(manager, 'verify', 'completed', { wo }))).toMatchObject({
      ok: true,
    });
  });

  test('with wo.require_verification off there is no verify step; reopen stays', () => {
    const settings = { ...DEFAULT_WORK_ORDER_SETTINGS, require_verification: false };
    expect(checkTransition(input(manager, 'verify', 'completed', { settings }))).toEqual({
      ok: false,
      problem: 'VERIFICATION_DISABLED',
    });
    expect(checkTransition(input(manager, 'reopen', 'completed', { settings }))).toMatchObject({
      ok: true,
      to: 'in_progress',
    });
  });
});

describe('availableTransitions', () => {
  const wo = (status: WoStatus, assignee_id: string | null = tech.id) => ({
    site_id: SITE,
    status,
    assignee_id,
    completed_by: tech.id,
  });
  const defaults = DEFAULT_WORK_ORDER_SETTINGS;

  test('lists what the user may do now, ignoring reasons not yet entered', () => {
    expect(availableTransitions(tech, wo('open'), defaults)).toEqual(['start']);
    expect(availableTransitions(tech, wo('in_progress'), defaults)).toEqual(['hold', 'complete']);
    expect(availableTransitions(manager, wo('in_progress'), defaults)).toEqual([
      'hold',
      'complete',
      'cancel',
    ]);
    expect(availableTransitions(manager, wo('completed'), defaults)).toEqual(['verify', 'reopen']);
    expect(availableTransitions(admin, wo('on_hold'), defaults)).toEqual(['resume', 'cancel']);
  });

  test('terminal states and users without access get nothing', () => {
    expect(availableTransitions(admin, wo('verified'), defaults)).toEqual([]);
    expect(availableTransitions(admin, wo('cancelled'), defaults)).toEqual([]);
    expect(availableTransitions(requester, wo('open'), defaults)).toEqual([]);
    expect(availableTransitions(foreignManager, wo('open'), defaults)).toEqual([]);
    expect(availableTransitions(otherTech, wo('in_progress'), defaults)).toEqual([]);
  });

  test('conditions apply: no assignee, verifier is completer, verification off', () => {
    expect(availableTransitions(manager, wo('open', null), defaults)).toEqual(['cancel']);
    expect(availableTransitions(tech, wo('open', null), defaults)).toEqual(['start']);
    const completedByManager = { ...wo('completed'), completed_by: manager.id };
    expect(availableTransitions(manager, completedByManager, defaults)).toEqual(['reopen']);
    expect(
      availableTransitions(manager, wo('completed'), { ...defaults, require_verification: false }),
    ).toEqual(['reopen']);
  });
});

describe('allowsFollowUp (B-53)', () => {
  test('verified and cancelled work takes follow-ups; open work does not', () => {
    for (const status of ['verified', 'cancelled'] as const) {
      expect(allowsFollowUp(status, DEFAULT_WORK_ORDER_SETTINGS)).toBe(true);
    }
    for (const status of ['open', 'in_progress', 'on_hold', 'completed'] as const) {
      expect(allowsFollowUp(status, DEFAULT_WORK_ORDER_SETTINGS), status).toBe(false);
    }
  });

  test('completed work takes follow-ups only when verification is off', () => {
    const off = { ...DEFAULT_WORK_ORDER_SETTINGS, require_verification: false };
    expect(allowsFollowUp('completed', off)).toBe(true);
    expect(allowsFollowUp('in_progress', off)).toBe(false);
  });
});

describe('workOrderSettingsFor (B-110)', () => {
  test('the matrix settings of the session over the fixed defaults', () => {
    expect(workOrderSettingsFor(tech)).toEqual(DEFAULT_WORK_ORDER_SETTINGS);
    const settings = { technician_create_corrective: false, technician_execute_any: true };
    expect(workOrderSettingsFor({ ...tech, permission_settings: settings })).toEqual({
      ...DEFAULT_WORK_ORDER_SETTINGS,
      ...settings,
    });
  });

  test('with technician_execute_any a colleague may start work assigned to someone else', () => {
    const colleague = {
      ...otherTech,
      permission_settings: { technician_create_corrective: true, technician_execute_any: true },
    };
    const start = (user: PermissionUser) =>
      checkTransition(input(user, 'start', 'open', { settings: workOrderSettingsFor(user) }));
    expect(start(otherTech).ok).toBe(false);
    expect(start(colleague).ok).toBe(true);
  });
});
