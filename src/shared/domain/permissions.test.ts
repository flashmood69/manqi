import { describe, expect, test } from 'vitest';
import {
  ACTIONS,
  type Action,
  can,
  DEFAULT_PERMISSION_SETTINGS,
  type PermissionUser,
  ROLES,
  type UserRole,
} from './permissions.ts';

const SITE_A = '019a8c7e-0000-7000-8000-00000000000a';
const SITE_B = '019a8c7e-0000-7000-8000-00000000000b';
const ME = '019a8c7e-0000-7000-8000-0000000000e1';
const OTHER = '019a8c7e-0000-7000-8000-0000000000e2';

function user(role: UserRole, site_ids: string[] = [SITE_A]): PermissionUser {
  return { id: ME, role, site_ids };
}

// The PRD §13 matrix (DECISIONS B-19, A-24, and the 2026-11-14 answer that technicians see all
// work requests of their sites), typed out independently of the implementation's data.
// Columns: manager, technician, requester. Admin is allowed everything.
// 'y' = allowed, '-' = never, other values = conditional (tested separately below).
type Cell = 'y' | '-' | 'own' | 'assigned' | 'corrective';
const EXPECTED: Record<Action, { global: boolean; cells: [Cell, Cell, Cell] }> = {
  'users.manage': { global: true, cells: ['-', '-', '-'] },
  'sites.manage': { global: true, cells: ['-', '-', '-'] },
  'settings.manage': { global: true, cells: ['-', '-', '-'] },
  'api_keys.manage': { global: true, cells: ['-', '-', '-'] },
  'integrations.manage': { global: true, cells: ['-', '-', '-'] },
  'backups.manage': { global: true, cells: ['-', '-', '-'] },
  'sites.view': { global: false, cells: ['y', 'y', 'y'] },
  'lookups.view': { global: true, cells: ['y', 'y', 'y'] },
  'events.subscribe': { global: true, cells: ['y', 'y', 'y'] },
  'notifications.view_own': { global: true, cells: ['y', 'y', 'y'] },
  'asset_types.view': { global: true, cells: ['y', 'y', 'y'] },
  'asset_types.manage': { global: true, cells: ['y', '-', '-'] },
  'lookups.manage': { global: true, cells: ['y', '-', '-'] },
  'assets.manage': { global: false, cells: ['y', '-', '-'] },
  'assets.view': { global: false, cells: ['y', 'y', '-'] },
  'assets.view_basic': { global: false, cells: ['y', 'y', 'y'] },
  'requests.submit': { global: false, cells: ['y', 'y', 'y'] },
  'requests.view': { global: false, cells: ['y', 'y', 'own'] },
  'requests.review': { global: false, cells: ['y', '-', '-'] },
  'requests.routing': { global: false, cells: ['y', '-', '-'] },
  'work_orders.view': { global: false, cells: ['y', 'y', '-'] },
  'work_orders.create': { global: false, cells: ['y', 'corrective', '-'] },
  'work_orders.plan': { global: false, cells: ['y', '-', '-'] },
  'work_orders.execute': { global: false, cells: ['y', 'assigned', '-'] },
  'work_orders.verify': { global: false, cells: ['y', '-', '-'] },
  'pm_templates.manage': { global: true, cells: ['y', '-', '-'] },
  'pm_templates.view': { global: true, cells: ['y', 'y', '-'] },
  'pm.manage': { global: false, cells: ['y', '-', '-'] },
  'pm.view': { global: false, cells: ['y', 'y', '-'] },
  'parts_catalog.manage': { global: true, cells: ['y', '-', '-'] },
  'parts_catalog.view': { global: true, cells: ['y', 'y', '-'] },
  'parts.manage': { global: false, cells: ['y', '-', '-'] },
  'parts.view': { global: false, cells: ['y', 'y', '-'] },
  'sensors.manage': { global: false, cells: ['y', '-', '-'] },
  'sensors.view': { global: false, cells: ['y', 'y', '-'] },
  'alerts.acknowledge': { global: false, cells: ['y', 'y', '-'] },
  'meters.record': { global: false, cells: ['y', 'y', '-'] },
  'dashboard.view': { global: false, cells: ['y', 'y', '-'] },
  'reports.view': { global: false, cells: ['y', '-', '-'] },
  'workload.view': { global: false, cells: ['y', 'own', '-'] },
  'files.upload': { global: true, cells: ['y', 'y', 'y'] },
  'files.view': { global: true, cells: ['y', 'y', 'y'] },
  'audit.view': { global: false, cells: ['y', '-', '-'] },
  'sync.use': { global: true, cells: ['y', 'y', '-'] },
};

