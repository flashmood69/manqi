// KPI rules (DECISIONS B-18). Pure: no I/O, no clock — the caller passes the site's today
// and the period. PM compliance (B-60); MTTR, backlog, workload and planned share (B-71).

import { WO_PRIORITIES, type WoPriority, type WoStatus } from '../schemas/work-orders.ts';
import { addDays, siteToday } from './pm.ts';

/** `pm.grace_days` (B-18); the default applies until an admin screen stores the setting. */
export const DEFAULT_PM_GRACE_DAYS = 3;

export const PM_COMPLIANCE_STATUSES = ['on_time', 'late', 'open', 'cancelled'] as const;
export type PmComplianceStatus = (typeof PM_COMPLIANCE_STATUSES)[number];

export type PmComplianceInput = {
  status: WoStatus;
  due_on: string;
  /** The site day on which the WO first reached `completed`; null if it never did. */
  completed_on: string | null;
};

/** The last day on which completing the WO still counts as on time: due + grace days. */
export function pmDeadline(dueOn: string, graceDays: number): string {
  return addDays(dueOn, graceDays);
}

/**
 * The compliance population of one PM work order (B-18, B-60):
 * - `cancelled`: its status is cancelled; shown apart, not in the rate;
 * - `on_time`: first completed on or before the deadline (a later reopening does not undo it);
 * - `late`: first completed after the deadline, or not completed and the deadline has passed;
 * - `open`: not completed, deadline not passed yet.
 */
export function pmComplianceStatus(
  wo: PmComplianceInput,
  today: string,
  graceDays: number,
): PmComplianceStatus {
  if (wo.status === 'cancelled') return 'cancelled';
  const deadline = pmDeadline(wo.due_on, graceDays);
  if (wo.completed_on !== null) return wo.completed_on <= deadline ? 'on_time' : 'late';
  return today > deadline ? 'late' : 'open';
}

export type PmComplianceCounts = {
  /** PM WOs due in the period, cancelled excluded: the denominator. */
  due: number;
  on_time: number;
  late: number;
  open: number;
  cancelled: number;
  /** on_time ÷ due, from 0 to 1; null when nothing was due. */
  rate: number | null;
};

/** Counts and rate of a set of PM work orders (B-18). */
export function pmComplianceSummary(statuses: readonly PmComplianceStatus[]): PmComplianceCounts {
  const counts = { on_time: 0, late: 0, open: 0, cancelled: 0 };
  for (const status of statuses) counts[status] += 1;
  const due = counts.on_time + counts.late + counts.open;
  return { due, ...counts, rate: due === 0 ? null : counts.on_time / due };
}

/** A reporting period of instants (ISO 8601): `from` included, `to` excluded (B-71). */
export type KpiPeriod = { from: string; to: string };

const wallFormatters = new Map<string, Intl.DateTimeFormat>();

/** How far the site's wall clock is ahead of UTC at instant `t`, in milliseconds. */
export function zoneOffsetMs(t: number, timeZone: string): number {
  let formatter = wallFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      calendar: 'gregory',
      numberingSystem: 'latn',
    });
    wallFormatters.set(timeZone, formatter);
  }
  const parts = new Map(formatter.formatToParts(t).map((x) => [x.type, Number(x.value)]));
  const n = (type: Intl.DateTimeFormatPartTypes) => parts.get(type) as number;
  const wall = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return wall - Math.floor(t / 1000) * 1000;
}

/** The first instant of the site day `day` (where DST skips midnight, the first one after). */
export function siteDayStart(day: string, timeZone: string): Date {
  const utcMidnight = Date.parse(`${day}T00:00:00Z`);
  let t = utcMidnight - zoneOffsetMs(utcMidnight, timeZone);
  t = utcMidnight - zoneOffsetMs(t, timeZone);
  while (siteToday(new Date(t), timeZone) < day) t += 15 * 60_000;
  return new Date(t);
}

/** The site days `from` to `to` (both included) as a period of instants (B-71). */
export function sitePeriod(from: string, to: string, timeZone: string): KpiPeriod {
  return {
    from: siteDayStart(from, timeZone).toISOString(),
    to: siteDayStart(addDays(to, 1), timeZone).toISOString(),
  };
}

/** Whether the instant `at` falls in the period. Compares instants, not text. */
export function inPeriod(at: string, period: KpiPeriod): boolean {
  const t = Date.parse(at);
  return t >= Date.parse(period.from) && t < Date.parse(period.to);
}

