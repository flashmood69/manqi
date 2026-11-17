// Operations dashboard (PRD RPT-01, DECISIONS B-18, B-72): open work by priority and age, overdue
// PM work and asset health, in the user's sites (optionally one of them). SQL reads and counts;
// the backlog, age band and overdue rules are the shared ones of `shared/domain/kpi.ts`, applied
// with each site's own today.

import { sql } from 'kysely';
import {
  BACKLOG_STATUSES,
  type BacklogSummary,
  backlogSummary,
  isOverdueOpen,
} from '../../../shared/domain/kpi.ts';
import { siteToday } from '../../../shared/domain/pm.ts';
import { ASSET_STATUSES, type AssetStatus } from '../../../shared/schemas/assets.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import {
  DASHBOARD_LIST_LIMIT,
  type Dashboard,
  type DashboardAtRiskAsset,
  type DashboardOverduePm,
  type DashboardQuery,
} from '../../../shared/schemas/dashboard.ts';
import { WO_PRIORITIES } from '../../../shared/schemas/work-orders.ts';
import type { Db } from '../../db/connection.ts';
import { siteScope } from '../../http/authorize.ts';

export type DashboardContext = { db: Db; now: Date; user: SessionUser };

function noAssets(): Record<AssetStatus, number> {
  return Object.fromEntries(ASSET_STATUSES.map((s) => [s, 0])) as Record<AssetStatus, number>;
}

/** Adds `b` into `a`: backlog summaries of sites in different time zones. */
function addBacklog(a: BacklogSummary, b: BacklogSummary): BacklogSummary {
  a.total += b.total;
  for (const p of WO_PRIORITIES) {
    a.by_priority[p] += b.by_priority[p];
    for (const band of Object.keys(b.by_band) as (keyof BacklogSummary['by_band'])[]) {
      a.cells[p][band] += b.cells[p][band];
    }
  }
  for (const band of Object.keys(b.by_band) as (keyof BacklogSummary['by_band'])[]) {
    a.by_band[band] += b.by_band[band];
  }
  return a;
}

async function openWork(
  ctx: DashboardContext,
  sites: readonly string[] | null,
): Promise<BacklogSummary> {
  let query = ctx.db
    .selectFrom('work_orders as w')
    .innerJoin('sites as s', 's.id', 'w.site_id')
    .select(['w.status', 'w.priority', 'w.created_at', 's.time_zone'])
    .where('w.status', 'in', BACKLOG_STATUSES);
  if (sites !== null) query = query.where('w.site_id', 'in', sites);
  const rows = await query.execute();

  const byZone = new Map<string, typeof rows>();
  for (const row of rows) byZone.set(row.time_zone, [...(byZone.get(row.time_zone) ?? []), row]);
  let total = backlogSummary([], siteToday(ctx.now, 'UTC'));
  for (const [zone, zoneRows] of byZone) {
    const summary = backlogSummary(
      zoneRows.map((r) => ({
        status: r.status,
        priority: r.priority,
        created_on: siteToday(r.created_at, zone),
      })),
      siteToday(ctx.now, zone),
    );
    total = addBacklog(total, summary);
  }
  return total;
}

async function overduePm(
  ctx: DashboardContext,
  sites: readonly string[] | null,
): Promise<Dashboard['overdue_pm']> {
  let query = ctx.db
    .selectFrom('work_orders as w')
    .innerJoin('sites as s', 's.id', 'w.site_id')
    .leftJoin('assets as a', 'a.id', 'w.asset_id')
    .select([
      'w.id',
      'w.number',
      'w.site_id',
      's.code as site_code',
      's.time_zone',
      'w.title',
      'w.status',
      'w.priority',
      'w.due_on',
      'w.asset_id',
      'a.code as asset_code',
      'a.name as asset_name',
    ])
    .where('w.kind', '=', 'preventive')
    .where('w.status', 'in', BACKLOG_STATUSES)
    .where('w.due_on', 'is not', null);
  if (sites !== null) query = query.where('w.site_id', 'in', sites);
  const rows = await query.orderBy('w.due_on').orderBy('w.number').execute();

  const overdue: DashboardOverduePm[] = [];
  for (const { time_zone, due_on, ...row } of rows) {
    if (
      due_on !== null &&
      isOverdueOpen({ status: row.status, due_on }, siteToday(ctx.now, time_zone))
    ) {
      overdue.push({ ...row, due_on });
    }
  }
  return { total: overdue.length, items: overdue.slice(0, DASHBOARD_LIST_LIMIT) };
}

async function assetHealth(
  ctx: DashboardContext,
  sites: readonly string[] | null,
): Promise<Dashboard['asset_health']> {
  let counts = ctx.db
    .selectFrom('assets as a')
    .select(['a.status', (eb) => eb.fn.countAll<string>().as('count')])
    .where('a.archived_at', 'is', null)
    .groupBy('a.status');
  if (sites !== null) counts = counts.where('a.site_id', 'in', sites);
  const byStatus = noAssets();
  for (const row of await counts.execute()) byStatus[row.status] = Number(row.count);

  let atRisk = ctx.db
    .selectFrom('assets as a')
    .innerJoin('sites as s', 's.id', 'a.site_id')
    .innerJoin('work_orders as w', 'w.asset_id', 'a.id')
    .select([
      'a.id',
      'a.site_id',
      's.code as site_code',
      'a.code',
      'a.name',
      'a.status',
      sql<string>`count(*) filter (where ${sql.ref('w.priority')} = 'critical')`.as('critical'),
      sql<string>`count(*) filter (where ${sql.ref('w.priority')} = 'high')`.as('high'),
    ])
    .where('a.archived_at', 'is', null)
    .where('w.status', 'in', BACKLOG_STATUSES)
    .where('w.priority', 'in', ['critical', 'high'])
    .groupBy(['a.id', 's.code']);
  if (sites !== null) atRisk = atRisk.where('a.site_id', 'in', sites);
  const assets: DashboardAtRiskAsset[] = (await atRisk.execute())
    .map((r) => ({ ...r, critical: Number(r.critical), high: Number(r.high) }))
    .sort((a, b) => b.critical - a.critical || b.high - a.high || a.code.localeCompare(b.code));
  return {
    by_status: byStatus,
    at_risk_total: assets.length,
    at_risk: assets.slice(0, DASHBOARD_LIST_LIMIT),
  };
}

export async function getDashboard(
  ctx: DashboardContext,
  query: DashboardQuery,
): Promise<Dashboard> {
  const scope = siteScope(ctx.user);
  let sites = scope;
  if (query.site_id !== undefined) {
    sites = scope === null || scope.includes(query.site_id) ? [query.site_id] : [];
  }
  // A site the user does not have shows nothing (as the other lists), never someone else's data.
  const none = sites !== null && sites.length === 0;
  const [open_work, overdue_pm, asset_health] = await Promise.all([
    none ? backlogSummary([], siteToday(ctx.now, 'UTC')) : openWork(ctx, sites),
    none ? { total: 0, items: [] } : overduePm(ctx, sites),
    none ? { by_status: noAssets(), at_risk_total: 0, at_risk: [] } : assetHealth(ctx, sites),
  ]);
  return { open_work, overdue_pm, asset_health, alerts: null };
}
