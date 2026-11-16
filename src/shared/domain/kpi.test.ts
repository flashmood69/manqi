import { describe, expect, test } from 'vitest';
import {
  DEFAULT_PM_GRACE_DAYS,
  type PmComplianceInput,
  pmComplianceStatus,
  pmComplianceSummary,
  pmDeadline,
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
