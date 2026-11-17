import { describe, expect, test } from 'vitest';
import {
  addBacklogSummaries,
  BACKLOG_STATUSES,
  backlogAgeBand,
  backlogSummary,
  DEFAULT_PM_GRACE_DAYS,
  inPeriod,
  isBacklog,
  isOverdueOpen,
  type MttrEvent,
  mttrSummary,
  type PmComplianceInput,
  plannedShareSummary,
  pmComplianceStatus,
  pmComplianceSummary,
  pmDeadline,
  repairTime,
  siteDayStart,
  sitePeriod,
  wasPlannedBeforeStart,
  workloadSummary,
} from './kpi.ts';

function wo(overrides: Partial<PmComplianceInput> = {}): PmComplianceInput {
  return { status: 'completed', due_on: '2026-11-10', completed_on: null, ...overrides };
}

describe('PM compliance (B-18)', () => {
  test('the deadline is the due date plus the grace days (default 3)', () => {
    expect(DEFAULT_PM_GRACE_DAYS).toBe(3);
    expect(pmDeadline('2026-11-10', 3)).toBe('2026-11-13');
    expect(pmDeadline('2026-02-27', 3)).toBe('2026-03-02');
    expect(pmDeadline('2026-11-10', 0)).toBe('2026-11-10');
  });

  test('completed on or before the deadline is on time; after it, late', () => {
    const today = '2026-12-31';
    expect(pmComplianceStatus(wo({ completed_on: '2026-11-01' }), today, 3)).toBe('on_time');
    expect(pmComplianceStatus(wo({ completed_on: '2026-11-10' }), today, 3)).toBe('on_time');
    expect(pmComplianceStatus(wo({ completed_on: '2026-11-13' }), today, 3)).toBe('on_time');
    expect(pmComplianceStatus(wo({ completed_on: '2026-11-14' }), today, 3)).toBe('late');
    expect(pmComplianceStatus(wo({ completed_on: '2026-11-11' }), today, 0)).toBe('late');
  });

  test('the first completion counts: reopened or verified work keeps it', () => {
    const today = '2026-12-31';
    for (const status of ['in_progress', 'on_hold', 'verified'] as const) {
      expect(pmComplianceStatus(wo({ status, completed_on: '2026-11-12' }), today, 3), status).toBe(
        'on_time',
      );
    }
  });

  test('not completed: open until the deadline has passed, then late', () => {
    for (const status of ['open', 'in_progress', 'on_hold'] as const) {
      expect(pmComplianceStatus(wo({ status }), '2026-11-13', 3), status).toBe('open');
      expect(pmComplianceStatus(wo({ status }), '2026-11-14', 3), status).toBe('late');
    }
  });

  test('cancelled work is its own population, whatever happened before', () => {
    expect(pmComplianceStatus(wo({ status: 'cancelled' }), '2026-12-31', 3)).toBe('cancelled');
    expect(
      pmComplianceStatus(wo({ status: 'cancelled', completed_on: '2026-11-10' }), '2026-12-31', 3),
    ).toBe('cancelled');
  });

  test('summary: due excludes cancelled; rate is on time over due', () => {
    expect(
      pmComplianceSummary(['on_time', 'on_time', 'on_time', 'late', 'open', 'cancelled']),
    ).toEqual({ due: 5, on_time: 3, late: 1, open: 1, cancelled: 1, rate: 0.6 });
    expect(pmComplianceSummary([])).toEqual({
      due: 0,
      on_time: 0,
      late: 0,
      open: 0,
      cancelled: 0,
      rate: null,
    });
    expect(pmComplianceSummary(['cancelled'])).toMatchObject({ due: 0, rate: null });
  });
});

