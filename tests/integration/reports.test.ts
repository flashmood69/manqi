// Report pages (PRD RPT-02–04, AST-05; DECISIONS B-18, B-71, B-73): PM compliance trend, MTTR by
// asset and location, technician workload, backlog aging and the asset-history report, each
// reconciled against a hand-counted fixture in its own site (Europe/Rome, UTC+1 in November).

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import type {
  AssetHistoryReport,
  BacklogReport,
  MttrReport,
  PmTrendReport,
  WorkloadReport,
} from '../../src/shared/schemas/reports.ts';
import {
  insertAsset,
  insertAuditEvent,
  insertSite,
  insertUser,
  insertUserSite,
  insertWoEvent,
  insertWorkOrder,
} from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

let clock = new Date('2026-12-02T10:00:00.000Z');
let t: TestApp;
let siteA: { id: string }; // MTTR and PM trend
let siteW: { id: string }; // workload
let siteK: { id: string }; // backlog
let siteH: { id: string }; // asset history
let manager: SignedIn; // sites A, K, H
let managerW: SignedIn; // site W only
let admin: SignedIn;
let tom: SignedIn;
let ann: SignedIn;
let requester: SignedIn;

const NOVEMBER = 'from=2026-11-01&to=2026-11-30';
const at = (iso: string) => new Date(iso);

beforeAll(async () => {
  t = await createTestApp({ now: () => clock });
  siteA = await insertSite(t.db, { time_zone: 'Europe/Rome' });
  siteW = await insertSite(t.db, { time_zone: 'Europe/Rome' });
  siteK = await insertSite(t.db, { time_zone: 'Europe/Rome' });
  siteH = await insertSite(t.db, { time_zone: 'Europe/Rome' });
  manager = await signedIn(t.db, 'manager', [siteA.id, siteK.id, siteH.id], {
    name: 'Mia Manager',
  });
  managerW = await signedIn(t.db, 'manager', [siteW.id]);
  admin = await signedIn(t.db, 'admin');
  tom = await signedIn(t.db, 'technician', [siteW.id], { name: 'Tom Tech' });
  ann = await signedIn(t.db, 'technician', [siteW.id], { name: 'Ann Tech' });
  requester = await signedIn(t.db, 'requester', [siteA.id]);
});
afterAll(() => t.close());

function get(url: string, who: SignedIn | null) {
  return t.app.inject({ method: 'GET', url, headers: who ? who.headers : SAME_ORIGIN });
}

