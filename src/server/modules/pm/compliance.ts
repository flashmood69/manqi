// PM compliance (PRD PM-04, DECISIONS B-18, B-60): the preventive work orders due in a period
// in the user's sites, sorted into on time / late / open / cancelled by `pmComplianceStatus()`
// (shared/domain/kpi.ts), with counts and the rate per site and in total. SQL only reads; the
// classification is the shared business rule.

import {
  DEFAULT_PM_GRACE_DAYS,
  pmComplianceStatus,
  pmComplianceSummary,
  pmDeadline,
} from '../../../shared/domain/kpi.ts';
import { siteToday } from '../../../shared/domain/pm.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type {
  PmComplianceItem,
  PmComplianceItemsQuery,
  PmComplianceQuery,
  PmComplianceReport,
  PmComplianceSite,
} from '../../../shared/schemas/pm.ts';
import { siteScope } from '../../http/authorize.ts';
import type { PmSchedulesContext } from './schedules.ts';

/** Every PM work order due in the period, classified, ordered by due date and number (also the
 * M9 compliance trend). */
export async function classified(
  ctx: PmSchedulesContext,
  query: PmComplianceQuery,
  graceDays: number,
): Promise<(PmComplianceItem & { site_name: string })[]> {
  const scope = siteScope(ctx.user);
  if (scope !== null && scope.length === 0) return [];
  let rows = ctx.db
    .selectFrom('work_orders as w')
    .innerJoin('sites as s', 's.id', 'w.site_id')
    .leftJoin('assets as a', 'a.id', 'w.asset_id')
    .select([
      'w.id',
      'w.number',
      'w.site_id',
      'w.title',
      'w.status',
      'w.due_on',
      'w.updated_at',
      's.code as site_code',
      's.name as site_name',
      's.time_zone',
      'a.code as asset_code',
      'a.name as asset_name',
    ])
    // The first change to `completed` (B-60): a later reopening does not undo it.
    .select((eb) =>
      eb
        .selectFrom('wo_events as e')
        .select((e) => e.fn.min('e.occurred_at').as('at'))
        .whereRef('e.wo_id', '=', 'w.id')
        .where('e.event_type', '=', 'status_change')
        .where('e.to_status', '=', 'completed')
        .as('first_completed_at'),
    )
    .where('w.kind', '=', 'preventive')
    .where('w.due_on', '>=', query.from)
    .where('w.due_on', '<=', query.to);
  if (scope !== null) rows = rows.where('w.site_id', 'in', scope);
  if (query.site_id !== undefined) rows = rows.where('w.site_id', '=', query.site_id);
  const found = await rows.orderBy('w.due_on').orderBy('w.number').execute();

  return found.map((row) => {
    const dueOn = row.due_on as string;
    // Work completed without a timeline event (data from before M4) counts at its last update.
    const completedAt =
      row.first_completed_at ??
      (row.status === 'completed' || row.status === 'verified' ? row.updated_at : null);
    const completedOn = completedAt === null ? null : siteToday(completedAt, row.time_zone);
    return {
      wo_id: row.id,
      number: row.number,
      site_id: row.site_id,
      site_code: row.site_code,
      site_name: row.site_name,
      asset_code: row.asset_code,
      asset_name: row.asset_name,
      title: row.title,
      status: row.status,
      due_on: dueOn,
      deadline_on: pmDeadline(dueOn, graceDays),
      completed_on: completedOn,
      compliance: pmComplianceStatus(
        { status: row.status, due_on: dueOn, completed_on: completedOn },
        siteToday(ctx.now, row.time_zone),
        graceDays,
      ),
    };
  });
}

/** Counts and rate in total and per site (B-18). */
export async function getPmCompliance(
  ctx: PmSchedulesContext,
  query: PmComplianceQuery,
): Promise<PmComplianceReport> {
  const graceDays = DEFAULT_PM_GRACE_DAYS;
  const items = await classified(ctx, query, graceDays);
  const bySite = new Map<string, { code: string; name: string; items: typeof items }>();
  for (const item of items) {
    const site = bySite.get(item.site_id) ?? {
      code: item.site_code,
      name: item.site_name,
      items: [],
    };
    site.items.push(item);
    bySite.set(item.site_id, site);
  }
  const sites: PmComplianceSite[] = [...bySite.entries()]
    .map(([siteId, site]) => ({
      site_id: siteId,
      site_code: site.code,
      site_name: site.name,
      ...pmComplianceSummary(site.items.map((i) => i.compliance)),
    }))
    .sort((a, b) => a.site_code.localeCompare(b.site_code));
  return {
    from: query.from,
    to: query.to,
    grace_days: graceDays,
    totals: pmComplianceSummary(items.map((i) => i.compliance)),
    sites,
  };
}

/** The work orders behind the numbers, optionally of one population. */
export async function listPmComplianceItems(
  ctx: PmSchedulesContext,
  query: PmComplianceItemsQuery,
): Promise<ListResponse<PmComplianceItem>> {
  const all = await classified(ctx, query, DEFAULT_PM_GRACE_DAYS);
  const matching = all
    .filter((i) => query.compliance === undefined || i.compliance === query.compliance)
    .map(({ site_name: _siteName, ...item }) => item);
  return {
    items: matching.slice(query.offset, query.offset + query.limit),
    total: matching.length,
  };
}
