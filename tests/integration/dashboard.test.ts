// Operations dashboard (PRD RPT-01, DECISIONS B-18, B-72): open work by priority and age band,
// overdue PM work and asset health of the user's sites, reconciled against a hand-counted
// fixture, with each site's own today.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Dashboard } from '../../src/shared/schemas/dashboard.ts';
import { insertAsset, insertSite, insertWorkOrder } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

// 20:00 UTC: 21:00 on 17 Nov in Rome, already 09:00 on 18 Nov in Auckland.
const NOW = new Date('2026-11-17T20:00:00.000Z');

let t: TestApp;
let siteA: { id: string };
let siteB: { id: string };
let siteC: { id: string };
let manager: SignedIn;
let technician: SignedIn;
let admin: SignedIn;
let requester: SignedIn;
const ids: Record<string, string> = {};
let numberW5 = 0;

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db, { time_zone: 'Europe/Rome' });
  siteB = await insertSite(t.db, { time_zone: 'Pacific/Auckland' });
  siteC = await insertSite(t.db, { time_zone: 'Europe/Rome' });
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  admin = await signedIn(t.db, 'admin');
  requester = await signedIn(t.db, 'requester', [siteA.id]);

  // Site A (Rome, today 2026-11-17).
  const a1 = await insertAsset(t.db, { site_id: siteA.id, status: 'operational' });
  const a2 = await insertAsset(t.db, { site_id: siteA.id, status: 'degraded' });
  const a3 = await insertAsset(t.db, { site_id: siteA.id, status: 'down' });
  const a4 = await insertAsset(t.db, {
    site_id: siteA.id,
    status: 'down',
    archived_at: new Date('2026-11-01T00:00:00Z'),
  });
  const a5 = await insertAsset(t.db, { site_id: siteA.id, status: 'operational' });
  Object.assign(ids, { a1: a1.id, a3code: a3.code, a1code: a1.code, a5: a5.id, a5code: a5.code });
  const wo = (values: Omit<Parameters<typeof insertWorkOrder>[1], 'site_id'>) =>
    insertWorkOrder(t.db, { ...values, site_id: siteA.id });
  const at = (iso: string) => new Date(iso);
  // w1: critical, 2 days old (0–7), on A1.
  await wo({ asset_id: a1.id, priority: 'critical', created_at: at('2026-11-15T10:00:00Z') });
  // w2: high, on hold, 47 days old (31–90), on A1.
  await wo({
    asset_id: a1.id,
    priority: 'high',
    status: 'on_hold',
    hold_reason: 'parts',
    created_at: at('2026-10-01T10:00:00Z'),
  });
  // w3: medium, in progress, 12 days (8–30), on A2.
  await wo({
    asset_id: a2.id,
    priority: 'medium',
    status: 'in_progress',
    created_at: at('2026-11-05T10:00:00Z'),
  });
  // w4: completed Critical: neither backlog nor at risk.
  await wo({ asset_id: a2.id, priority: 'critical', status: 'completed' });
  // w5: PM, low, due 10 Nov: overdue; 16 days (8–30), on A3.
  const w5 = await wo({
    asset_id: a3.id,
    kind: 'preventive',
    priority: 'low',
    due_on: '2026-11-10',
    created_at: at('2026-11-01T10:00:00Z'),
  });
  numberW5 = w5.number;
  ids.w5 = w5.id;
  // w6: PM due today: not overdue. Created 23:30 UTC on the 16th = 00:30 on the 17th in Rome:
  // 0 days old.
  await wo({
    kind: 'preventive',
    priority: 'medium',
    due_on: '2026-11-17',
    created_at: at('2026-11-16T23:30:00Z'),
  });
  // w7: cancelled PM, long past due: not overdue.
  await wo({ kind: 'preventive', status: 'cancelled', due_on: '2026-11-01' });
  // w8: high, 200 days (over 90), on the archived A4: in the backlog, not in asset health.
  await wo({ asset_id: a4.id, priority: 'high', created_at: at('2026-05-01T10:00:00Z') });
  // w9, w10: high, today (0–7), on A5.
  await wo({ asset_id: a5.id, priority: 'high', created_at: at('2026-11-17T08:00:00Z') });
  await wo({ asset_id: a5.id, priority: 'high', created_at: at('2026-11-17T09:00:00Z') });

  // Site B (Auckland, today 2026-11-18): PM due 17 Nov is overdue there.
  await insertWorkOrder(t.db, {
    site_id: siteB.id,
    kind: 'preventive',
    due_on: '2026-11-17',
    created_at: at('2026-11-10T00:00:00Z'),
  });

  // Site C: 12 overdue PM work orders, for the list limit.
  for (let day = 1; day <= 12; day++) {
    await insertWorkOrder(t.db, {
      site_id: siteC.id,
      kind: 'preventive',
      due_on: `2026-10-${String(13 - day).padStart(2, '0')}`,
    });
  }
});
afterAll(() => t.close());