const NON_ADMIN = ['manager', 'technician', 'requester'] as const;

/** A resource that satisfies every conditional rule for ME in SITE_A. */
const FULL_MATCH = {
  site_id: SITE_A,
  owner_id: ME,
  assignee_id: ME,
  wo_kind: 'corrective',
} as const;

test('the action list matches the expected matrix exactly', () => {
  expect([...ACTIONS].sort()).toEqual(Object.keys(EXPECTED).sort());
});

test('roles are the four of IAM-01', () => {
  expect(ROLES).toEqual(['admin', 'manager', 'technician', 'requester']);
});

describe('role-level answers (no resource)', () => {
  for (const action of ACTIONS) {
    test(action, () => {
      expect(can(user('admin', []), action)).toBe(true);
      EXPECTED[action].cells.forEach((cell, i) => {
        const role = NON_ADMIN[i] as (typeof NON_ADMIN)[number];
        // Conditional rules are "allowed for some records" without a resource.
        expect(can(user(role), action), `${role} ${action}`).toBe(cell !== '-');
      });
    });
  }
});

describe('with a resource in the user’s own site', () => {
  for (const action of ACTIONS) {
    test(action, () => {
      expect(can(user('admin', []), action, FULL_MATCH)).toBe(true);
      EXPECTED[action].cells.forEach((cell, i) => {
        const role = NON_ADMIN[i] as (typeof NON_ADMIN)[number];
        expect(can(user(role), action, FULL_MATCH), `${role} ${action}`).toBe(cell !== '-');
      });
    });
  }
});

describe('site scoping', () => {
  const siteActions = ACTIONS.filter((a) => !EXPECTED[a].global);
  const globalActions = ACTIONS.filter((a) => EXPECTED[a].global);

  test('non-admins are denied every site action on another site, a null or a missing site', () => {
    for (const action of siteActions) {
      for (const role of NON_ADMIN) {
        for (const site_id of [SITE_B, null, undefined]) {
          const resource = { ...FULL_MATCH, site_id };
          expect(can(user(role), action, resource), `${role} ${action} ${site_id}`).toBe(false);
        }
      }
    }
  });

  test('a user with several sites is allowed in each of them', () => {
    const manager = user('manager', [SITE_A, SITE_B]);
    expect(can(manager, 'assets.manage', { site_id: SITE_A })).toBe(true);
    expect(can(manager, 'assets.manage', { site_id: SITE_B })).toBe(true);
  });

  test('a user with no sites is denied every site record', () => {
    expect(can(user('manager', []), 'assets.view', { site_id: SITE_A })).toBe(false);
  });

  test('admins are global: any site, a null site, no sites assigned', () => {
    for (const action of siteActions) {
      for (const site_id of [SITE_B, null, undefined]) {
        expect(can(user('admin', []), action, { site_id })).toBe(true);
      }
    }
  });

  test('global actions ignore the site', () => {
    for (const action of globalActions) {
      expect(can(user('manager', []), action, { site_id: SITE_B })).toBe(
        EXPECTED[action].cells[0] === 'y',
      );
    }
  });

  test('a manager cannot read audit events that belong to no site', () => {
    expect(can(user('manager'), 'audit.view', { site_id: null })).toBe(false);
    expect(can(user('admin', []), 'audit.view', { site_id: null })).toBe(true);
  });
});