async function report<T>(url: string, who: SignedIn): Promise<T> {
  const res = await get(url, who);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

/** Status changes of a work order, by `who`, at the given UTC instants. */
async function timeline(woId: string, userId: string, changes: [string, string][]) {
  for (const [to_status, iso] of changes) {
    await insertWoEvent(t.db, {
      wo_id: woId,
      user_id: userId,
      event_type: 'status_change',
      from_status: 'open',
      to_status: to_status as 'completed',
      hold_reason: to_status === 'on_hold' ? 'parts' : null,
      body: null,
      occurred_at: at(iso),
    });
  }
}

describe('GET /api/v1/reports/mttr', () => {
  const codes: Record<string, string> = {};

  beforeAll(async () => {
    const who = manager.user.id;
    const l1 = await insertAsset(t.db, { site_id: siteA.id, kind: 'location' });
    const e1 = await insertAsset(t.db, { site_id: siteA.id, parent_id: l1.id });
    const c1 = await insertAsset(t.db, { site_id: siteA.id, kind: 'component', parent_id: e1.id });
    const e2 = await insertAsset(t.db, { site_id: siteA.id });
    Object.assign(codes, { l1: l1.code, e1: e1.code, c1: c1.code, e2: e2.code });
    const wo = (values: Parameters<typeof insertWorkOrder>[1]) => insertWorkOrder(t.db, values);
    const site = { site_id: siteA.id };

    // m1 on E1: 08:00–10:00 = 120 min.
    const m1 = await wo({ ...site, asset_id: e1.id, status: 'completed' });
    await timeline(m1.id, who, [
      ['in_progress', '2026-11-10T08:00:00Z'],
      ['completed', '2026-11-10T10:00:00Z'],
    ]);
    // m2 on C1: 08:00–09:00, hold to 12:00, 12:00–12:30 = 90 min; verified later.
    const m2 = await wo({ ...site, asset_id: c1.id, status: 'verified' });
    await timeline(m2.id, who, [
      ['in_progress', '2026-11-12T08:00:00Z'],
      ['on_hold', '2026-11-12T09:00:00Z'],
      ['in_progress', '2026-11-12T12:00:00Z'],
      ['completed', '2026-11-12T12:30:00Z'],
      ['verified', '2026-11-13T09:00:00Z'],
    ]);
    // m3 on E2 (no location above it): 30 min.
    const m3 = await wo({ ...site, asset_id: e2.id, status: 'completed' });
    await timeline(m3.id, who, [
      ['in_progress', '2026-11-15T08:00:00Z'],
      ['completed', '2026-11-15T08:30:00Z'],
    ]);
    // m4 on E1: completed 31 Oct 23:30 UTC = 1 Nov 00:30 in Rome: in the period; 60 min.
    const m4 = await wo({ ...site, asset_id: e1.id, status: 'completed' });
    await timeline(m4.id, who, [
      ['in_progress', '2026-10-31T22:30:00Z'],
      ['completed', '2026-10-31T23:30:00Z'],
    ]);
    // m5 on E1: completed 30 Nov 23:30 UTC = 1 Dec in Rome: after the period.
    const m5 = await wo({ ...site, asset_id: e1.id, status: 'completed' });
    await timeline(m5.id, who, [
      ['in_progress', '2026-11-30T20:00:00Z'],
      ['completed', '2026-11-30T23:30:00Z'],
    ]);
    // m6: preventive work is not repair.
    const m6 = await wo({ ...site, asset_id: e1.id, kind: 'preventive', status: 'completed' });
    await timeline(m6.id, who, [
      ['in_progress', '2026-11-20T08:00:00Z'],
      ['completed', '2026-11-20T09:00:00Z'],
    ]);
    // m7 without an asset: 45 min.
    const m7 = await wo({ ...site, status: 'completed' });
    await timeline(m7.id, who, [
      ['in_progress', '2026-11-20T08:00:00Z'],
      ['completed', '2026-11-20T08:45:00Z'],
    ]);
    // m8 on E1: completed, then reopened and still in progress: not counted.
    const m8 = await wo({ ...site, asset_id: e1.id, status: 'in_progress' });
    await timeline(m8.id, who, [
      ['in_progress', '2026-11-05T08:00:00Z'],
      ['completed', '2026-11-05T09:00:00Z'],
      ['in_progress', '2026-11-06T08:00:00Z'],
    ]);
  });

  test('by asset: E1 (120, 60), C1 (90), E2 (30), no asset (45)', async () => {
    const r = await report<MttrReport>(
      `/api/v1/reports/mttr?${NOVEMBER}&site_id=${siteA.id}`,
      manager,
    );
    // All five: mean (120+60+90+30+45)/5 = 69, median 60.
    expect(r.totals).toEqual({ count: 5, mean_minutes: 69, median_minutes: 60 });
    expect(r.group).toBe('asset');
    expect(r.rows[0]).toMatchObject({
      asset_code: codes.e1,
      count: 2,
      mean_minutes: 90,
      median_minutes: 90,
    });
    expect(r.rows.slice(1, 3)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ asset_code: codes.c1, count: 1, mean_minutes: 90 }),
        expect.objectContaining({ asset_code: codes.e2, count: 1, mean_minutes: 30 }),
      ]),
    );
    // Work without an asset comes last.
    expect(r.rows[3]).toMatchObject({ asset_id: null, count: 1, mean_minutes: 45 });
    expect(r.rows).toHaveLength(4);
  });

  test('by location: L1 holds E1 and C1; E2 and work without an asset have no location', async () => {
    const r = await report<MttrReport>(
      `/api/v1/reports/mttr?${NOVEMBER}&site_id=${siteA.id}&group=location`,
      manager,
    );
    expect(r.rows).toEqual([
      expect.objectContaining({
        asset_code: codes.l1,
        asset_kind: 'location',
        count: 3,
        mean_minutes: 90,
        median_minutes: 90,
      }),
      expect.objectContaining({ asset_id: null, count: 2, mean_minutes: 37.5 }),
    ]);
  });

  test('other sites and periods', async () => {
    // Without the filter the manager sees all their sites: the same work here.
    const all = await report<MttrReport>(`/api/v1/reports/mttr?${NOVEMBER}`, manager);
    expect(all.totals.count).toBe(5);
    const foreign = await report<MttrReport>(
      `/api/v1/reports/mttr?${NOVEMBER}&site_id=${siteW.id}`,
      manager,
    );
    expect(foreign).toMatchObject({ rows: [], totals: { count: 0, mean_minutes: null } });
    // October in Rome: only m4 is not there (1 Nov local), so nothing.
    const october = await report<MttrReport>(
      `/api/v1/reports/mttr?from=2026-10-01&to=2026-10-31&site_id=${siteA.id}`,
      manager,
    );
    expect(october.totals.count).toBe(0);
  });

  test('validation and permissions', async () => {
    expect((await get(`/api/v1/reports/mttr?${NOVEMBER}`, tom)).statusCode).toBe(403);
    expect((await get(`/api/v1/reports/mttr?${NOVEMBER}`, requester)).statusCode).toBe(403);
    expect(
      (await get('/api/v1/reports/mttr?from=2026-11-30&to=2026-11-01', manager)).statusCode,
    ).toBe(400);
    expect(
      (await get('/api/v1/reports/mttr?from=2025-01-01&to=2026-11-01', manager)).statusCode,
    ).toBe(400);
    expect((await get(`/api/v1/reports/mttr?${NOVEMBER}&group=site`, manager)).statusCode).toBe(
      400,
    );
  });
});