describe('site days as instants', () => {
  test('a site day starts at local midnight', () => {
    // Rome is UTC+1 in winter, UTC+2 in summer.
    expect(siteDayStart('2026-11-17', 'Europe/Rome').toISOString()).toBe(
      '2026-11-16T23:00:00.000Z',
    );
    expect(siteDayStart('2026-07-01', 'Europe/Rome').toISOString()).toBe(
      '2026-06-30T22:00:00.000Z',
    );
    // Auckland is UTC+13 in its summer.
    expect(siteDayStart('2026-11-18', 'Pacific/Auckland').toISOString()).toBe(
      '2026-11-17T11:00:00.000Z',
    );
    expect(siteDayStart('2026-11-17', 'UTC').toISOString()).toBe('2026-11-17T00:00:00.000Z');
    expect(siteDayStart('2026-11-17', 'America/New_York').toISOString()).toBe(
      '2026-11-17T05:00:00.000Z',
    );
  });

  test('DST days: the change at 02:00 does not move midnight; a skipped midnight starts at 01:00', () => {
    // Rome moves to summer time on 29 March 2026 at 02:00: the day still starts at 00:00 (UTC+1).
    expect(siteDayStart('2026-03-29', 'Europe/Rome').toISOString()).toBe(
      '2026-03-28T23:00:00.000Z',
    );
    expect(siteDayStart('2026-03-30', 'Europe/Rome').toISOString()).toBe(
      '2026-03-29T22:00:00.000Z',
    );
    // Santiago skips 00:00–01:00 on 6 September 2026 (UTC−4 → UTC−3): the day starts at 01:00
    // local, 04:00 UTC.
    expect(siteDayStart('2026-09-06', 'America/Santiago').toISOString()).toBe(
      '2026-09-06T04:00:00.000Z',
    );
  });

  test('a period of site days: from its first day’s start to the day after its last', () => {
    expect(sitePeriod('2026-11-01', '2026-11-30', 'Europe/Rome')).toEqual({
      from: '2026-10-31T23:00:00.000Z',
      to: '2026-11-30T23:00:00.000Z',
    });
  });
});

