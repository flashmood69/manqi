// Backlog aging (PRD RPT-01, DECISIONS B-18, B-71, B-73): the open work now, by priority and age
// band per site and in total, and the work orders themselves, oldest first. Ages are site days
// in each work order's own site.

import {
  addBacklogSummaries,
  BACKLOG_STATUSES,
  backlogAgeBand,
  backlogSummary,
} from '../../../shared/domain/kpi.ts';
import { siteToday } from '../../../shared/domain/pm.ts';
import type {
  BacklogItem,
  BacklogQuery,
  BacklogReport,
  BacklogSite,
} from '../../../shared/schemas/reports.ts';
import { type ReportsContext, reportSites } from './common.ts';

export async function getBacklog(ctx: ReportsContext, query: BacklogQuery): Promise<BacklogReport> {
  const sites = reportSites(ctx.user, query.site_id);
  if (sites !== null && sites.length === 0) {
    return { totals: addBacklogSummaries([]), sites: [], items: [], items_total: 0 };
  }
  let rows = ctx.db
    .selectFrom('work_orders as w')
    .innerJoin('sites as s', 's.id', 'w.site_id')
    .leftJoin('users as u', 'u.id', 'w.assignee_id')
    .leftJoin('assets as a', 'a.id', 'w.asset_id')
    .select([
      'w.id',
      'w.number',
      'w.site_id',
      's.code as site_code',
      's.name as site_name',
      's.time_zone',
      'w.title',
      'w.status',
      'w.priority',
      'w.created_at',
      'u.name as assignee_name',
      'a.code as asset_code',
    ])
    .where('w.status', 'in', BACKLOG_STATUSES);
  if (sites !== null) rows = rows.where('w.site_id', 'in', sites);
  const found = await rows.orderBy('w.created_at').orderBy('w.number').execute();

  const items: BacklogItem[] = [];
  const bySite = new Map<
    string,
    { code: string; name: string; zone: string; rows: typeof found }
  >();
  for (const row of found) {
    const createdOn = siteToday(row.created_at, row.time_zone);
    items.push({
      id: row.id,
      number: row.number,
      site_id: row.site_id,
      site_code: row.site_code,
      title: row.title,
      status: row.status,
      priority: row.priority,
      created_on: createdOn,
      band: backlogAgeBand(createdOn, siteToday(ctx.now, row.time_zone)),
      assignee_name: row.assignee_name,
      asset_code: row.asset_code,
    });
    const site = bySite.get(row.site_id) ?? {
      code: row.site_code,
      name: row.site_name,
      zone: row.time_zone,
      rows: [],
    };
    site.rows.push(row);
    bySite.set(row.site_id, site);
  }
  const perSite: BacklogSite[] = [...bySite.entries()]
    .map(([siteId, site]) => ({
      site_id: siteId,
      site_code: site.code,
      site_name: site.name,
      ...backlogSummary(
        site.rows.map((r) => ({
          status: r.status,
          priority: r.priority,
          created_on: siteToday(r.created_at, site.zone),
        })),
        siteToday(ctx.now, site.zone),
      ),
    }))
    .sort((a, b) => a.site_code.localeCompare(b.site_code));
  return {
    totals: addBacklogSummaries(perSite),
    sites: perSite,
    items: items.slice(query.offset, query.offset + query.limit),
    items_total: items.length,
  };
}
