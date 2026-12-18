// Sections of the app shell. Each is a placeholder page until its milestone builds it.
// A section with `anyOf` is shown only to users allowed at least one of those actions
// (PRD §13); the server still checks every request. Labels are i18n keys.

import {
  BellRing,
  CalendarClock,
  ChartColumn,
  ClipboardList,
  Factory,
  Inbox,
  LayoutDashboard,
  ListChecks,
  type LucideIcon,
  Package,
  ScanLine,
  Settings,
} from 'lucide-react';
import { type Action, can, type PermissionUser } from '../shared/domain/permissions.ts';
import type { MessageKey } from '../shared/i18n/index.ts';

export type Section = {
  path: string;
  label: MessageKey;
  icon: LucideIcon;
  /** Milestone that builds the real page (IMPLEMENTATION_PLAN.md). */
  milestone: string;
  /** Shown only if the user may do one of these actions. */
  anyOf?: Action[];
};

const dashboard: Section = {
  path: '/',
  label: 'nav.dashboard',
  icon: LayoutDashboard,
  milestone: 'M9',
  // Requesters have no dashboard (PRD §13); / sends them to their requests (B-72).
  anyOf: ['dashboard.view'],
};
const workOrders: Section = {
  path: '/work-orders',
  label: 'nav.work_orders',
  icon: ClipboardList,
  milestone: 'M4',
  anyOf: ['work_orders.view'],
};
const requests: Section = {
  path: '/requests',
  label: 'nav.requests',
  icon: Inbox,
  milestone: 'M4',
};
// Requesters pick assets on the request form (M4) instead (B-29).
const assets: Section = {
  path: '/assets',
  label: 'nav.assets',
  icon: Factory,
  milestone: 'M3',
  anyOf: ['assets.view'],
};
const pm: Section = {
  path: '/pm',
  label: 'nav.pm',
  icon: CalendarClock,
  milestone: 'M6',
  anyOf: ['pm_templates.view', 'pm.view'],
};
const parts: Section = {
  path: '/parts',
  label: 'nav.parts',
  icon: Package,
  milestone: 'M7',
  anyOf: ['parts_catalog.view'],
};
// Staff of a site see its alerts (PRD §13 "Sensors and rules", B-98).
const alerts: Section = {
  path: '/alerts',
  label: 'nav.alerts',
  icon: BellRing,
  milestone: 'M13',
  anyOf: ['sensors.view'],
};
const reports: Section = {
  path: '/reports',
  label: 'nav.reports',
  icon: ChartColumn,
  milestone: 'M9',
  // Admins and Managers; Technicians for their own workload (PRD §13, B-73).
  anyOf: ['reports.view', 'workload.view'],
};
const admin: Section = {
  path: '/admin',
  label: 'nav.admin',
  icon: Settings,
  milestone: 'M2',
  anyOf: [
    'users.manage',
    'sites.manage',
    'lookups.manage',
    'asset_types.manage',
    'api_keys.manage',
    'requests.routing',
    'audit.view',
  ],
};
// Online in M4; the offline technician module comes in M10.
const myWork: Section = {
  path: '/my-work',
  label: 'nav.my_work',
  icon: ListChecks,
  milestone: 'M4',
  anyOf: ['work_orders.execute'],
};
const scan: Section = { path: '/scan', label: 'nav.scan', icon: ScanLine, milestone: 'M10' };

/** Desktop sidebar, and the list behind "More" on phones. */
export const SIDEBAR_SECTIONS: Section[] = [
  dashboard,
  workOrders,
  requests,
  assets,
  pm,
  parts,
  alerts,
  reports,
  admin,
];

/** Phone bottom bar for the field technician (followed by "More"). */
export const PHONE_BAR_SECTIONS: Section[] = [myWork, scan, requests, assets];

/** Every routable section, once. */
export const ALL_SECTIONS: Section[] = [...SIDEBAR_SECTIONS, myWork, scan];

/** The sections `user` may see. */
export function visibleSections(sections: Section[], user: PermissionUser): Section[] {
  return sections.filter(
    (section) => !section.anyOf || section.anyOf.some((action) => can(user, action)),
  );
}