describe('in period', () => {
  test('from is included, to is excluded', () => {
    const period = { from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z' };
    expect(inPeriod('2026-11-01T00:00:00Z', period)).toBe(true);
    expect(inPeriod('2026-11-30T23:59:59.999Z', period)).toBe(true);
    expect(inPeriod('2026-12-01T00:00:00Z', period)).toBe(false);
    expect(inPeriod('2026-10-31T23:59:59.999Z', period)).toBe(false);
    // Offsets are compared as instants, not as text.
    expect(inPeriod('2026-12-01T00:30:00+01:00', period)).toBe(true);
  });
});

function ev(to_status: MttrEvent['to_status'], dayTime: string): MttrEvent {
  return { to_status, occurred_at: `2026-11-${dayTime}:00Z` };
}

describe('MTTR (B-18, B-71)', () => {
  test('straight repair: completion minus first start', () => {
    // 10th 08:00 start → 10th 10:30 complete = 150 min.
    expect(repairTime([ev('in_progress', '10T08:00'), ev('completed', '10T10:30')])).toEqual({
      minutes: 150,
      completed_at: '2026-11-10T10:30:00Z',
    });
  });

  test('time on hold is left out, several holds included', () => {
    // 08:00–09:00 work (60), hold to 13:00, 13:00–13:45 work (45), hold to 15:00,
    // 15:00–15:15 work (15): 120 min; the 6 h of holds do not count.
    const events = [
      ev('in_progress', '10T08:00'),
      ev('on_hold', '10T09:00'),
      ev('in_progress', '10T13:00'),
      ev('on_hold', '10T13:45'),
      ev('in_progress', '10T15:00'),
      ev('completed', '10T15:15'),
    ];
    expect(repairTime(events)?.minutes).toBe(120);
  });

  test('after a reopen: the latest completion, without the time spent completed', () => {
    // 08:00–10:00 (120), completed until the reopen at 14:00 (not counted), 14:00–14:30 (30),
    // completed again at 14:30, verified next day: 150 min at the latest completion.
    const events = [
      ev('in_progress', '10T08:00'),
      ev('completed', '10T10:00'),
      ev('in_progress', '10T14:00'),
      ev('completed', '10T14:30'),
      ev('verified', '11T09:00'),
    ];
    expect(repairTime(events)).toEqual({ minutes: 150, completed_at: '2026-11-10T14:30:00Z' });
  });

  test('events are taken in time order, whatever order they arrive in', () => {
    const events = [ev('completed', '10T10:30'), ev('in_progress', '10T08:00')];
    expect(repairTime(events)?.minutes).toBe(150);
  });

  test('no repair time while the work order is not completed', () => {
    expect(repairTime([])).toBeNull();
    expect(repairTime([ev('in_progress', '10T08:00')])).toBeNull();
    expect(repairTime([ev('in_progress', '10T08:00'), ev('on_hold', '10T09:00')])).toBeNull();
    // Reopened and not completed again.
    expect(
      repairTime([
        ev('in_progress', '10T08:00'),
        ev('completed', '10T09:00'),
        ev('in_progress', '10T10:00'),
      ]),
    ).toBeNull();
    expect(repairTime([ev('cancelled', '10T08:00')])).toBeNull();
  });

  test('a completion without any start counts as zero minutes', () => {
    expect(repairTime([ev('completed', '10T08:00')])?.minutes).toBe(0);
  });

  test('summary: count, mean and median', () => {
    // Odd count: mean (30+60+150)/3 = 80, median 60.
    expect(mttrSummary([150, 30, 60])).toEqual({ count: 3, mean_minutes: 80, median_minutes: 60 });
    // Even count: mean (10+20+40+90)/4 = 40, median (20+40)/2 = 30.
    expect(mttrSummary([90, 10, 40, 20])).toEqual({
      count: 4,
      mean_minutes: 40,
      median_minutes: 30,
    });
    expect(mttrSummary([])).toEqual({ count: 0, mean_minutes: null, median_minutes: null });
  });
});

describe('open backlog (B-18, B-71)', () => {
  test('age bands in site days since creation: 0–7, 8–30, 31–90, over 90', () => {
    const today = '2026-11-17';
    expect(backlogAgeBand('2026-11-17', today)).toBe('0_7');
    expect(backlogAgeBand('2026-11-10', today)).toBe('0_7'); // 7 days
    expect(backlogAgeBand('2026-11-09', today)).toBe('8_30'); // 8 days
    expect(backlogAgeBand('2026-10-18', today)).toBe('8_30'); // 30 days
    expect(backlogAgeBand('2026-10-17', today)).toBe('31_90'); // 31 days
    expect(backlogAgeBand('2026-08-19', today)).toBe('31_90'); // 90 days
    expect(backlogAgeBand('2026-08-18', today)).toBe('over_90'); // 91 days
    // Across a leap day: 2028-02-28 → 2028-03-07 is 8 days.
    expect(backlogAgeBand('2028-02-28', '2028-03-07')).toBe('8_30');
    // Created "after" today (clock skew between sites) is still new work.
    expect(backlogAgeBand('2026-11-18', today)).toBe('0_7');
  });

  test('isBacklog: open, in progress and on hold only', () => {
    expect(BACKLOG_STATUSES).toEqual(['open', 'in_progress', 'on_hold']);
    expect(isBacklog('open')).toBe(true);
    expect(isBacklog('in_progress')).toBe(true);
    expect(isBacklog('on_hold')).toBe(true);
    for (const status of ['completed', 'verified', 'cancelled'] as const) {
      expect(isBacklog(status)).toBe(false);
    }
  });

  test('summary by priority and age band; closed work is ignored', () => {
    const summary = backlogSummary(
      [
        { status: 'open', priority: 'critical', created_on: '2026-11-16' }, // critical, 0_7
        { status: 'on_hold', priority: 'critical', created_on: '2026-09-01' }, // critical, 31_90
        { status: 'in_progress', priority: 'medium', created_on: '2026-11-01' }, // medium, 8_30
        { status: 'open', priority: 'medium', created_on: '2026-11-02' }, // medium, 8_30
        { status: 'open', priority: 'low', created_on: '2025-01-01' }, // low, over_90
        { status: 'completed', priority: 'high', created_on: '2026-11-16' }, // ignored
        { status: 'cancelled', priority: 'low', created_on: '2026-11-16' }, // ignored
      ],
      '2026-11-17',
    );
    expect(summary.total).toBe(5);
    expect(summary.by_priority).toEqual({ critical: 2, high: 0, medium: 2, low: 1 });
    expect(summary.by_band).toEqual({ '0_7': 1, '8_30': 2, '31_90': 1, over_90: 1 });
    expect(summary.cells.critical).toEqual({ '0_7': 1, '8_30': 0, '31_90': 1, over_90: 0 });
    expect(summary.cells.medium).toEqual({ '0_7': 0, '8_30': 2, '31_90': 0, over_90: 0 });
    expect(summary.cells.high).toEqual({ '0_7': 0, '8_30': 0, '31_90': 0, over_90: 0 });
    expect(summary.cells.low).toEqual({ '0_7': 0, '8_30': 0, '31_90': 0, over_90: 1 });
  });

  test('summaries add up, cell by cell', () => {
    const today = '2026-11-17';
    const a = backlogSummary(
      [
        { status: 'open', priority: 'high', created_on: '2026-11-16' },
        { status: 'open', priority: 'low', created_on: '2026-01-01' },
      ],
      today,
    );
    const b = backlogSummary(
      [{ status: 'on_hold', priority: 'high', created_on: '2026-11-01' }],
      today,
    );
    const sum = addBacklogSummaries([a, b]);
    expect(sum.total).toBe(3);
    expect(sum.by_priority).toEqual({ critical: 0, high: 2, medium: 0, low: 1 });
    expect(sum.by_band).toEqual({ '0_7': 1, '8_30': 1, '31_90': 0, over_90: 1 });
    expect(sum.cells.high).toEqual({ '0_7': 1, '8_30': 1, '31_90': 0, over_90: 0 });
    expect(addBacklogSummaries([])).toEqual(backlogSummary([], today));
  });

  test('empty backlog', () => {
    const summary = backlogSummary([], '2026-11-17');
    expect(summary.total).toBe(0);
    expect(summary.by_band).toEqual({ '0_7': 0, '8_30': 0, '31_90': 0, over_90: 0 });
  });
});

describe('technician workload (B-18, B-71)', () => {
  test('overdue open: still in the backlog and due before today', () => {
    const today = '2026-11-17';
    expect(isOverdueOpen({ status: 'open', due_on: '2026-11-16' }, today)).toBe(true);
    expect(isOverdueOpen({ status: 'on_hold', due_on: '2026-10-01' }, today)).toBe(true);
    expect(isOverdueOpen({ status: 'in_progress', due_on: '2026-11-17' }, today)).toBe(false);
    expect(isOverdueOpen({ status: 'open', due_on: null }, today)).toBe(false);
    expect(isOverdueOpen({ status: 'completed', due_on: '2026-11-01' }, today)).toBe(false);
  });

  test('per technician: assigned, completed, labor minutes and overdue open', () => {
    const rows = workloadSummary({
      technician_ids: ['tom', 'ann', 'zoe'],
      period: { from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z' },
      today: '2026-11-17',
      assignments: [
        { user_id: 'tom', wo_id: 'w1', at: '2026-11-02T08:00:00Z' },
        { user_id: 'tom', wo_id: 'w2', at: '2026-11-03T08:00:00Z' },
        { user_id: 'tom', wo_id: 'w1', at: '2026-11-04T08:00:00Z' }, // w1 again: counted once
        { user_id: 'tom', wo_id: 'w9', at: '2026-10-31T23:59:59Z' }, // before the period
        { user_id: 'ann', wo_id: 'w3', at: '2026-11-30T23:00:00Z' },
        { user_id: 'mia', wo_id: 'w4', at: '2026-11-05T08:00:00Z' }, // not a technician
      ],
      completions: [
        { user_id: 'tom', wo_id: 'w1', at: '2026-11-05T08:00:00Z' },
        { user_id: 'tom', wo_id: 'w1', at: '2026-11-06T08:00:00Z' }, // again after a reopen
        { user_id: 'ann', wo_id: 'w3', at: '2026-12-01T00:00:00Z' }, // after the period
      ],
      labor: [
        { user_id: 'tom', minutes: 45, at: '2026-11-05T07:00:00Z' },
        { user_id: 'tom', minutes: 30, at: '2026-11-06T07:00:00Z' },
        { user_id: 'tom', minutes: 600, at: '2026-10-15T07:00:00Z' }, // before the period
        { user_id: 'ann', minutes: 20, at: '2026-11-30T12:00:00Z' },
        { user_id: 'mia', minutes: 60, at: '2026-11-05T07:00:00Z' }, // not a technician
      ],
      open_work: [
        { assignee_id: 'tom', status: 'open', due_on: '2026-11-10' }, // overdue
        { assignee_id: 'tom', status: 'in_progress', due_on: '2026-11-17' }, // due today
        { assignee_id: 'ann', status: 'on_hold', due_on: '2026-11-01' }, // overdue
        { assignee_id: 'ann', status: 'completed', due_on: '2026-11-01' }, // closed
        { assignee_id: null, status: 'open', due_on: '2026-11-01' }, // unassigned
        { assignee_id: 'mia', status: 'open', due_on: '2026-11-01' }, // not a technician
      ],
    });
    expect(rows).toEqual([
      { user_id: 'tom', assigned: 2, completed: 1, labor_minutes: 75, overdue_open: 1 },
      { user_id: 'ann', assigned: 1, completed: 0, labor_minutes: 20, overdue_open: 1 },
      { user_id: 'zoe', assigned: 0, completed: 0, labor_minutes: 0, overdue_open: 0 },
    ]);
  });
});

describe('planned work share (B-18, B-71)', () => {
  test('planned when planned_start_on was set before work first started', () => {
    const started = '2026-11-10T08:00:00Z';
    expect(wasPlannedBeforeStart('2026-11-09T15:00:00Z', started)).toBe(true);
    expect(wasPlannedBeforeStart('2026-11-10T08:00:00Z', started)).toBe(false);
    expect(wasPlannedBeforeStart('2026-11-10T09:00:00Z', started)).toBe(false);
    expect(wasPlannedBeforeStart(null, started)).toBe(false);
  });

  test('summary: planned over started', () => {
    // 3 of 4 planned = 0.75.
    expect(plannedShareSummary([true, false, true, true])).toEqual({
      started: 4,
      planned: 3,
      share: 0.75,
    });
    expect(plannedShareSummary([])).toEqual({ started: 0, planned: 0, share: null });
  });
});
