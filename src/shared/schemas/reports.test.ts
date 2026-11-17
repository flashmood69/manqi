import { expect, test } from 'vitest';
import {
  assetHistoryReportQuerySchema,
  backlogQuerySchema,
  mttrQuerySchema,
  pmTrendQuerySchema,
  REPORT_MAX_DAYS,
  workloadQuerySchema,
} from './reports.ts';

const ID = '019a8c7e-0000-7000-8000-0000000000a1';

test('report periods: from ≤ to, at most 366 days (B-73)', () => {
  expect(REPORT_MAX_DAYS).toBe(366);
  for (const schema of [pmTrendQuerySchema, workloadQuerySchema]) {
    expect(schema.parse({ from: '2026-01-01', to: '2026-12-31' })).toEqual({
      from: '2026-01-01',
      to: '2026-12-31',
    });
    expect(schema.safeParse({ from: '2026-01-01', to: '2027-01-01' }).success).toBe(true);
    expect(schema.safeParse({ from: '2026-01-01', to: '2027-01-02' }).success).toBe(false);
    const reversed = schema.safeParse({ from: '2026-11-30', to: '2026-11-01' });
    expect(reversed.error?.issues[0]?.path).toEqual(['to']);
    expect(schema.safeParse({ from: '2026-11-01' }).success).toBe(false);
  }
});

test('MTTR groups by asset unless asked for location', () => {
  const period = { from: '2026-11-01', to: '2026-11-30', site_id: ID };
  expect(mttrQuerySchema.parse(period).group).toBe('asset');
  expect(mttrQuerySchema.parse({ ...period, group: 'location' }).group).toBe('location');
  expect(mttrQuerySchema.safeParse({ ...period, group: 'site' }).success).toBe(false);
});

test('backlog paging defaults and limits', () => {
  expect(backlogQuerySchema.parse({})).toEqual({ limit: 50, offset: 0 });
  expect(backlogQuerySchema.safeParse({ limit: '201' }).success).toBe(false);
});

test('asset history: an asset, children off by default, an optional period', () => {
  expect(assetHistoryReportQuerySchema.parse({ asset_id: ID })).toEqual({
    asset_id: ID,
    include_children: false,
    limit: 50,
    offset: 0,
  });
  expect(
    assetHistoryReportQuerySchema.parse({
      asset_id: ID,
      include_children: 'true',
      from: '2026-11-01',
    }).include_children,
  ).toBe(true);
  expect(
    assetHistoryReportQuerySchema.safeParse({ asset_id: ID, from: '2026-11-30', to: '2026-11-01' })
      .success,
  ).toBe(false);
  expect(assetHistoryReportQuerySchema.safeParse({}).success).toBe(false);
});
