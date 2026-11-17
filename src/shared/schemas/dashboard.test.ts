import { expect, test } from 'vitest';
import { DASHBOARD_LIST_LIMIT, dashboardQuerySchema } from './dashboard.ts';

const SITE = '019a8c7e-0000-7000-8000-0000000000a1';

test('the dashboard takes an optional site id; the cards list 10 rows (B-72)', () => {
  expect(dashboardQuerySchema.parse({})).toEqual({});
  expect(dashboardQuerySchema.parse({ site_id: SITE })).toEqual({ site_id: SITE });
  expect(dashboardQuerySchema.safeParse({ site_id: 'nope' }).success).toBe(false);
  expect(DASHBOARD_LIST_LIMIT).toBe(10);
});
