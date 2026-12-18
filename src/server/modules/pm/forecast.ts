// PM forecast (PRD PM-05, DECISIONS B-59, B-99): the coming occurrences of the active calendar
// schedules of the user's sites, from each site's today for `days` days, plus the PM work
// already generated and still open. The occurrences come from `pmForecast()` in
// shared/domain/pm.ts. Meter schedules without open work are listed apart, by how far their
// meter still is from the due reading: ManQI does not predict usage.

import {
  addDays,
  PM_BLOCKING_STATUSES,
  type PmRule,
  pmForecast,
  siteToday,
} from '../../../shared/domain/pm.ts';
import {
  PM_FORECAST_MAX_ROWS,
  type PmForecast,
  type PmForecastItem,
  type PmForecastMeterItem,
  type PmForecastQuery,
} from '../../../shared/schemas/pm.ts';
import { siteScope } from '../../http/authorize.ts';
import type { PmSchedulesContext } from './schedules.ts';

export async function getPmForecast(
  ctx: PmSchedulesContext,
  query: PmForecastQuery,
): Promise<PmForecast> {
  const scope = siteScope(ctx.user);
  if (scope !== null && scope.length === 0) return { items: [], truncated: false, meter: [] };

  // Schedules that generate work: active, of an active site and an active asset (B-57).
  let schedules = ctx.db
    .selectFrom('pm_schedules as s')
    .innerJoin('sites as site', 'site.id', 's.site_id')
    .innerJoin('assets as a', 'a.id', 's.asset_id')
    .innerJoin('pm_templates as t', 't.id', 's.template_id')
    .leftJoin('users as u', 'u.id', 's.assignee_id')
    .leftJoin('sensors as sn', 'sn.id', 's.sensor_id')
    .selectAll('s')
    .select([
      'sn.sensor_key',
      'sn.unit',
      'sn.last_value',
      'sn.archived_at as sensor_archived_at',
      'site.time_zone',
      'a.code as asset_code',
      'a.name as asset_name',
      't.name as template_name',
      't.estimated_minutes',
      'u.name as assignee_name',
    ])
    .where('s.archived_at', 'is', null)
    .where('site.archived_at', 'is', null)
    .where('a.archived_at', 'is', null)
    .where('a.status', '<>', 'decommissioned');
  if (scope !== null) schedules = schedules.where('s.site_id', 'in', scope);
  if (query.site_id !== undefined) schedules = schedules.where('s.site_id', '=', query.site_id);
  if (query.asset_id !== undefined) schedules = schedules.where('s.asset_id', '=', query.asset_id);
  const rows = await schedules.execute();
  if (rows.length === 0) return { items: [], truncated: false, meter: [] };

  const open = await ctx.db
    .selectFrom('work_orders')
    .select(['id', 'number', 'due_on', 'pm_schedule_id'])
    .where(
      'pm_schedule_id',
      'in',
      rows.map((r) => r.id),
    )
    .where('status', 'in', PM_BLOCKING_STATUSES)
    .execute();
  const openBySchedule = new Map(open.map((w) => [w.pm_schedule_id, w]));

  const items: PmForecastItem[] = [];
  const meter: PmForecastMeterItem[] = [];
  for (const s of rows) {
    const today = siteToday(ctx.now, s.time_zone);
    const until = addDays(today, query.days - 1);
    const base = {
      schedule_id: s.id,
      site_id: s.site_id,
      asset_id: s.asset_id,
      asset_code: s.asset_code,
      asset_name: s.asset_name,
      template_name: s.template_name,
      estimated_minutes: s.estimated_minutes,
      priority: s.priority,
      assignee_name: s.assignee_name,
    };
    const wo = openBySchedule.get(s.id);
    if (wo?.due_on && wo.due_on <= until) {
      items.push({
        ...base,
        due_on: wo.due_on,
        overdue: wo.due_on < today,
        estimated: false,
        wo: { id: wo.id, number: wo.number },
      });
    }
    if (s.trigger_type === 'meter') {
      // An archived sensor drives nothing: its schedule waits (B-99).
      if (!wo && s.sensor_archived_at === null) {
        meter.push({
          ...base,
          sensor_key: s.sensor_key as string,
          unit: s.unit as string,
          due_value: s.next_due_value as number,
          value: s.last_value,
        });
      }
      continue;
    }
    for (const entry of pmForecast(s as PmRule, today, until, wo?.due_on ?? null)) {
      items.push({ ...base, ...entry, wo: null });
    }
  }
  // Nearest to due first; meters without readings last.
  const remaining = (m: PmForecastMeterItem) =>
    m.value === null ? Number.POSITIVE_INFINITY : m.due_value - m.value;
  meter.sort(
    (a, b) =>
      remaining(a) - remaining(b) ||
      a.asset_code.localeCompare(b.asset_code) ||
      a.schedule_id.localeCompare(b.schedule_id),
  );
  items.sort(
    (a, b) =>
      a.due_on.localeCompare(b.due_on) ||
      a.asset_code.localeCompare(b.asset_code) ||
      a.schedule_id.localeCompare(b.schedule_id),
  );
  return {
    items: items.slice(0, PM_FORECAST_MAX_ROWS),
    truncated: items.length > PM_FORECAST_MAX_ROWS,
    meter,
  };
}