describe('GET /api/v1/reports/pm-compliance-trend', () => {
  beforeAll(async () => {
    const who = manager.user.id;
    const pm = (values: Parameters<typeof insertWorkOrder>[1]) =>
      insertWorkOrder(t.db, { kind: 'preventive', ...values });
    // October: due 15th, completed 16th: on time.
    const p1 = await pm({ site_id: siteA.id, due_on: '2026-10-15', status: 'completed' });
    await timeline(p1.id, who, [['completed', '2026-10-16T10:00:00Z']]);
    // November: due 5th, completed 20th: late.
    const p2 = await pm({ site_id: siteA.id, due_on: '2026-11-05', status: 'completed' });
    await timeline(p2.id, who, [['completed', '2026-11-20T10:00:00Z']]);
    // November: due 20th, still open on 2 Dec (deadline 23rd passed): late.
    await pm({ site_id: siteA.id, due_on: '2026-11-20' });
    // November: cancelled, shown apart.
    await pm({ site_id: siteA.id, due_on: '2026-11-25', status: 'cancelled' });
  });

  test('per month by due date; totals match /pm-compliance', async () => {
    const period = `from=2026-10-01&to=2026-11-30&site_id=${siteA.id}`;
    const r = await report<PmTrendReport>(`/api/v1/reports/pm-compliance-trend?${period}`, manager);
    expect(r.grace_days).toBe(3);
    expect(r.months).toEqual([
      { month: '2026-10', due: 1, on_time: 1, late: 0, open: 0, cancelled: 0, rate: 1 },
      { month: '2026-11', due: 2, on_time: 0, late: 2, open: 0, cancelled: 1, rate: 0 },
    ]);
    expect(r.totals).toEqual({ due: 3, on_time: 1, late: 2, open: 0, cancelled: 1, rate: 1 / 3 });
    const compliance = await report<{ totals: unknown }>(
      `/api/v1/pm-compliance?${period}`,
      manager,
    );
    expect(compliance.totals).toEqual(r.totals);
  });

  test('empty months are listed; technicians are refused', async () => {
    const r = await report<PmTrendReport>(
      `/api/v1/reports/pm-compliance-trend?from=2026-08-20&to=2026-09-10&site_id=${siteA.id}`,
      manager,
    );
    expect(r.months.map((m) => [m.month, m.due, m.rate])).toEqual([
      ['2026-08', 0, null],
      ['2026-09', 0, null],
    ]);
    expect((await get(`/api/v1/reports/pm-compliance-trend?${NOVEMBER}`, tom)).statusCode).toBe(
      403,
    );
  });
});

