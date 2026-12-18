import { describe, expect, test } from 'vitest';
import { WO_STATUSES } from '../schemas/work-orders.ts';
import {
  addDays,
  addInterval,
  assetTakesPm,
  daysInMonth,
  fixedOccurrence,
  isBlockingStatus,
  METER_SKIPPED_LISTED,
  type MeterGenerationInput,
  maxLeadDays,
  meterDueKey,
  meterGeneration,
  nextDueAfterEdit,
  type PmGenerationInput,
  type PmRule,
  pmForecast,
  pmGeneration,
  siteToday,
} from './pm.ts';

function rule(overrides: Partial<PmRule> = {}): PmRule {
  return {
    recurrence: 'fixed',
    interval_count: 1,
    interval_unit: 'months',
    anchor_on: '2026-01-31',
    next_due_on: '2026-01-31',
    lead_days: 0,
    ...overrides,
  };
}

function input(overrides: Partial<PmGenerationInput> = {}): PmGenerationInput {
  return {
    rule: rule(),
    today: '2026-01-31',
    has_open_wo: false,
    asset: { status: 'operational', archived: false },
    last_closed_on: null,
    ...overrides,
  };
}

describe('calendar arithmetic', () => {
  test('days in month, leap years included', () => {
    expect(daysInMonth(2026, 1)).toBe(31);
    expect(daysInMonth(2026, 4)).toBe(30);
    expect(daysInMonth(2026, 2)).toBe(28);
    expect(daysInMonth(2028, 2)).toBe(29);
    expect(daysInMonth(1900, 2)).toBe(28);
    expect(daysInMonth(2000, 2)).toBe(29);
  });

  test('addDays crosses months, years and leap days, both ways', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-11-16', 0)).toBe('2026-11-16');
    expect(addDays('2026-11-16', 365)).toBe('2027-11-16');
    expect(addDays('1970-01-01', -1)).toBe('1969-12-31');
    expect(addDays('2000-02-28', 1)).toBe('2000-02-29');
    expect(addDays('2100-02-28', 1)).toBe('2100-03-01');
  });

  test('addDays agrees with a day-by-day walk over four centuries of month ends', () => {
    // Every month end from 1900 to 2299: the next day is the 1st of the next month.
    for (let y = 1900; y < 2300; y += 1) {
      for (let m = 1; m <= 12; m += 1) {
        const last = `${y}-${String(m).padStart(2, '0')}-${String(daysInMonth(y, m)).padStart(2, '0')}`;
        const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
        expect(addDays(last, 1)).toBe(next);
        expect(addDays(next, -1)).toBe(last);
      }
    }
  });

  test('invalid dates are refused', () => {
    for (const bad of ['2026-02-30', '2026-13-01', '2026-00-10', '2026-01-00', '2026-1-1', 'x']) {
      expect(() => addDays(bad, 1), bad).toThrow('Not a date YYYY-MM-DD');
    }
  });

  test('intervals: days, weeks of 7 days, months clamped to the month end', () => {
    expect(addInterval('2026-11-16', 10, 'days')).toBe('2026-11-26');
    expect(addInterval('2026-12-28', 2, 'weeks')).toBe('2027-01-11');
    expect(addInterval('2026-01-15', 1, 'months')).toBe('2026-02-15');
    expect(addInterval('2026-01-31', 1, 'months')).toBe('2026-02-28');
    expect(addInterval('2028-01-31', 1, 'months')).toBe('2028-02-29');
    expect(addInterval('2026-03-31', 1, 'months')).toBe('2026-04-30');
    expect(addInterval('2026-11-30', 3, 'months')).toBe('2027-02-28');
    expect(addInterval('2026-12-15', 1, 'months')).toBe('2027-01-15');
    expect(addInterval('2026-05-31', 12, 'months')).toBe('2027-05-31');
    expect(addInterval('2028-02-29', 12, 'months')).toBe('2029-02-28');
  });

  test('fixed occurrences count from the anchor, so month ends do not drift', () => {
    const monthly = rule({ anchor_on: '2026-01-31' });
    expect([0, 1, 2, 3, 4, 13].map((n) => fixedOccurrence(monthly, n))).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
      '2026-05-31',
      '2027-02-28',
    ]);
    const quarterly = rule({ anchor_on: '2026-11-30', interval_count: 3 });
    expect([1, 2, 5].map((n) => fixedOccurrence(quarterly, n))).toEqual([
      '2027-02-28',
      '2027-05-30',
      '2028-02-29',
    ]);
    const biweekly = rule({ anchor_on: '2026-11-16', interval_count: 2, interval_unit: 'weeks' });
    expect(fixedOccurrence(biweekly, 3)).toBe('2026-12-28');
  });

  test('lead days stay shorter than the shortest interval (a month counts as 28 days)', () => {
    expect(maxLeadDays(10, 'days')).toBe(9);
    expect(maxLeadDays(2, 'weeks')).toBe(13);
    expect(maxLeadDays(1, 'months')).toBe(27);
    expect(maxLeadDays(3, 'months')).toBe(83);
    expect(maxLeadDays(1, 'days')).toBe(0);
  });
});