// --- MTTR ---------------------------------------------------------------------------------

/** One `status_change` entry of a work order's timeline (B-41). */
export type MttrEvent = { to_status: WoStatus; occurred_at: string };

export type RepairTime = {
  /** Time spent in `in_progress` up to the latest completion. */
  minutes: number;
  /** The latest change to `completed`: the period a repair counts in. */
  completed_at: string;
};

/**
 * Repair time of one corrective work order (B-18, B-71): the time it spent in `in_progress`
 * up to its latest completion. Time on hold and time spent completed before a reopen are left
 * out. Null while the WO is not completed (never, or reopened and not completed again).
 */
export function repairTime(events: readonly MttrEvent[]): RepairTime | null {
  const sorted = [...events].sort((a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at));
  let ms = 0;
  let workingSince: number | null = null;
  let completedAt: string | null = null;
  let workedUpToCompletion = 0;
  for (const event of sorted) {
    const at = Date.parse(event.occurred_at);
    if (workingSince !== null) ms += at - workingSince;
    workingSince = event.to_status === 'in_progress' ? at : null;
    if (event.to_status === 'completed') {
      completedAt = event.occurred_at;
      workedUpToCompletion = ms;
    } else if (event.to_status !== 'verified') {
      completedAt = null;
    }
  }
  if (completedAt === null) return null;
  return { minutes: workedUpToCompletion / 60_000, completed_at: completedAt };
}

export type MttrSummary = {
  count: number;
  mean_minutes: number | null;
  median_minutes: number | null;
};

/** Count, mean and median of repair times in minutes (B-18); nulls when there are none. */
export function mttrSummary(minutes: readonly number[]): MttrSummary {
  const count = minutes.length;
  if (count === 0) return { count, mean_minutes: null, median_minutes: null };
  const sorted = [...minutes].sort((a, b) => a - b);
  const mid = Math.floor(count / 2);
  const upper = sorted[mid] as number;
  const median = count % 2 === 1 ? upper : ((sorted[mid - 1] as number) + upper) / 2;
  const mean = sorted.reduce((sum, m) => sum + m, 0) / count;
  return { count, mean_minutes: mean, median_minutes: median };
}

// --- Open backlog -------------------------------------------------------------------------

/** B-18: the work that is not finished. */
export const BACKLOG_STATUSES = ['open', 'in_progress', 'on_hold'] as const;

export function isBacklog(status: WoStatus): boolean {
  return (BACKLOG_STATUSES as readonly WoStatus[]).includes(status);
}

/** B-71: age in site days since creation. */
export const BACKLOG_AGE_BANDS = ['0_7', '8_30', '31_90', 'over_90'] as const;
export type BacklogAgeBand = (typeof BACKLOG_AGE_BANDS)[number];

function dayNumber(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / 86_400_000;
}

/** The age band of a WO created on `createdOn` (site day), seen on the site's `today`. */
export function backlogAgeBand(createdOn: string, today: string): BacklogAgeBand {
  const age = dayNumber(today) - dayNumber(createdOn);
  if (age <= 7) return '0_7';
  if (age <= 30) return '8_30';
  if (age <= 90) return '31_90';
  return 'over_90';
}

export type BacklogInput = { status: WoStatus; priority: WoPriority; created_on: string };

type BandCounts = Record<BacklogAgeBand, number>;

export type BacklogSummary = {
  total: number;
  by_priority: Record<WoPriority, number>;
  by_band: BandCounts;
  cells: Record<WoPriority, BandCounts>;
};

function emptyBands(): BandCounts {
  return { '0_7': 0, '8_30': 0, '31_90': 0, over_90: 0 };
}

/** Open backlog by priority and age band (B-18); WOs not in the backlog are ignored. */
export function backlogSummary(wos: readonly BacklogInput[], today: string): BacklogSummary {
  const byPriority = { critical: 0, high: 0, medium: 0, low: 0 };
  const byBand = emptyBands();
  const cells = Object.fromEntries(WO_PRIORITIES.map((p) => [p, emptyBands()])) as Record<
    WoPriority,
    BandCounts
  >;
  let total = 0;
  for (const wo of wos) {
    if (!isBacklog(wo.status)) continue;
    const band = backlogAgeBand(wo.created_on, today);
    total += 1;
    byPriority[wo.priority] += 1;
    byBand[band] += 1;
    cells[wo.priority][band] += 1;
  }
  return { total, by_priority: byPriority, by_band: byBand, cells };
}

