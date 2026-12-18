// Calendar and meter PM recurrence (PRD PM-01, PM-02; DECISIONS B-55, B-57, B-99). Pure: no I/O,
// no clock — the caller passes the current instant, the site's date or the meter reading.
//
// Dates are calendar days (`YYYY-MM-DD`) computed with integer day numbers, never `Date`, so a
// daylight-saving change cannot move a due date. The site's time zone matters only for "today"
// (`siteToday`). Fixed schedules count every occurrence from the anchor (no month-end drift);
// floating ones count from the day the previous work order was closed.

import type { AssetStatus } from '../schemas/assets.ts';
import type { PmIntervalUnit, PmRecurrence } from '../schemas/pm.ts';
import type { WoStatus } from '../schemas/work-orders.ts';

/** The recurrence fields of a schedule. */
export type PmRule = {
  recurrence: PmRecurrence;
  interval_count: number;
  interval_unit: PmIntervalUnit;
  /** The first occurrence. */
  anchor_on: string;
  /** The next occurrence not yet generated (fixed), or the last one generated (floating). */
  next_due_on: string;
  lead_days: number;
};

// --- Calendar arithmetic (proleptic Gregorian; H. Hinnant's days_from_civil) -----------------

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

type Civil = { y: number; m: number; d: number };