describe('GET /api/v1/reports/workload', () => {
  let w3: string;

  beforeAll(async () => {
    const call = async (method: 'POST' | 'PATCH', url: string, who: SignedIn, payload: object) => {
      const res = await t.app.inject({ method, url, headers: who.headers, payload });
      expect(res.statusCode, res.body).toBeLessThan(300);
      return res.json() as { id: string; version: number };
    };
    // October: w3 assigned to Tom (before the period), due 1 Nov and still open: overdue.
    clock = at('2026-10-20T10:00:00Z');
    w3 = (
      await call('POST', '/api/v1/work-orders', managerW, {
        op_id: newId(),
        site_id: siteW.id,
        title: 'Old work',
        assignee_id: tom.user.id,
        due_on: '2026-11-01',
      })
    ).id;
    // 3 Nov: w1 created for Tom; 4 Nov: reassigned to Ann.
    clock = at('2026-11-03T10:00:00Z');
    const w1 = await call('POST', '/api/v1/work-orders', managerW, {
      op_id: newId(),
      site_id: siteW.id,
      title: 'Reassigned',
      assignee_id: tom.user.id,
    });
    clock = at('2026-11-04T10:00:00Z');
    await call('PATCH', `/api/v1/work-orders/${w1.id}`, managerW, {
      version: w1.version,
      assignee_id: ann.user.id,
    });
    // 5 Nov: w2 created unassigned, Tom starts it and becomes its assignee.
    clock = at('2026-11-05T10:00:00Z');
    const w2 = await call('POST', '/api/v1/work-orders', managerW, {
      op_id: newId(),
      site_id: siteW.id,
      title: 'Self-assigned',
    });
    await call('POST', `/api/v1/work-orders/${w2.id}/transition`, tom, {
      op_id: newId(),
      transition: 'start',
    });
    clock = at('2026-12-02T10:00:00Z');

    // Tom completes w2 twice (a reopen between): one completed work order.
    await timeline(w2.id, tom.user.id, [
      ['completed', '2026-11-10T10:00:00Z'],
      ['completed', '2026-11-12T10:00:00Z'],
    ]);
    // Ann's completion of w1 is 1 Dec in Rome: after the period.
    await timeline(w1.id, ann.user.id, [['completed', '2026-11-30T23:30:00Z']]);
    const labor = (woId: string, userId: string, minutes: number, iso: string) =>
      insertWoEvent(t.db, {
        wo_id: woId,
        user_id: userId,
        event_type: 'labor',
        body: null,
        minutes,
        occurred_at: at(iso),
      });
    await labor(w2.id, tom.user.id, 45, '2026-11-10T09:00:00Z');
    await labor(w2.id, tom.user.id, 30, '2026-10-31T23:30:00Z'); // 1 Nov in Rome
    await labor(w2.id, tom.user.id, 600, '2026-10-15T09:00:00Z'); // October
    await labor(w1.id, ann.user.id, 20, '2026-11-15T09:00:00Z');

    // A disabled technician with nothing in the period is left out.
    const zed = await insertUser(t.db, {
      role: 'technician',
      name: 'Zed Former',
      disabled_at: at('2026-06-01T00:00:00Z'),
    });
    await insertUserSite(t.db, { user_id: zed.id, site_id: siteW.id });
  });

  test('managers see every technician of their sites, by name', async () => {
    const r = await report<WorkloadReport>(`/api/v1/reports/workload?${NOVEMBER}`, managerW);
    expect(r.all_technicians).toBe(true);
    expect(r.rows).toEqual([
      {
        user_id: ann.user.id,
        name: 'Ann Tech',
        disabled: false,
        assigned: 1,
        completed: 0,
        labor_minutes: 20,
        overdue_open: 0,
      },
      {
        user_id: tom.user.id,
        name: 'Tom Tech',
        disabled: false,
        assigned: 2,
        completed: 1,
        labor_minutes: 75,
        overdue_open: 1,
      },
    ]);
    expect(w3).toBeTruthy();
  });

  test('a technician sees only their own row', async () => {
    const r = await report<WorkloadReport>(`/api/v1/reports/workload?${NOVEMBER}`, tom);
    expect(r.all_technicians).toBe(false);
    expect(r.rows.map((row) => row.name)).toEqual(['Tom Tech']);
  });

  test('another site shows nothing; requesters are refused', async () => {
    const r = await report<WorkloadReport>(
      `/api/v1/reports/workload?${NOVEMBER}&site_id=${siteW.id}`,
      manager,
    );
    expect(r.rows).toEqual([]);
    const own = await report<WorkloadReport>(
      `/api/v1/reports/workload?${NOVEMBER}&site_id=${siteA.id}`,
      manager,
    );
    expect(own.rows).toEqual([]);
    expect((await get(`/api/v1/reports/workload?${NOVEMBER}`, requester)).statusCode).toBe(403);
    expect((await get('/api/v1/reports/workload?from=2026-11-01', managerW)).statusCode).toBe(400);
  });
});