describe('conditional rules', () => {
  test('requesters see only their own requests', () => {
    const requester = user('requester');
    expect(can(requester, 'requests.view', { site_id: SITE_A, owner_id: ME })).toBe(true);
    expect(can(requester, 'requests.view', { site_id: SITE_A, owner_id: OTHER })).toBe(false);
    expect(can(requester, 'requests.view', { site_id: SITE_A, owner_id: null })).toBe(false);
    expect(can(requester, 'requests.view', { site_id: SITE_A })).toBe(false);
  });

  test('technicians see all requests of their sites', () => {
    expect(can(user('technician'), 'requests.view', { site_id: SITE_A, owner_id: OTHER })).toBe(
      true,
    );
  });

  test('technicians see only their own workload', () => {
    const tech = user('technician');
    expect(can(tech, 'workload.view', { site_id: SITE_A, owner_id: ME })).toBe(true);
    expect(can(tech, 'workload.view', { site_id: SITE_A, owner_id: OTHER })).toBe(false);
    expect(can(user('manager'), 'workload.view', { site_id: SITE_A, owner_id: OTHER })).toBe(true);
  });

  test('technicians execute assigned work orders; any in the site with the setting', () => {
    const tech = user('technician');
    const anyOn = { ...DEFAULT_PERMISSION_SETTINGS, technician_execute_any: true };
    const cases = [
      { assignee_id: ME, settings: DEFAULT_PERMISSION_SETTINGS, allowed: true },
      { assignee_id: OTHER, settings: DEFAULT_PERMISSION_SETTINGS, allowed: false },
      { assignee_id: null, settings: DEFAULT_PERMISSION_SETTINGS, allowed: false },
      { assignee_id: OTHER, settings: anyOn, allowed: true },
      { assignee_id: null, settings: anyOn, allowed: true },
    ];
    for (const c of cases) {
      const resource = { site_id: SITE_A, assignee_id: c.assignee_id };
      expect(can(tech, 'work_orders.execute', resource, c.settings), JSON.stringify(c)).toBe(
        c.allowed,
      );
    }
    // The setting does not lift site scoping.
    expect(can(tech, 'work_orders.execute', { site_id: SITE_B, assignee_id: ME }, anyOn)).toBe(
      false,
    );
    expect(can(user('manager'), 'work_orders.execute', { site_id: SITE_A })).toBe(true);
  });

  test('technicians create corrective work orders only, and only with the setting', () => {
    const tech = user('technician');
    const off = { ...DEFAULT_PERMISSION_SETTINGS, technician_create_corrective: false };
    expect(can(tech, 'work_orders.create', { site_id: SITE_A, wo_kind: 'corrective' })).toBe(true);
    expect(can(tech, 'work_orders.create', { site_id: SITE_A, wo_kind: 'preventive' })).toBe(false);
    expect(can(tech, 'work_orders.create', { site_id: SITE_A })).toBe(false);
    expect(can(tech, 'work_orders.create', { site_id: SITE_A, wo_kind: 'corrective' }, off)).toBe(
      false,
    );
    expect(can(tech, 'work_orders.create', undefined, off)).toBe(false);
    expect(
      can(user('manager'), 'work_orders.create', { site_id: SITE_A, wo_kind: 'preventive' }),
    ).toBe(true);
  });

  test('without explicit settings, the ones that came with the session apply (B-110)', () => {
    const withAny = {
      ...user('technician'),
      permission_settings: { technician_create_corrective: false, technician_execute_any: true },
    };
    const others = { site_id: SITE_A, assignee_id: OTHER };
    expect(can(withAny, 'work_orders.execute', others)).toBe(true);
    expect(can(withAny, 'work_orders.create', { site_id: SITE_A, wo_kind: 'corrective' })).toBe(
      false,
    );
    // Explicit settings still win, and a user without settings gets the defaults.
    expect(can(withAny, 'work_orders.execute', others, DEFAULT_PERMISSION_SETTINGS)).toBe(false);
    expect(can(user('technician'), 'work_orders.execute', others)).toBe(false);
  });

  test('defaults follow the PRD: technicians create corrective WOs, execute assigned only', () => {
    expect(DEFAULT_PERMISSION_SETTINGS).toEqual({
      technician_create_corrective: true,
      technician_execute_any: false,
    });
  });
});