describe('siteToday', () => {
  test('is the calendar date in the site time zone', () => {
    const now = new Date('2026-11-16T23:30:00Z');
    expect(siteToday(now, 'UTC')).toBe('2026-11-16');
    expect(siteToday(now, 'Europe/Rome')).toBe('2026-11-17');
    expect(siteToday(now, 'America/New_York')).toBe('2026-11-16');
    expect(siteToday(now, 'Asia/Kolkata')).toBe('2026-11-17');
    expect(siteToday(new Date('2026-11-16T09:59:59Z'), 'Pacific/Kiritimati')).toBe('2026-11-16');
    expect(siteToday(new Date('2026-11-16T10:00:00Z'), 'Pacific/Kiritimati')).toBe('2026-11-17');
    // Repeated calls reuse the formatter of the zone.
    expect(siteToday(now, 'Europe/Rome')).toBe('2026-11-17');
  });

  test('local midnight around the DST changes in Rome (CET/CEST)', () => {
    const cases: [string, string][] = [
      // Spring forward on 2026-03-29 (02:00 → 03:00): midnights at 23:00Z before, 22:00Z after.
      ['2026-03-28T22:59:59Z', '2026-03-28'],
      ['2026-03-28T23:00:00Z', '2026-03-29'],
      ['2026-03-29T21:59:59Z', '2026-03-29'],
      ['2026-03-29T22:00:00Z', '2026-03-30'],
      // Fall back on 2026-10-25 (03:00 → 02:00).
      ['2026-10-24T21:59:59Z', '2026-10-24'],
      ['2026-10-24T22:00:00Z', '2026-10-25'],
      ['2026-10-25T22:59:59Z', '2026-10-25'],
      ['2026-10-25T23:00:00Z', '2026-10-26'],
    ];
    for (const [instant, date] of cases) {
      expect(siteToday(new Date(instant), 'Europe/Rome'), instant).toBe(date);
    }
  });

  test('local midnight around the DST changes in New York (EST/EDT)', () => {
    const cases: [string, string][] = [
      ['2026-03-08T04:59:59Z', '2026-03-07'],
      ['2026-03-08T05:00:00Z', '2026-03-08'],
      ['2026-03-09T03:59:59Z', '2026-03-08'],
      ['2026-03-09T04:00:00Z', '2026-03-09'],
      ['2026-11-01T03:59:59Z', '2026-10-31'],
      ['2026-11-01T04:00:00Z', '2026-11-01'],
      ['2026-11-02T04:59:59Z', '2026-11-01'],
      ['2026-11-02T05:00:00Z', '2026-11-02'],
    ];
    for (const [instant, date] of cases) {
      expect(siteToday(new Date(instant), 'America/New_York'), instant).toBe(date);
    }
  });
});

describe('blocking statuses and assets', () => {
  test('open, in progress and on hold block; completed, verified and cancelled do not', () => {
    expect(WO_STATUSES.filter(isBlockingStatus)).toEqual(['open', 'in_progress', 'on_hold']);
  });

  test('decommissioned or archived assets take no PM', () => {
    expect(assetTakesPm({ status: 'operational', archived: false })).toBe(true);
    expect(assetTakesPm({ status: 'down', archived: false })).toBe(true);
    expect(assetTakesPm({ status: 'degraded', archived: false })).toBe(true);
    expect(assetTakesPm({ status: 'decommissioned', archived: false })).toBe(false);
    expect(assetTakesPm({ status: 'operational', archived: true })).toBe(false);
  });
});

describe('pmGeneration: what blocks generation', () => {
  test('an inactive asset first, then an open work order', () => {
    expect(
      pmGeneration(
        input({ has_open_wo: true, asset: { status: 'decommissioned', archived: false } }),
      ),
    ).toEqual({ generate: false, reason: 'asset_inactive' });
    expect(pmGeneration(input({ asset: { status: 'down', archived: true } }))).toEqual({
      generate: false,
      reason: 'asset_inactive',
    });
    expect(pmGeneration(input({ has_open_wo: true }))).toEqual({
      generate: false,
      reason: 'open_wo',
    });
  });
});