function parse(date: string): Civil {
  const match = DATE_PATTERN.exec(date);
  if (!match) throw new Error(`Not a date YYYY-MM-DD: ${date}`);
  const civil = { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
  if (civil.m < 1 || civil.m > 12 || civil.d < 1 || civil.d > daysInMonth(civil.y, civil.m)) {
    throw new Error(`Not a date YYYY-MM-DD: ${date}`);
  }
  return civil;
}

function format({ y, m, d }: Civil): string {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/** Days in month `m` (1–12) of year `y`. */
export function daysInMonth(y: number, m: number): number {
  if (m === 2) return isLeapYear(y) ? 29 : 28;
  return [4, 6, 9, 11].includes(m) ? 30 : 31;
}

/** Days since 1970-01-01. */
function toDays({ y, m, d }: Civil): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function fromDays(days: number): Civil {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return { y: era * 400 + yoe + (m <= 2 ? 1 : 0), m, d };
}

/** `date` plus `days` (negative to go back). */
export function addDays(date: string, days: number): string {
  return format(fromDays(toDays(parse(date)) + days));
}

/**
 * `date` plus `count` × `unit`. Weeks are 7 days. Months keep the day of the month, or the
 * month's last day when it has fewer days (Jan 31 + 1 month = Feb 28 or 29).
 */
export function addInterval(date: string, count: number, unit: PmIntervalUnit): string {
  if (unit === 'days') return addDays(date, count);
  if (unit === 'weeks') return addDays(date, count * 7);
  const { y, m, d } = parse(date);
  const months = y * 12 + (m - 1) + count;
  const year = Math.floor(months / 12);
  const month = (months % 12) + 1;
  return format({ y: year, m: month, d: Math.min(d, daysInMonth(year, month)) });
}

/** Occurrence `n` (0 = the anchor) of a fixed schedule; months are clamped from the anchor. */
export function fixedOccurrence(rule: PmRule, n: number): string {
  return addInterval(rule.anchor_on, rule.interval_count * n, rule.interval_unit);
}

/** The index of the first occurrence of a fixed schedule on or after `date` (0 at the earliest). */
function occurrenceIndexFrom(rule: PmRule, date: string): number {
  if (date <= rule.anchor_on) return 0;
  // Every occurrence before index `n` lies in an earlier day or month than `date`, so start one
  // below the whole-unit estimate and step up to the exact index (at most two steps).
  const anchor = parse(rule.anchor_on);
  const target = parse(date);
  const span =
    rule.interval_unit === 'months'
      ? (target.y - anchor.y) * 12 + (target.m - anchor.m)
      : toDays(target) - toDays(anchor);
  const step = rule.interval_unit === 'weeks' ? rule.interval_count * 7 : rule.interval_count;
  let n = Math.max(0, Math.floor(span / step) - 1);
  while (fixedOccurrence(rule, n) < date) n += 1;
  return n;
}

/**
 * The most lead days a schedule may have: fewer than the shortest interval it can have (a month
 * counts as 28 days). Generation windows then never overlap, and a floating schedule's next due
 * date always comes after the previous one (B-57).
 */
export function maxLeadDays(count: number, unit: PmIntervalUnit): number {
  const days = unit === 'days' ? count : unit === 'weeks' ? count * 7 : count * 28;
  return days - 1;
}

// --- Site time ---------------------------------------------------------------------------

const formatters = new Map<string, Intl.DateTimeFormat>();

/** The calendar date at the site (IANA `timeZone`) at instant `now`. */
export function siteToday(now: Date, timeZone: string): string {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      calendar: 'gregory',
      numberingSystem: 'latn',
    });
    formatters.set(timeZone, formatter);
  }
  const parts = Object.fromEntries(formatter.formatToParts(now).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

// --- Generation --------------------------------------------------------------------------

/**
 * Statuses that block a schedule's next work order ("one open WO per schedule", B-57). A
 * completed WO waiting for verification no longer blocks: the work is done.
 */
export const PM_BLOCKING_STATUSES = ['open', 'in_progress', 'on_hold'] as const;

export function isBlockingStatus(status: WoStatus): boolean {
  return (PM_BLOCKING_STATUSES as readonly WoStatus[]).includes(status);
}

/** Decommissioned and archived assets get no new PM work; their schedules stay (B-57). */
export function assetTakesPm(asset: { status: AssetStatus; archived: boolean }): boolean {
  return !asset.archived && asset.status !== 'decommissioned';
}

export type PmGenerationInput = {
  rule: PmRule;
  /** The site's date now (`siteToday`). */
  today: string;
  /** A WO of this schedule is in a blocking status. */
  has_open_wo: boolean;
  asset: { status: AssetStatus; archived: boolean };
  /**
   * Floating schedules: the site date on which the schedule's latest WO was completed or
   * cancelled; null while it has none (the next due date is then `rule.next_due_on`).
   */
  last_closed_on: string | null;
};

export type PmGeneration =
  | { generate: false; reason: 'asset_inactive' | 'open_wo' }
  | {
      generate: false;
      reason: 'not_yet';
      /** The next occurrence: for a floating schedule, counted from `last_closed_on`. */
      next_due_on: string;
    }
  | {
      generate: true;
      /** The occurrence: the WO's due date. */
      due_on: string;
      /** Unique per schedule (`work_orders.due_key`): the due date for calendar PM. */
      due_key: string;
      /** Earlier occurrences of a fixed schedule that are not generated (B-57), oldest first. */
      skipped: string[];
      /** The schedule's `next_due_on` after this generation. */
      next_due_on: string;
    };

/**
 * Whether a schedule generates a work order today, and for which occurrence.
 *
 * Work for an occurrence is generated from local midnight of `due − lead_days`. A schedule
 * never has more than one blocking WO. Occurrences are never stacked: when several of a fixed
 * schedule are already due (the job did not run, or a WO stayed open), only the latest one is
 * generated and the older ones are reported as skipped. A floating schedule has one occurrence
 * at a time, `interval` after the previous WO was closed.
 */
export function pmGeneration(input: PmGenerationInput): PmGeneration {
  const { rule, today } = input;
  if (!assetTakesPm(input.asset)) return { generate: false, reason: 'asset_inactive' };
  if (input.has_open_wo) return { generate: false, reason: 'open_wo' };

  if (rule.recurrence === 'floating') {
    const due =
      input.last_closed_on === null
        ? rule.next_due_on
        : addInterval(input.last_closed_on, rule.interval_count, rule.interval_unit);
    if (today < addDays(due, -rule.lead_days)) {
      return { generate: false, reason: 'not_yet', next_due_on: due };
    }
    return { generate: true, due_on: due, due_key: due, skipped: [], next_due_on: due };
  }

  const candidate = rule.next_due_on;
  if (today < addDays(candidate, -rule.lead_days)) {
    return { generate: false, reason: 'not_yet', next_due_on: candidate };
  }
  let due = candidate;
  const skipped: string[] = [];
  // Overdue: generate the latest occurrence due by today and skip the ones before it. Before
  // the anchor (inside its lead days) no occurrence is due yet.
  const dueCount = occurrenceIndexFrom(rule, addDays(today, 1));
  const latest = dueCount === 0 ? candidate : fixedOccurrence(rule, dueCount - 1);
  if (candidate < latest) {
    due = latest;
    skipped.push(candidate);
    for (let n = occurrenceIndexFrom(rule, addDays(candidate, 1)); ; n += 1) {
      const o = fixedOccurrence(rule, n);
      if (o >= latest) break;
      skipped.push(o);
    }
  }
  return {
    generate: true,
    due_on: due,
    due_key: due,
    skipped,
    next_due_on: fixedOccurrence(rule, occurrenceIndexFrom(rule, addDays(due, 1))),
  };
}

// --- Meter PM (B-99) ---------------------------------------------------------------------

/** The meter fields of a schedule, in the sensor's unit. */
export type MeterRule = {
  recurrence: PmRecurrence;
  meter_interval: number;
  /** Fixed: the reading at which the next work is due. Floating: the one last generated. */
  next_due_value: number;
};

/** At most this many skipped readings are listed (the count is always given). */
export const METER_SKIPPED_LISTED = 100;

/**
 * Meter values are stored as `numeric(14,3)`: they are compared and advanced in whole
 * thousandths, never in floating point (0.1 + 0.2 must be 0.3).
 */
function milli(value: number): number {
  return Math.round(value * 1000);
}

function fromMilli(value: number): number {
  return value / 1000;
}

/**
 * The `due_key` of meter work (`work_orders.due_key`): the due reading and the instant it was
 * generated. A meter that was replaced reaches the same reading again, which must not collide
 * with earlier work; the schedule lock and the advanced `next_due_value` keep generation
 * idempotent (B-99).
 */
export function meterDueKey(dueValue: number, now: Date): string {
  return `m:${fromMilli(milli(dueValue))}@${now.toISOString()}`;
}

export type MeterGenerationInput = {
  rule: MeterRule;
  /** The sensor's latest value; null without readings, or when the sensor is archived. */
  value: number | null;
  has_open_wo: boolean;
  asset: { status: AssetStatus; archived: boolean };
  /**
   * Floating schedules: the latest work order's due reading and the meter reading when it was
   * completed or cancelled (null when no reading was stored by then); null without work.
   */
  last_wo: { due_value: number; closed_value: number | null } | null;
};

export type MeterGeneration =
  | { generate: false; reason: 'asset_inactive' | 'open_wo' | 'no_reading' }
  | {
      generate: false;
      reason: 'not_yet';
      /** The reading at which work is due; for a floating schedule, counted from the close. */
      next_due_value: number;
    }
  | {
      generate: true;
      /** The reading the work is due at. */
      due_value: number;
      /** Earlier due readings of a fixed schedule that are not generated, oldest first. */
      skipped: number[];
      /** How many were skipped (`skipped` lists at most METER_SKIPPED_LISTED). */
      skipped_count: number;
      /** The schedule's `next_due_value` after this generation. */
      next_due_value: number;
    };

/**
 * Whether a meter schedule generates a work order now (B-99). There is no lead time: work is
 * generated once the latest reading reaches the due reading. A fixed schedule is due every
 * `meter_interval` from its due reading; when the meter has passed several, only the latest
 * is generated and the older ones are skipped (as calendar PM, B-57). A floating schedule is
 * due `meter_interval` after the meter reading when its previous work was closed — unless a
 * manager has since set another due reading (after a meter was replaced, for example).
 */
export function meterGeneration(input: MeterGenerationInput): MeterGeneration {
  const { rule } = input;
  if (!assetTakesPm(input.asset)) return { generate: false, reason: 'asset_inactive' };
  if (input.has_open_wo) return { generate: false, reason: 'open_wo' };
  if (input.value === null) return { generate: false, reason: 'no_reading' };
  const interval = milli(rule.meter_interval);
  const value = milli(input.value);

  if (rule.recurrence === 'floating') {
    let due = milli(rule.next_due_value);
    const last = input.last_wo;
    if (last !== null && milli(last.due_value) === due) {
      // Without a reading at the close, count from the reading the work was due at.
      due = milli(last.closed_value ?? last.due_value) + interval;
    }
    if (value < due) return { generate: false, reason: 'not_yet', next_due_value: fromMilli(due) };
    return {
      generate: true,
      due_value: fromMilli(due),
      skipped: [],
      skipped_count: 0,
      next_due_value: fromMilli(due),
    };
  }

  const first = milli(rule.next_due_value);
  if (value < first)
    return { generate: false, reason: 'not_yet', next_due_value: fromMilli(first) };
  const passed = Math.floor((value - first) / interval);
  const latest = first + passed * interval;
  const skipped: number[] = [];
  for (let n = 0; n < Math.min(passed, METER_SKIPPED_LISTED); n += 1) {
    skipped.push(fromMilli(first + n * interval));
  }
  return {
    generate: true,
    due_value: fromMilli(latest),
    skipped,
    skipped_count: passed,
    next_due_value: fromMilli(latest + interval),
  };
}

// --- Editing and forecasting ------------------------------------------------------------

/**
 * A schedule's `next_due_on` after its first due date, interval or recurrence was edited
 * (B-59). `lastDueKey` is the latest occurrence already generated, null when none was. Fixed:
 * the first occurrence of the new rule after it. Floating: unchanged once work exists (the job
 * counts from the closing day). Without generated work: the first due date.
 */
export function nextDueAfterEdit(rule: PmRule, lastDueKey: string | null): string {
  if (lastDueKey === null) return rule.anchor_on;
  if (rule.recurrence === 'floating') return rule.next_due_on;
  return fixedOccurrence(rule, occurrenceIndexFrom(rule, addDays(lastDueKey, 1)));
}

export type PmForecastEntry = {
  due_on: string;
  /** Due before today and not generated yet; listed once, at its latest occurrence. */
  overdue: boolean;
  /** A floating occurrence projected as if the previous work were done on time. */
  estimated: boolean;
};

/**
 * The occurrences of a schedule not generated yet, up to `until` (B-59). A fixed schedule lists
 * its grid from `next_due_on`; of the overdue occurrences only the latest (the one the job will
 * generate, B-57). A floating schedule lists `next_due_on` (certain) when no WO is open, then
 * projects each next occurrence one interval after the previous one is due, or after today
 * when that is later. With an open WO (`openWoDueOn`), the projection starts from it.
 */
export function pmForecast(
  rule: PmRule,
  today: string,
  until: string,
  openWoDueOn: string | null,
): PmForecastEntry[] {
  const entries: PmForecastEntry[] = [];
  if (rule.recurrence === 'floating') {
    let from = openWoDueOn;
    if (from === null) {
      from = rule.next_due_on;
      if (from <= until) entries.push({ due_on: from, overdue: from < today, estimated: false });
    }
    for (
      let due = addInterval(from < today ? today : from, rule.interval_count, rule.interval_unit);
      due <= until;
      due = addInterval(due, rule.interval_count, rule.interval_unit)
    ) {
      entries.push({ due_on: due, overdue: false, estimated: true });
    }
    return entries;
  }

  let n: number;
  if (rule.next_due_on < today) {
    n = occurrenceIndexFrom(rule, today);
    // Date strings compare in calendar order; next_due_on may lie off the grid (B-59).
    let overdueOn = rule.next_due_on;
    const latest = fixedOccurrence(rule, n - 1);
    if (latest > overdueOn) overdueOn = latest;
    entries.push({ due_on: overdueOn, overdue: true, estimated: false });
  } else {
    if (rule.next_due_on <= until) {
      entries.push({ due_on: rule.next_due_on, overdue: false, estimated: false });
    }
    n = occurrenceIndexFrom(rule, addDays(rule.next_due_on, 1));
  }
  for (let due = fixedOccurrence(rule, n); due <= until; due = fixedOccurrence(rule, ++n)) {
    entries.push({ due_on: due, overdue: false, estimated: false });
  }
  return entries;
}