describe('GET /api/v1/reports/backlog', () => {
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    const wo = (values: Omit<Parameters<typeof insertWorkOrder>[1], 'site_id'>) =>
      insertWorkOrder(t.db, { ...values, site_id: siteK.id });
    // Today in Rome is 2 Dec.
    ids.k1 = (await wo({ priority: 'critical', created_at: at('2026-11-30T10:00:00Z') })).id; // 2 d
    ids.k2 = (
      await wo({
        priority: 'high',
        status: 'on_hold',
        hold_reason: 'parts',
        created_at: at('2026-10-01T10:00:00Z'),
      })
    ).id; // 62 days
    await wo({ priority: 'high', status: 'completed', created_at: at('2026-01-01T10:00:00Z') });
    ids.k4 = (await wo({ priority: 'low', created_at: at('2026-08-01T10:00:00Z') })).id; // 123 d
  });

  test('by priority and age band, per site and in total; oldest work first, paged', async () => {
    const r = await report<BacklogReport>(
      `/api/v1/reports/backlog?site_id=${siteK.id}&limit=2`,
      manager,
    );
    expect(r.totals.total).toBe(3);
    expect(r.totals.by_band).toEqual({ '0_7': 1, '8_30': 0, '31_90': 1, over_90: 1 });
    expect(r.totals.by_priority).toEqual({ critical: 1, high: 1, medium: 0, low: 1 });
    expect(r.sites).toHaveLength(1);
    expect(r.sites[0]).toMatchObject({ site_id: siteK.id, total: 3 });
    expect(r.items_total).toBe(3);
    expect(r.items.map((i) => [i.id, i.band, i.created_on])).toEqual([
      [ids.k4, 'over_90', '2026-08-01'],
      [ids.k2, '31_90', '2026-10-01'],
    ]);
    const next = await report<BacklogReport>(
      `/api/v1/reports/backlog?site_id=${siteK.id}&limit=2&offset=2`,
      manager,
    );
    expect(next.items.map((i) => i.id)).toEqual([ids.k1]);
  });

  test('a foreign site shows nothing; technicians are refused', async () => {
    const r = await report<BacklogReport>(`/api/v1/reports/backlog?site_id=${siteK.id}`, managerW);
    expect(r).toMatchObject({ sites: [], items: [], items_total: 0, totals: { total: 0 } });
    expect((await get('/api/v1/reports/backlog', tom)).statusCode).toBe(403);
    expect((await get('/api/v1/reports/backlog?limit=500', manager)).statusCode).toBe(400);
  });
});

