// The permission matrix of PRD §13 (DECISIONS B-19) as data, and `can()` on top of it.
// Pure: no I/O, no clock. Used by the server's authorize() and by the browser to hide controls
// (which is not a security control).
//
// Admin is global and allowed everything. Every other role acts only within its assigned sites:
// for a site action with a resource, `resource.site_id` must be one of `user.site_ids`.
// Without a resource, `can()` answers whether the role may do the action on *some* records;
// list routes rely on that and filter their queries by the user's sites.

import type { WoKind } from '../schemas/work-orders.ts';

export const ROLES = ['admin', 'manager', 'technician', 'requester'] as const;
export type UserRole = (typeof ROLES)[number];

export type PermissionUser = {
  id: string;
  role: UserRole;
  /** Assigned sites (`user_sites`). Ignored for admins. */
  site_ids: readonly string[];
  /**
   * The installation's matrix settings, as the server loaded them with the session (B-110), so
   * every check, the browser and the offline package apply the same ones. Missing: the defaults.
   */
  permission_settings?: PermissionSettings;
};

export type PermissionResource = {
  /** Site of a site-owned record. Missing or null on a site action means denied for non-admins. */
  site_id?: string | null;
  /** Submitter of a work request, or the technician whose workload is shown. */
  owner_id?: string | null;
  /** Assignee of a work order. */
  assignee_id?: string | null;
  /** Kind of the work order being created. */
  wo_kind?: WoKind;
};

/** Admin settings that change the matrix (PRD §13 "(setting)"); defaults follow the PRD. */
export type PermissionSettings = {
  /** `wo.technician_create_corrective`: technicians may create corrective work orders. */
  technician_create_corrective: boolean;
  /** `wo.technician_execute_any`: technicians may execute any work order of their sites. */
  technician_execute_any: boolean;
};

export const DEFAULT_PERMISSION_SETTINGS: PermissionSettings = {
  technician_create_corrective: true,
  technician_execute_any: false,
};

/**
 * Rule of a non-admin role for one action:
 * - `never` / `allow`;
 * - `own`: the resource's `owner_id` is the user;
 * - `assigned`: the work order is assigned to the user, or `technician_execute_any` is on;
 * - `corrective`: `technician_create_corrective` is on and the work order is corrective.
 */
type Rule = 'never' | 'allow' | 'own' | 'assigned' | 'corrective';

type Entry = {
  /** Global actions have no site (configuration and administration). */
  scope: 'global' | 'site';
  manager: Rule;
  technician: Rule;
  requester: Rule;
};

const ADMIN_ONLY: Entry = {
  scope: 'global',
  manager: 'never',
  technician: 'never',
  requester: 'never',
};
const MANAGER_SITE: Entry = {
  scope: 'site',
  manager: 'allow',
  technician: 'never',
  requester: 'never',
};
const STAFF_SITE: Entry = {
  scope: 'site',
  manager: 'allow',
  technician: 'allow',
  requester: 'never',
};
const EVERYONE_SITE: Entry = {
  scope: 'site',
  manager: 'allow',
  technician: 'allow',
  requester: 'allow',
};

