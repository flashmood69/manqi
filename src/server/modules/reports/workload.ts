// Technician workload (PRD RPT-04, DECISIONS B-18, B-71, B-73): per technician and period,
// work orders assigned (from the audit trail: created with them, assigned on edit, self-assigned
// on start), completed (timeline), own labor minutes and overdue open work. Only work of the
// report's sites counts. Technicians see their own row only (PRD §13).

import { sql } from 'kysely';
import {
  BACKLOG_STATUSES,
  sitePeriod,
  type WorkloadRow,
  workloadSummary,
} from '../../../shared/domain/kpi.ts';
import { siteToday } from '../../../shared/domain/pm.ts';
import type { WorkloadQuery, WorkloadReport } from '../../../shared/schemas/reports.ts';
import { type ReportsContext, reportSites, roughBounds } from './common.ts';

export async function getWorkload(
  ctx: ReportsContext,
  query: WorkloadQuery,
): Promise<WorkloadReport> {
  const allTechnicians = ctx.user.role !== 'technician';
  const base = { from: query.from, to: query.to, all_technicians: allTechnicians };
  const sites = reportSites(ctx.user, query.site_id);
  if (sites !== null && sites.length === 0) return { ...base, rows: [] };
  const { lo, hi } = roughBounds(query.from, query.to);

  // The technicians: of the report's sites, or only the caller.
  let people = ctx.db
    .selectFrom('users as u')
    .select(['u.id', 'u.name', 'u.disabled_at'])
    .where('u.role', '=', 'technician');
  if (!allTechnicians) people = people.where('u.id', '=', ctx.user.id);
  if (sites !== null) {
    people = people.where('u.id', 'in', (eb) =>
      eb.selectFrom('user_sites').select('user_id').where('site_id', 'in', sites),
    );
  }
  const technicians = await people.orderBy('u.name').orderBy('u.id').execute();
  if (technicians.length === 0) return { ...base, rows: [] };
  const ids = technicians.map((u) => u.id);

  const assignedTo = sql<string | null>`case ae.action
    when 'work_order.create' then ae.details->>'assignee_id'
    when 'work_order.update' then ae.details->'changes'->'assignee_id'->>'to'
    else ae.details->>'assign_to' end`;
  let assignmentQuery = ctx.db
    .selectFrom('audit_events as ae')
    .innerJoin('sites as s', 's.id', 'ae.site_id')
    .select(['ae.entity_id as wo_id', 'ae.occurred_at', 's.time_zone', assignedTo.as('user_id')])
    .where('ae.entity_type', '=', 'work_order')
    .where('ae.action', 'in', ['work_order.create', 'work_order.update', 'work_order.transition'])
    .where('ae.occurred_at', '>=', lo)
    .where('ae.occurred_at', '<', hi);
  if (sites !== null) assignmentQuery = assignmentQuery.where('ae.site_id', 'in', sites);
  const assignments = await assignmentQuery.execute();

  let timelineQuery = ctx.db
    .selectFrom('wo_events as e')
    .innerJoin('work_orders as w', 'w.id', 'e.wo_id')
    .innerJoin('sites as s', 's.id', 'w.site_id')
    .select(['e.wo_id', 'e.user_id', 'e.event_type', 'e.minutes', 'e.occurred_at', 's.time_zone'])
    .where((eb) =>
      eb.or([
        eb.and([eb('e.event_type', '=', 'status_change'), eb('e.to_status', '=', 'completed')]),
        eb('e.event_type', '=', 'labor'),
      ]),
    )
    .where('e.user_id', 'in', ids)
    .where('e.occurred_at', '>=', lo)
    .where('e.occurred_at', '<', hi);
  if (sites !== null) timelineQuery = timelineQuery.where('w.site_id', 'in', sites);
  const timeline = await timelineQuery.execute();

  let openQuery = ctx.db
    .selectFrom('work_orders as w')
    .innerJoin('sites as s', 's.id', 'w.site_id')
    .select(['w.assignee_id', 'w.status', 'w.due_on', 's.time_zone'])
    .where('w.status', 'in', BACKLOG_STATUSES)
    .where('w.assignee_id', 'in', ids);
  if (sites !== null) openQuery = openQuery.where('w.site_id', 'in', sites);
  const open = await openQuery.execute();

  // One workload per time zone (each with its own period and today), added up per technician.
  const zones = new Set<string>([
    ...assignments.map((a) => a.time_zone),
    ...timeline.map((e) => e.time_zone),
    ...open.map((w) => w.time_zone),
  ]);
  const totals = new Map<string, WorkloadRow>(
    ids.map((id) => [
      id,
      { user_id: id, assigned: 0, completed: 0, labor_minutes: 0, overdue_open: 0 },
    ]),
  );
  const at = (d: Date) => d.toISOString();
  for (const zone of zones) {
    const inZone = <T extends { time_zone: string }>(rows: T[]) =>
      rows.filter((r) => r.time_zone === zone);
    const zoneRows = workloadSummary({
      technician_ids: ids,
      period: sitePeriod(query.from, query.to, zone),
      today: siteToday(ctx.now, zone),
      assignments: inZone(assignments).flatMap((a) =>
        a.user_id === null || a.wo_id === null
          ? []
          : [{ user_id: a.user_id, wo_id: a.wo_id, at: at(a.occurred_at) }],
      ),
      completions: inZone(timeline)
        .filter((e) => e.event_type === 'status_change')
        .map((e) => ({ user_id: e.user_id, wo_id: e.wo_id, at: at(e.occurred_at) })),
      labor: inZone(timeline)
        .filter((e) => e.event_type === 'labor')
        .map((e) => ({ user_id: e.user_id, minutes: e.minutes ?? 0, at: at(e.occurred_at) })),
      open_work: inZone(open),
    });
    for (const row of zoneRows) {
      const total = totals.get(row.user_id) as WorkloadRow;
      total.assigned += row.assigned;
      total.completed += row.completed;
      total.labor_minutes += row.labor_minutes;
      total.overdue_open += row.overdue_open;
    }
  }

  const rows = technicians
    .map((u) => ({
      ...(totals.get(u.id) as WorkloadRow),
      name: u.name,
      disabled: u.disabled_at !== null,
    }))
    // A disabled technician with nothing in the period is left out.
    .filter((r) => !r.disabled || r.assigned + r.completed + r.labor_minutes + r.overdue_open > 0);
  return { ...base, rows };
}