describe('GET /api/v1/reports/asset-history', () => {
  const a: Record<string, { id: string; code: string }> = {};

  beforeAll(async () => {
    a.p = await insertAsset(t.db, { site_id: siteH.id, kind: 'location' });
    a.q = await insertAsset(t.db, { site_id: siteH.id, parent_id: a.p.id });
    await insertWorkOrder(t.db, {
      site_id: siteH.id,
      asset_id: a.p.id,
      created_at: at('2026-11-05T10:00:00Z'),
    });
    const wq = await insertWorkOrder(t.db, {
      site_id: siteH.id,
      asset_id: a.q.id,
      status: 'completed',
      created_at: at('2026-11-10T10:00:00Z'),
    });
    await timeline(wq.id, manager.user.id, [['completed', '2026-11-11T10:00:00Z']]);
    await insertAuditEvent(t.db, {
      action: 'asset.status',
      entity_type: 'asset',
      entity_id: a.q.id,
      site_id: siteH.id,
      occurred_at: at('2026-11-12T10:00:00Z'),
      details: JSON.stringify({ from: 'operational', to: 'down', note: 'Bearing noise' }),
    });
  });

  const url = (query: string) => `/api/v1/reports/asset-history?asset_id=${a.p?.id}${query}`;

  test('the asset alone, or with everything below it, newest first', async () => {
    const alone = await report<AssetHistoryReport>(url(''), manager);
    expect(alone).toMatchObject({ assets: 1, include_children: false, total: 1 });
    expect(alone.items[0]).toMatchObject({ type: 'work_order_created', asset_code: a.p?.code });

    const tree = await report<AssetHistoryReport>(url('&include_children=true'), manager);
    expect(tree).toMatchObject({ assets: 2, include_children: true, total: 4 });
    expect(tree.items.map((i) => [i.type, i.asset_code])).toEqual([
      ['asset_status', a.q?.code],
      ['work_order_status', a.q?.code],
      ['work_order_created', a.q?.code],
      ['work_order_created', a.p?.code],
    ]);
    expect(tree.items[0]).toMatchObject({ from_status: 'operational', to_status: 'down' });
  });

  test('limited to site days of the asset’s site', async () => {
    const r = await report<AssetHistoryReport>(
      url('&include_children=true&from=2026-11-10&to=2026-11-11'),
      manager,
    );
    expect(r.items.map((i) => i.type)).toEqual(['work_order_status', 'work_order_created']);
  });

  test('another site’s asset is not found; technicians are refused', async () => {
    expect((await get(url(''), managerW)).statusCode).toBe(404);
    expect((await get(url(''), tom)).statusCode).toBe(403);
    expect((await get(url(''), admin)).statusCode).toBe(200);
    expect(
      (await get(`/api/v1/reports/asset-history?asset_id=${newId()}`, manager)).statusCode,
    ).toBe(404);
    expect((await get(url('&from=2026-11-12&to=2026-11-01'), manager)).statusCode).toBe(400);
  });
});