export const PERMISSIONS = {
  // Users, sites, settings, API keys, integrations, backups: Admin only.
  'users.manage': ADMIN_ONLY,
  'sites.manage': ADMIN_ONLY,
  'settings.manage': ADMIN_ONLY,
  'api_keys.manage': ADMIN_ONLY,
  'integrations.manage': ADMIN_ONLY,
  'backups.manage': ADMIN_ONLY,
  // Reading sites (the list is limited to the user's sites) and lookups (global vocabulary for
  // pickers): every role. Not rows of PRD §13; needed so every route calls authorize().
  'sites.view': EVERYONE_SITE,
  'lookups.view': { ...EVERYONE_SITE, scope: 'global' },
  'asset_types.view': { ...EVERYONE_SITE, scope: 'global' },
  // Asset types and lookups (global, DECISIONS A-24).
  'asset_types.manage': { ...ADMIN_ONLY, manager: 'allow' },
  'lookups.manage': { ...ADMIN_ONLY, manager: 'allow' },
  // Create / edit / archive assets, print QR labels.
  'assets.manage': MANAGER_SITE,
  // View assets and history; requesters see name and code only (to file requests).
  'assets.view': STAFF_SITE,
  'assets.view_basic': EVERYONE_SITE,
  // Work requests: everyone submits; requesters see their own (technicians all of their sites).
  'requests.submit': EVERYONE_SITE,
  'requests.view': { ...EVERYONE_SITE, requester: 'own' },
  'requests.review': MANAGER_SITE,
  // Request routing: who reviews which category per site (B-30).
  'requests.routing': MANAGER_SITE,
  // Work orders.
  'work_orders.view': STAFF_SITE,
  'work_orders.create': { ...STAFF_SITE, technician: 'corrective' },
  'work_orders.plan': MANAGER_SITE,
  'work_orders.execute': { ...STAFF_SITE, technician: 'assigned' },
  'work_orders.verify': MANAGER_SITE,
  // PM, parts, sensors: manage vs view. Consuming parts is part of work_orders.execute.
  // PM templates are global (B-55, B-56): Admins and Managers edit them, staff read them.
  'pm_templates.manage': { ...ADMIN_ONLY, manager: 'allow' },
  'pm_templates.view': { ...STAFF_SITE, scope: 'global' },
  'pm.manage': MANAGER_SITE,
  'pm.view': STAFF_SITE,
  // The parts catalog is global (B-61, B-62): Admins and Managers edit it, staff read it.
  // Stock belongs to a site: its staff read it; its Admins and Managers set reorder points,
  // link parts to its assets, receive and adjust.
  'parts_catalog.manage': { ...ADMIN_ONLY, manager: 'allow' },
  'parts_catalog.view': { ...STAFF_SITE, scope: 'global' },
  'parts.manage': MANAGER_SITE,
  'parts.view': STAFF_SITE,
  'sensors.manage': MANAGER_SITE,
  'sensors.view': STAFF_SITE,
  'alerts.acknowledge': STAFF_SITE,
  // Meter readings entered by hand on counter sensors (B-99): field staff read the meters.
  'meters.record': STAFF_SITE,
  // Dashboards, reports, exports; technicians get the site dashboard and their own workload.
  'dashboard.view': STAFF_SITE,
  'reports.view': MANAGER_SITE,
  'workload.view': { ...STAFF_SITE, technician: 'own' },
  // Files (B-47): every role uploads a file not yet attached to anything and downloads files
  // through the per-file check (uploader, or the viewers of the record it is attached to).
  // Not rows of PRD §13; the record a file is attached to carries the real permission.
  'files.upload': { ...EVERYONE_SITE, scope: 'global' },
  'files.view': { ...EVERYONE_SITE, scope: 'global' },
  // Audit log: managers read events of their own sites.
  'audit.view': MANAGER_SITE,
  // Real-time invalidation stream (ARCHITECTURE §13, DECISIONS B-66): every role opens it; each
  // event is filtered by the view permission of the record it is about. Not a row of PRD §13.
  'events.subscribe': { ...EVERYONE_SITE, scope: 'global' },
  // In-app notifications (B-11, B-67): every role reads and marks its own. Not a row of PRD §13.
  'notifications.view_own': { ...EVERYONE_SITE, scope: 'global' },
  // Offline sync (ARCHITECTURE §10, B-81): the work package and the outbox of those who execute
  // work. Each pushed command is checked again by the service it calls. Not a row of PRD §13.
  'sync.use': { ...STAFF_SITE, scope: 'global' },
} as const satisfies Record<string, Entry>;

export type Action = keyof typeof PERMISSIONS;

export const ACTIONS = Object.keys(PERMISSIONS) as Action[];

/**
 * Whether `user` may perform `action` (on `resource`, when given), under `settings`: by default
 * the ones that came with the user's session (B-110).
 */
export function can(
  user: PermissionUser,
  action: Action,
  resource?: PermissionResource,
  settings: PermissionSettings = user.permission_settings ?? DEFAULT_PERMISSION_SETTINGS,
): boolean {
  if (user.role === 'admin') return true;
  const entry: Entry = PERMISSIONS[action];
  const rule = entry[user.role];
  if (rule === 'never') return false;
  if (rule === 'corrective' && !settings.technician_create_corrective) return false;
  if (resource === undefined) return true;

  if (entry.scope === 'site') {
    const siteId = resource.site_id;
    if (siteId == null || !user.site_ids.includes(siteId)) return false;
  }
  switch (rule) {
    case 'allow':
      return true;
    case 'own':
      return resource.owner_id === user.id;
    case 'assigned':
      return settings.technician_execute_any || resource.assignee_id === user.id;
    case 'corrective':
      return resource.wo_kind === 'corrective';
  }
}