/** The sum of backlog summaries, e.g. of sites in different time zones. */
export function addBacklogSummaries(summaries: readonly BacklogSummary[]): BacklogSummary {
  const total: BacklogSummary = {
    total: 0,
    by_priority: { critical: 0, high: 0, medium: 0, low: 0 },
    by_band: emptyBands(),
    cells: Object.fromEntries(WO_PRIORITIES.map((p) => [p, emptyBands()])) as Record<
      WoPriority,
      BandCounts
    >,
  };
  for (const s of summaries) {
    total.total += s.total;
    for (const p of WO_PRIORITIES) {
      total.by_priority[p] += s.by_priority[p];
      for (const band of BACKLOG_AGE_BANDS) total.cells[p][band] += s.cells[p][band];
    }
    for (const band of BACKLOG_AGE_BANDS) total.by_band[band] += s.by_band[band];
  }
  return total;
}

// --- Technician workload ------------------------------------------------------------------

/** Still in the backlog and due before the site's today. */
export function isOverdueOpen(
  wo: { status: WoStatus; due_on: string | null },
  today: string,
): boolean {
  return isBacklog(wo.status) && wo.due_on !== null && wo.due_on < today;
}

export type WorkloadInput = {
  /** One row per technician, in this order; entries of other users are ignored. */
  technician_ids: readonly string[];
  period: KpiPeriod;
  today: string;
  /** A WO became assigned to the user (created, edited or self-assigned on start). */
  assignments: readonly { user_id: string; wo_id: string; at: string }[];
  /** The user made a change to `completed` (B-53). */
  completions: readonly { user_id: string; wo_id: string; at: string }[];
  /** The user's own labor entries (B-50). */
  labor: readonly { user_id: string; minutes: number; at: string }[];
  /** Current assignee, status and due date of work orders. */
  open_work: readonly { assignee_id: string | null; status: WoStatus; due_on: string | null }[];
};

export type WorkloadRow = {
  user_id: string;
  /** Distinct WOs assigned to the technician in the period. */
  assigned: number;
  /** Distinct WOs the technician completed in the period. */
  completed: number;
  labor_minutes: number;
  /** WOs assigned to the technician now that are overdue now. */
  overdue_open: number;
};

/** Technician workload per technician and period (B-18, B-71). */
export function workloadSummary(input: WorkloadInput): WorkloadRow[] {
  const rows = new Map(
    input.technician_ids.map((id) => [
      id,
      { assigned: new Set<string>(), completed: new Set<string>(), labor: 0, overdue: 0 },
    ]),
  );
  for (const a of input.assignments) {
    if (inPeriod(a.at, input.period)) rows.get(a.user_id)?.assigned.add(a.wo_id);
  }
  for (const c of input.completions) {
    if (inPeriod(c.at, input.period)) rows.get(c.user_id)?.completed.add(c.wo_id);
  }
  for (const l of input.labor) {
    const row = rows.get(l.user_id);
    if (row && inPeriod(l.at, input.period)) row.labor += l.minutes;
  }
  for (const wo of input.open_work) {
    const row = wo.assignee_id === null ? undefined : rows.get(wo.assignee_id);
    if (row && isOverdueOpen(wo, input.today)) row.overdue += 1;
  }
  return [...rows].map(([user_id, row]) => ({
    user_id,
    assigned: row.assigned.size,
    completed: row.completed.size,
    labor_minutes: row.labor,
    overdue_open: row.overdue,
  }));
}

// --- Planned work share -------------------------------------------------------------------

/**
 * Whether a started WO counts as planned (B-18): `planned_start_on` was set (`plannedSetAt`,
 * the moment it last became non-empty while it stayed set up to the start) strictly before
 * work first started. Null = not set when work started.
 */
export function wasPlannedBeforeStart(plannedSetAt: string | null, startedAt: string): boolean {
  return plannedSetAt !== null && Date.parse(plannedSetAt) < Date.parse(startedAt);
}

export type PlannedShare = { started: number; planned: number; share: number | null };

/** Planned ÷ started for the WOs first started in the period; null when none started. */
export function plannedShareSummary(planned: readonly boolean[]): PlannedShare {
  const started = planned.length;
  const count = planned.filter(Boolean).length;
  return { started, planned: count, share: started === 0 ? null : count / started };
}