function get(url: string, who: SignedIn | null) {
  return t.app.inject({ method: 'GET', url, headers: who ? who.headers : SAME_ORIGIN });
}

async function dashboard(who: SignedIn, query = ''): Promise<Dashboard> {
  const res = await get(`/api/v1/dashboard${query}`, who);
  expect(res.statusCode).toBe(200);
  return res.json();
}

describe('GET /api/v1/dashboard', () => {
  test('reconciles with the hand-counted fixture of the manager’s site', async () => {
    const d = await dashboard(manager);

    // Backlog: w1, w2, w3, w5, w6, w8, w9, w10.
    expect(d.open_work.total).toBe(8);
    expect(d.open_work.by_priority).toEqual({ critical: 1, high: 4, medium: 2, low: 1 });
    expect(d.open_work.by_band).toEqual({ '0_7': 4, '8_30': 2, '31_90': 1, over_90: 1 });
    expect(d.open_work.cells.high).toEqual({ '0_7': 2, '8_30': 0, '31_90': 1, over_90: 1 });
    expect(d.open_work.cells.medium).toEqual({ '0_7': 1, '8_30': 1, '31_90': 0, over_90: 0 });

    // Overdue PM: w5 only.
    expect(d.overdue_pm.total).toBe(1);
    expect(d.overdue_pm.items).toEqual([
      expect.objectContaining({
        id: ids.w5,
        number: numberW5,
        site_id: siteA.id,
        due_on: '2026-11-10',
        priority: 'low',
        status: 'open',
        asset_code: ids.a3code,
      }),
    ]);

    // Asset health: archived A4 left out; A1 (1 Critical, 1 High) before A5 (2 High).
    expect(d.asset_health.by_status).toEqual({
      operational: 2,
      degraded: 1,
      down: 1,
      decommissioned: 0,
    });
    expect(d.asset_health.at_risk_total).toBe(2);
    expect(d.asset_health.at_risk).toEqual([
      expect.objectContaining({ id: ids.a1, critical: 1, high: 1 }),
      expect.objectContaining({ id: ids.a5, critical: 0, high: 2 }),
    ]);
    expect(d.alerts).toEqual({ unacknowledged: 0, active: 0, items: [] });
  });

  test('technicians get the same site dashboard', async () => {
    expect(await dashboard(technician)).toEqual(await dashboard(manager));
  });

  test('each site counts with its own today', async () => {
    const d = await dashboard(admin, `?site_id=${siteB.id}`);
    expect(d.overdue_pm.total).toBe(1);
    expect(d.open_work.total).toBe(1);
    expect(d.open_work.by_band['8_30']).toBe(1); // 10 → 18 Nov in Auckland: 8 days
  });

  test('the site filter narrows an admin’s dashboard to one site', async () => {
    expect(await dashboard(admin, `?site_id=${siteA.id}`)).toEqual(await dashboard(manager));
  });

  test('lists at most 10 rows, most overdue first, and counts them all', async () => {
    const d = await dashboard(admin, `?site_id=${siteC.id}`);
    expect(d.overdue_pm.total).toBe(12);
    expect(d.overdue_pm.items.map((i) => i.due_on)).toEqual(
      Array.from({ length: 10 }, (_, i) => `2026-10-${String(i + 1).padStart(2, '0')}`),
    );
  });

  test('a site the user does not have shows nothing', async () => {
    const d = await dashboard(manager, `?site_id=${siteB.id}`);
    expect(d.open_work.total).toBe(0);
    expect(d.overdue_pm).toEqual({ total: 0, items: [] });
    expect(d.asset_health).toEqual({
      by_status: { operational: 0, degraded: 0, down: 0, decommissioned: 0 },
      at_risk_total: 0,
      at_risk: [],
    });
  });

  test('requesters and anonymous callers are refused; a bad site id is a validation error', async () => {
    expect((await get('/api/v1/dashboard', requester)).statusCode).toBe(403);
    expect((await get('/api/v1/dashboard', null)).statusCode).toBe(401);
    expect((await get('/api/v1/dashboard?site_id=nope', manager)).statusCode).toBe(400);
  });
});