describe('pmGeneration: fixed schedules', () => {
  test('nothing before due − lead days; generated from that day on', () => {
    const r = rule({ anchor_on: '2026-12-01', next_due_on: '2026-12-01', lead_days: 7 });
    expect(pmGeneration(input({ rule: r, today: '2026-11-23' }))).toEqual({
      generate: false,
      reason: 'not_yet',
      next_due_on: '2026-12-01',
    });
    // Inside the lead days, before the anchor: the anchor itself.
    expect(pmGeneration(input({ rule: r, today: '2026-11-24' }))).toEqual({
      generate: true,
      due_on: '2026-12-01',
      due_key: '2026-12-01',
      skipped: [],
      next_due_on: '2027-01-01',
    });
    // Later inside the lead days of a later occurrence.
    const later = { ...r, next_due_on: '2027-01-01' };
    expect(pmGeneration(input({ rule: later, today: '2026-12-25' }))).toMatchObject({
      generate: true,
      due_on: '2027-01-01',
      skipped: [],
      next_due_on: '2027-02-01',
    });
  });

  test('on the due day and when a little late: that occurrence, nothing skipped', () => {
    const r = rule({ next_due_on: '2026-02-28' });
    expect(pmGeneration(input({ rule: r, today: '2026-02-28' }))).toEqual({
      generate: true,
      due_on: '2026-02-28',
      due_key: '2026-02-28',
      skipped: [],
      next_due_on: '2026-03-31',
    });
    // The previous WO stayed open until 10 March: the February occurrence is still the latest.
    expect(pmGeneration(input({ rule: r, today: '2026-03-10' }))).toMatchObject({
      due_on: '2026-02-28',
      skipped: [],
      next_due_on: '2026-03-31',
    });
  });

  test('missed runs: only the latest due occurrence; the older ones are skipped', () => {
    expect(pmGeneration(input({ today: '2026-05-15' }))).toEqual({
      generate: true,
      due_on: '2026-04-30',
      due_key: '2026-04-30',
      skipped: ['2026-01-31', '2026-02-28', '2026-03-31'],
      next_due_on: '2026-05-31',
    });
    // Exactly on an occurrence: that one is generated.
    expect(pmGeneration(input({ today: '2026-03-31' }))).toMatchObject({
      due_on: '2026-03-31',
      skipped: ['2026-01-31', '2026-02-28'],
      next_due_on: '2026-04-30',
    });
  });

  test('missed runs of a daily schedule over years', () => {
    const daily = rule({
      interval_unit: 'days',
      anchor_on: '2020-01-01',
      next_due_on: '2020-01-01',
    });
    const result = pmGeneration(input({ rule: daily, today: '2026-11-16' }));
    expect(result).toMatchObject({ due_on: '2026-11-16', next_due_on: '2026-11-17' });
    const skipped = result.generate ? result.skipped : [];
    expect(skipped).toHaveLength(2511);
    expect(skipped[0]).toBe('2020-01-01');
    expect(skipped.at(-1)).toBe('2026-11-15');
  });

  test('a next due date off the grid (an edited schedule) is honoured, then the grid resumes', () => {
    const weekly = rule({
      interval_unit: 'weeks',
      anchor_on: '2026-11-02',
      next_due_on: '2026-11-11',
    });
    expect(pmGeneration(input({ rule: weekly, today: '2026-11-11' }))).toMatchObject({
      due_on: '2026-11-11',
      skipped: [],
      next_due_on: '2026-11-16',
    });
    expect(pmGeneration(input({ rule: weekly, today: '2026-11-24' }))).toMatchObject({
      due_on: '2026-11-23',
      skipped: ['2026-11-11', '2026-11-16'],
      next_due_on: '2026-11-30',
    });
  });

  test('time travel: hourly runs across both Rome DST changes generate each day once, at local midnight', () => {
    for (const [from, to] of [
      ['2026-03-26T00:00:00Z', '2026-04-02T00:00:00Z'],
      ['2026-10-22T00:00:00Z', '2026-10-29T00:00:00Z'],
    ] as const) {
      let r = rule({
        interval_unit: 'days',
        anchor_on: from.slice(0, 10),
        next_due_on: from.slice(0, 10),
      });
      const generated: { due: string; at: string }[] = [];
      for (let at = Date.parse(from); at < Date.parse(to); at += 15 * 60 * 1000) {
        const now = new Date(at);
        const result = pmGeneration(input({ rule: r, today: siteToday(now, 'Europe/Rome') }));
        if (result.generate) {
          // The WO is done at once, so the next day is never blocked.
          generated.push({ due: result.due_on, at: now.toISOString() });
          expect(result.skipped).toEqual([]);
          r = { ...r, next_due_on: result.next_due_on };
        }
      }
      // One WO per local day (the window ends early on its 8th day in Rome), each in the first
      // quarter hour of that day.
      expect(generated.map((g) => g.due)).toEqual(
        Array.from({ length: 8 }, (_, i) => addDays(from.slice(0, 10), i)),
      );
      for (const g of generated.slice(1)) {
        expect(siteToday(new Date(g.at), 'Europe/Rome'), g.at).toBe(g.due);
        expect(siteToday(new Date(Date.parse(g.at) - 15 * 60 * 1000), 'Europe/Rome')).toBe(
          addDays(g.due, -1),
        );
      }
    }
  });

  test('time travel: a monthly schedule over two years never drifts and never doubles', () => {
    let r = rule({ anchor_on: '2026-01-31', next_due_on: '2026-01-31', lead_days: 5 });
    const dues: string[] = [];
    for (let day = '2026-01-01'; day <= '2027-12-31'; day = addDays(day, 1)) {
      const result = pmGeneration(input({ rule: r, today: day }));
      if (result.generate) {
        expect(day).toBe(addDays(result.due_on, -5));
        dues.push(result.due_on);
        r = { ...r, next_due_on: result.next_due_on };
      }
    }
    expect(dues).toHaveLength(24);
    expect(dues.slice(0, 4)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
    expect(dues.at(-1)).toBe('2027-12-31');
    expect(new Set(dues).size).toBe(24);
  });
});

describe('pmGeneration: floating schedules', () => {
  const floating = rule({
    recurrence: 'floating',
    interval_count: 30,
    interval_unit: 'days',
    anchor_on: '2026-11-20',
    next_due_on: '2026-11-20',
    lead_days: 3,
  });

  test('the first occurrence is the next due date until a work order was closed', () => {
    expect(pmGeneration(input({ rule: floating, today: '2026-11-16' }))).toEqual({
      generate: false,
      reason: 'not_yet',
      next_due_on: '2026-11-20',
    });
    expect(pmGeneration(input({ rule: floating, today: '2026-11-17' }))).toEqual({
      generate: true,
      due_on: '2026-11-20',
      due_key: '2026-11-20',
      skipped: [],
      next_due_on: '2026-11-20',
    });
  });

  test('then interval after the day the previous work order was closed', () => {
    expect(
      pmGeneration(input({ rule: floating, last_closed_on: '2026-11-25', today: '2026-12-21' })),
    ).toEqual({ generate: false, reason: 'not_yet', next_due_on: '2026-12-25' });
    expect(
      pmGeneration(input({ rule: floating, last_closed_on: '2026-11-25', today: '2026-12-22' })),
    ).toEqual({
      generate: true,
      due_on: '2026-12-25',
      due_key: '2026-12-25',
      skipped: [],
      next_due_on: '2026-12-25',
    });
  });

  test('overdue floating work is generated late, never skipped', () => {
    expect(
      pmGeneration(input({ rule: floating, last_closed_on: '2026-01-10', today: '2026-11-16' })),
    ).toMatchObject({ generate: true, due_on: '2026-02-09', skipped: [] });
  });

  test('months from the closing day are clamped to the month end', () => {
    const monthly = { ...floating, interval_count: 1, interval_unit: 'months' as const };
    expect(
      pmGeneration(input({ rule: monthly, last_closed_on: '2027-01-31', today: '2027-03-01' })),
    ).toMatchObject({ due_on: '2027-02-28' });
  });
});

describe('nextDueAfterEdit', () => {
  test('without generated work: the first due date', () => {
    expect(nextDueAfterEdit(rule({ anchor_on: '2027-03-15' }), null)).toBe('2027-03-15');
    expect(nextDueAfterEdit(rule({ recurrence: 'floating', anchor_on: '2027-03-15' }), null)).toBe(
      '2027-03-15',
    );
  });

  test('fixed: the first occurrence of the new rule after the last generated one', () => {
    // Last generated Mar 31; now every 2 weeks from Jan 1.
    const biweekly = rule({ interval_unit: 'weeks', interval_count: 2, anchor_on: '2026-01-01' });
    expect(nextDueAfterEdit(biweekly, '2026-03-31')).toBe('2026-04-09');
    // A new first due date after the last occurrence: that date.
    expect(nextDueAfterEdit(rule({ anchor_on: '2026-06-15' }), '2026-03-31')).toBe('2026-06-15');
    // On the grid: the next one, never the generated one again.
    expect(nextDueAfterEdit(rule(), '2026-03-31')).toBe('2026-04-30');
  });

  test('floating with generated work: unchanged (the job counts from the closing day)', () => {
    const floating = rule({ recurrence: 'floating', next_due_on: '2026-05-02' });
    expect(nextDueAfterEdit(floating, '2026-05-02')).toBe('2026-05-02');
  });
});

describe('pmForecast', () => {
  test('fixed: the grid from next_due_on up to the end, inclusive', () => {
    const monthly = rule({ next_due_on: '2026-02-28' });
    expect(pmForecast(monthly, '2026-02-10', '2026-04-30', null)).toEqual([
      { due_on: '2026-02-28', overdue: false, estimated: false },
      { due_on: '2026-03-31', overdue: false, estimated: false },
      { due_on: '2026-04-30', overdue: false, estimated: false },
    ]);
    expect(pmForecast(monthly, '2026-02-10', '2026-02-27', null)).toEqual([]);
    // Due today is not overdue.
    expect(pmForecast(monthly, '2026-02-28', '2026-03-01', null)).toEqual([
      { due_on: '2026-02-28', overdue: false, estimated: false },
    ]);
  });

  test('fixed: of the overdue occurrences only the latest, then the coming ones', () => {
    expect(pmForecast(rule(), '2026-05-15', '2026-07-01', null)).toEqual([
      { due_on: '2026-04-30', overdue: true, estimated: false },
      { due_on: '2026-05-31', overdue: false, estimated: false },
      { due_on: '2026-06-30', overdue: false, estimated: false },
    ]);
    // Overdue by less than one interval: next_due_on itself.
    const late = rule({ next_due_on: '2026-02-28' });
    expect(pmForecast(late, '2026-03-10', '2026-03-31', null)).toEqual([
      { due_on: '2026-02-28', overdue: true, estimated: false },
      { due_on: '2026-03-31', overdue: false, estimated: false },
    ]);
  });

  test('floating without an open WO: next_due_on is certain, later ones estimated', () => {
    const floating = rule({
      recurrence: 'floating',
      interval_unit: 'days',
      interval_count: 30,
      next_due_on: '2026-12-10',
    });
    expect(pmForecast(floating, '2026-11-16', '2027-02-14', null)).toEqual([
      { due_on: '2026-12-10', overdue: false, estimated: false },
      { due_on: '2027-01-09', overdue: false, estimated: true },
      { due_on: '2027-02-08', overdue: false, estimated: true },
    ]);
    // Overdue: the projection counts from today.
    expect(pmForecast(floating, '2026-12-20', '2027-01-25', null)).toEqual([
      { due_on: '2026-12-10', overdue: true, estimated: false },
      { due_on: '2027-01-19', overdue: false, estimated: true },
    ]);
    expect(pmForecast(floating, '2026-11-16', '2026-12-01', null)).toEqual([]);
  });

  test('floating with an open WO: projected from its due date, or from today when later', () => {
    const floating = rule({
      recurrence: 'floating',
      interval_unit: 'weeks',
      interval_count: 2,
      next_due_on: '2026-11-20',
    });
    expect(pmForecast(floating, '2026-11-16', '2026-12-31', '2026-11-20')).toEqual([
      { due_on: '2026-12-04', overdue: false, estimated: true },
      { due_on: '2026-12-18', overdue: false, estimated: true },
    ]);
    expect(pmForecast(floating, '2026-12-01', '2026-12-20', '2026-11-20')).toEqual([
      { due_on: '2026-12-15', overdue: false, estimated: true },
    ]);
  });
});

describe('meter PM (B-99)', () => {
  function meter(overrides: Partial<MeterGenerationInput> = {}): MeterGenerationInput {
    return {
      rule: { recurrence: 'fixed', meter_interval: 500, next_due_value: 1500 },
      value: 1320,
      has_open_wo: false,
      asset: { status: 'operational', archived: false },
      last_wo: null,
      ...overrides,
    };
  }

  test('what blocks generation', () => {
    expect(
      meterGeneration(meter({ asset: { status: 'decommissioned', archived: false } })),
    ).toEqual({ generate: false, reason: 'asset_inactive' });
    expect(meterGeneration(meter({ has_open_wo: true, value: 9999 }))).toEqual({
      generate: false,
      reason: 'open_wo',
    });
    expect(meterGeneration(meter({ value: null }))).toEqual({
      generate: false,
      reason: 'no_reading',
    });
  });

  test.each([
    // [value, result]
    [1499.999, { generate: false, reason: 'not_yet', next_due_value: 1500 }],
    [
      1500,
      { generate: true, due_value: 1500, skipped: [], skipped_count: 0, next_due_value: 2000 },
    ],
    [
      1999,
      { generate: true, due_value: 1500, skipped: [], skipped_count: 0, next_due_value: 2000 },
    ],
    [
      2000,
      { generate: true, due_value: 2000, skipped: [1500], skipped_count: 1, next_due_value: 2500 },
    ],
    [
      3100,
      {
        generate: true,
        due_value: 3000,
        skipped: [1500, 2000, 2500],
        skipped_count: 3,
        next_due_value: 3500,
      },
    ],
  ] as const)('fixed: meter at %s', (value, expected) => {
    expect(meterGeneration(meter({ value }))).toEqual(expected);
  });

  test('fixed: values advance in thousandths, without floating-point drift', () => {
    const result = meterGeneration(
      meter({
        rule: { recurrence: 'fixed', meter_interval: 0.1, next_due_value: 0.2 },
        value: 0.3,
      }),
    );
    expect(result).toEqual({
      generate: true,
      due_value: 0.3,
      skipped: [0.2],
      skipped_count: 1,
      next_due_value: 0.4,
    });
  });

  test('fixed: a huge jump lists at most METER_SKIPPED_LISTED skipped readings', () => {
    const result = meterGeneration(
      meter({ rule: { recurrence: 'fixed', meter_interval: 1, next_due_value: 1 }, value: 1000 }),
    );
    expect(result).toMatchObject({ generate: true, due_value: 1000, skipped_count: 999 });
    if (!result.generate) throw new Error('expected generation');
    expect(result.skipped).toHaveLength(METER_SKIPPED_LISTED);
    expect(result.skipped[0]).toBe(1);
  });

  describe('floating', () => {
    const floating = { recurrence: 'floating', meter_interval: 500, next_due_value: 1500 } as const;

    test('before any work: due at the first due reading', () => {
      expect(meterGeneration(meter({ rule: floating, value: 1400 }))).toEqual({
        generate: false,
        reason: 'not_yet',
        next_due_value: 1500,
      });
      expect(meterGeneration(meter({ rule: floating, value: 1730 }))).toEqual({
        generate: true,
        due_value: 1500,
        skipped: [],
        skipped_count: 0,
        next_due_value: 1500,
      });
    });

    test('after the work was closed: one interval after the meter reading at the close', () => {
      const lastWo = { due_value: 1500, closed_value: 1620 };
      expect(meterGeneration(meter({ rule: floating, value: 2000, last_wo: lastWo }))).toEqual({
        generate: false,
        reason: 'not_yet',
        next_due_value: 2120,
      });
      expect(meterGeneration(meter({ rule: floating, value: 2120, last_wo: lastWo }))).toEqual({
        generate: true,
        due_value: 2120,
        skipped: [],
        skipped_count: 0,
        next_due_value: 2120,
      });
    });

    test('no reading stored at the close: counts from the due reading', () => {
      expect(
        meterGeneration(
          meter({ rule: floating, value: 1900, last_wo: { due_value: 1500, closed_value: null } }),
        ),
      ).toEqual({ generate: false, reason: 'not_yet', next_due_value: 2000 });
    });

    test('a due reading set by a manager since wins (a replaced meter)', () => {
      const edited = { ...floating, next_due_value: 400 };
      expect(
        meterGeneration(
          meter({ rule: edited, value: 120, last_wo: { due_value: 1500, closed_value: 1620 } }),
        ),
      ).toEqual({ generate: false, reason: 'not_yet', next_due_value: 400 });
    });
  });

  test('meterDueKey: the due reading and the instant of generation', () => {
    const now = new Date('2026-12-18T09:30:00.000Z');
    expect(meterDueKey(1500, now)).toBe('m:1500@2026-12-18T09:30:00.000Z');
    expect(meterDueKey(0.1 + 0.2, now)).toBe('m:0.3@2026-12-18T09:30:00.000Z');
  });
});
