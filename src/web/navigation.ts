// Sections of the app shell. Each is a placeholder page until its milestone builds it;
// M2 hides items by role (PRD §13). Labels are i18n keys.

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
import type { MessageKey } from '../shared/i18n/index.ts';

export type Section = {
  path: string;
  label: MessageKey;
  icon: LucideIcon;
  /** Milestone that builds the real page (IMPLEMENTATION_PLAN.md). */
  milestone: string;
};

const dashboard: Section = {
  path: '/',
  label: 'nav.dashboard',
  icon: LayoutDashboard,
  milestone: 'M9',
};
const workOrders: Section = {
  path: '/work-orders',
  label: 'nav.work_orders',
  icon: ClipboardList,
  milestone: 'M4',
};
const requests: Section = {
  path: '/requests',
  label: 'nav.requests',
  icon: Inbox,
  milestone: 'M4',
};
const assets: Section = { path: '/assets', label: 'nav.assets', icon: Factory, milestone: 'M3' };
const pm: Section = { path: '/pm', label: 'nav.pm', icon: CalendarClock, milestone: 'M6' };
const parts: Section = { path: '/parts', label: 'nav.parts', icon: Package, milestone: 'M7' };
const alerts: Section = { path: '/alerts', label: 'nav.alerts', icon: BellRing, milestone: 'M13' };
const reports: Section = {
  path: '/reports',
  label: 'nav.reports',
  icon: ChartColumn,
  milestone: 'M9',
};
const admin: Section = { path: '/admin', label: 'nav.admin', icon: Settings, milestone: 'M2' };
const myWork: Section = {
  path: '/my-work',
  label: 'nav.my_work',
  icon: ListChecks,
  milestone: 'M10',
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