// Exports (B-74): the same reports as files, with their context.
describe('report exports', () => {
  /** CSV text without the BOM, split into lines (CRLF). */
  async function csv(url: string, who: SignedIn): Promise<string[]> {
    const res = await get(url, who);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toMatch(
      /^attachment; filename="[a-z0-9-]+-\d{8}T\d{6}Z\.csv"$/i,
    );
    return res.body.replace(/^﻿/, '').split('\r\n');
  }

  test('MTTR CSV: context rows, the header, one row per group and the total', async () => {
    const lines = await csv(
      `/api/v1/reports/mttr?${NOVEMBER}&site_id=${siteA.id}&group=location&format=csv`,
      manager,
    );
    const site = (
      await t.db
        .selectFrom('sites')
        .select('code')
        .where('id', '=', siteA.id)
        .executeTakeFirstOrThrow()
    ).code;
    expect(lines.slice(0, 6)).toEqual([
      '# Report: MTTR by location',
      '# Period: 2026-11-01 to 2026-11-30',
      `# Filters: site=${site}; group=location`,
      `# Generated: 2026-12-02T10:00:00.000Z by Mia Manager`,
      '',
      'location,name,kind,site,repairs,mean_minutes,median_minutes',
    ]);
    expect(lines[6]).toMatch(/^[A-Z0-9-]+,[^,]*,location,[A-Z0-9-]+,3,90,90$/);
    expect(lines[7]).toBe(',No location,,,2,37.5,37.5');
    expect(lines[8]).toBe('total,,,,5,69,60');
  });

  test('MTTR JSON: meta, the summary and the rows of the screen', async () => {
    const url = `/api/v1/reports/mttr?${NOVEMBER}&site_id=${siteA.id}`;
    const screen = await report<MttrReport>(url, manager);
    const res = await get(`${url}&format=json`, manager);
    expect(res.headers['content-type']).toBe('application/json; charset=utf-8');
    const file = res.json();
    expect(file.meta).toMatchObject({
      title: 'MTTR by asset',
      period: { from: '2026-11-01', to: '2026-11-30' },
      generated_at: '2026-12-02T10:00:00.000Z',
      generated_by: 'Mia Manager',
    });
    expect(Object.keys(file.meta.filters)).toEqual(['site', 'group']);
    expect(file.summary).toEqual({ totals: screen.totals });
    expect(file.items).toEqual(screen.rows);
  });

  test('PM trend, workload, backlog and asset history export what the screen shows', async () => {
    const trend = await csv(
      `/api/v1/reports/pm-compliance-trend?from=2026-10-01&to=2026-11-30&site_id=${siteA.id}&format=csv`,
      manager,
    );
    expect(trend.slice(5)).toEqual([
      'month,due,on_time,late,open,cancelled,rate',
      '2026-10,1,1,0,0,0,1',
      '2026-11,2,0,2,0,1,0',
      'total,3,1,2,0,1,0.3333',
      '',
    ]);

    const workload = await csv(`/api/v1/reports/workload?${NOVEMBER}&format=csv`, managerW);
    expect(workload.slice(4)).toEqual([
      '',
      'technician,disabled,assigned,completed,labor_minutes,overdue_open',
      'Ann Tech,false,1,0,20,0',
      'Tom Tech,false,2,1,75,1',
      '',
    ]);
    // A technician's file holds only their own row.
    const own = await csv(`/api/v1/reports/workload?${NOVEMBER}&format=csv`, tom);
    expect(
      own.filter((l) => l.endsWith(',1') || l.endsWith(',0')).map((l) => l.split(',')[0]),
    ).toEqual(['Tom Tech']);

    // The backlog export is not limited to a page.
    const backlog = await get(
      `/api/v1/reports/backlog?site_id=${siteK.id}&limit=1&format=json`,
      manager,
    );
    expect(backlog.json().items).toHaveLength(3);
    expect(backlog.json().summary.totals.total).toBe(3);
    expect(backlog.json().meta.period).toBeNull();
    const backlogCsv = await csv(`/api/v1/reports/backlog?site_id=${siteK.id}&format=csv`, manager);
    expect(backlogCsv[0]).toBe('# Report: Backlog aging');
    expect(backlogCsv[4]).toBe(
      'number,site,title,priority,status,assignee,asset,created_on,age_band',
    );
    expect(backlogCsv[5]).toMatch(/,low,open,,,2026-08-01,over_90$/);

    const history = await csv(
      `/api/v1/reports/asset-history?asset_id=${(await t.db.selectFrom('assets').select('id').where('site_id', '=', siteH.id).where('kind', '=', 'location').executeTakeFirstOrThrow()).id}&include_children=true&format=csv`,
      manager,
    );
    expect(history[0]).toMatch(/^# Report: Asset history: [A-Z0-9-]+$/);
    expect(history[4]).toBe('occurred_at,asset,type,work_order,title,from,to,action,by,note');
    expect(history[5]).toMatch(
      /^2026-11-12T10:00:00\.000Z,[A-Z0-9-]+,asset_status,,,operational,down,,System,Bearing noise$/,
    );
    expect(history).toHaveLength(10); // 4 context rows, a blank, the header, 4 entries, end
  });

  test('exports keep the permissions and the site limits', async () => {
    expect((await get(`/api/v1/reports/mttr?${NOVEMBER}&format=csv`, tom)).statusCode).toBe(403);
    expect((await get('/api/v1/reports/backlog?format=json', requester)).statusCode).toBe(403);
    const foreign = await get(`/api/v1/reports/backlog?site_id=${siteK.id}&format=json`, managerW);
    expect(foreign.json().items).toEqual([]);
    expect((await get(`/api/v1/reports/mttr?${NOVEMBER}&format=xml`, manager)).statusCode).toBe(
      400,
    );
  });
});
