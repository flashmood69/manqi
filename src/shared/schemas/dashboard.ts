// Operations dashboard (PRD RPT-01, DECISIONS B-18, B-72, B-98): request schema and response type.

import { z } from 'zod';
import type { BacklogSummary } from '../domain/kpi.ts';
import type { AssetStatus } from './assets.ts';
import type { Alert } from './rules.ts';
import type { WoPriority, WoStatus } from './work-orders.ts';

export const dashboardQuerySchema = z.object({
  site_id: z.uuid().optional(),
});
export type DashboardQuery = z.infer<typeof dashboardQuerySchema>;

/** How many rows the overdue PM and at-risk asset cards list (B-72); the totals count all. */
export const DASHBOARD_LIST_LIMIT = 10;

export type DashboardOverduePm = {
  id: string;
  number: number;
  site_id: string;
  site_code: string;
  title: string;
  status: WoStatus;
  priority: WoPriority;
  due_on: string;
  asset_id: string | null;
  asset_code: string | null;
  asset_name: string | null;
};

export type DashboardAtRiskAsset = {
  id: string;
  site_id: string;
  site_code: string;
  code: string;
  name: string;
  status: AssetStatus;
  /** Open (backlog) work orders of the asset at Critical and at High priority. */
  critical: number;
  high: number;
};

export type Dashboard = {
  open_work: BacklogSummary;
  overdue_pm: { total: number; items: DashboardOverduePm[] };
  asset_health: {
    by_status: Record<AssetStatus, number>;
    at_risk_total: number;
    at_risk: DashboardAtRiskAsset[];
  };
  /** Alerts (B-98): not yet acknowledged, not yet cleared, and the newest unacknowledged. */
  alerts: { unacknowledged: number; active: number; items: Alert[] };
};
