import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { WoStatus } from '../../src/shared/schemas/work-orders.ts';
import {
  insertAsset,
  insertSite,
  insertUser,
  insertWoEvent,
  insertWorkOrder,
} from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

// 16 November 2026, 10:00 in Rome.
const NOW = new Date('2026-11-16T09:00:00.000Z');
const PERIOD = 'from=2026-10-01&to=2026-11-30';

let t: TestApp;
let siteA: { id: string };
let siteB: { id: string };
let admin: SignedIn;
let manager: SignedIn;
let managerB: SignedIn;
let technician: SignedIn;
let requester: SignedIn;
const numbers: Record<string, number> = {};

/**
 * A hand-counted month and a half at site A (Europe/Rome), grace 3 days, today 2026-11-16:
 *   on time: early, verified, reopened (first completion counts), no-event (last update)
 *   late:    completed-late (after midnight in Rome), overdue (open, deadline passed)
 *   open:    due-soon (deadline 11-17), future
 *   cancelled: cancelled
 * Not counted: a corrective WO, a PM WO due before the period. Site B: one overdue PM WO.
 */
beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db, { code: 'CMPA', name: 'Compliance A', time_zone: 'Europe/Rome' });
  siteB = await insertSite(t.db, { code: 'CMPB', name: 'Compliance B', time_zone: 'Europe/Rome' });
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
  const user = await insertUser(t.db, { role: 'technician' });
  const asset = await insertAsset(t.db, { site_id: siteA.id, code: 'CMP-PUMP', name: 'Pump' });

  async function pm(
    key: string,
    dueOn: string,
    status: WoStatus,
    completions: string[] = [],
    extra: Partial<Parameters<typeof insertWorkOrder>[1]> = {},
  ) {
    const wo = await insertWorkOrder(t.db, {
      site_id: siteA.id,
      asset_id: asset.id,
      kind: 'preventive',
      title: `PM ${key}`,
      due_on: dueOn,
      status,
      ...(status === 'on_hold' ? { hold_reason: 'parts' as const } : {}),
      ...extra,
    });
    for (const at of completions) {
      await insertWoEvent(t.db, {
        wo_id: wo.id,
        user_id: user.id,
        event_type: 'status_change',
        from_status: 'in_progress',
        to_status: 'completed',
        body: null,
        occurred_at: new Date(at),
      });
    }
    numbers[key] = wo.number;
    return wo;
  }

  await pm('early', '2026-10-05', 'completed', ['2026-10-07T10:00:00Z']);
  // 22:30 UTC on the deadline is already the next day in Rome: late.
  await pm('completed-late', '2026-10-10', 'completed', ['2026-10-13T22:30:00Z']);
  await pm('reopened', '2026-10-15', 'in_progress', [
    '2026-10-12T10:00:00Z',
    '2026-10-30T10:00:00Z',
  ]);
  await pm('verified', '2026-10-20', 'verified', ['2026-10-22T10:00:00Z']);
  await pm('overdue', '2026-10-25', 'open');
  await pm('due-soon', '2026-11-14', 'on_hold');
  await pm('future', '2026-11-20', 'open');
  await pm('cancelled', '2026-10-18', 'cancelled');
  await pm('no-event', '2026-10-28', 'completed', [], {
    updated_at: new Date('2026-10-30T08:00:00Z'),
  });
  await insertWorkOrder(t.db, {
    site_id: siteA.id,
    kind: 'corrective',
    due_on: '2026-10-10',
    title: 'Corrective',
  });
  await pm('before-period', '2026-09-30', 'open');
  await insertWorkOrder(t.db, {
    site_id: siteB.id,
    kind: 'preventive',
    due_on: '2026-10-06',
    title: 'PM at B',
  });
});
afterAll(() => t.close());

function get(url: string, who: SignedIn | null) {
  return t.app.inject({ method: 'GET', url, headers: who ? who.headers : SAME_ORIGIN });
}

describe('GET /api/v1/pm-compliance', () => {
  test('counts the hand-counted fixture: due excludes cancelled, rate on time over due', async () => {
    const res = await get(`/api/v1/pm-compliance?${PERIOD}`, manager);
    expect(res.statusCode).toBe(200);
    const totals = { due: 8, on_time: 4, late: 2, open: 2, cancelled: 1, rate: 0.5 };
    expect(res.json()).toEqual({
      from: '2026-10-01',
      to: '2026-11-30',
      grace_days: 3,
      totals,
      sites: [{ site_id: siteA.id, site_code: 'CMPA', site_name: 'Compliance A', ...totals }],
    });
  });

  test('admins see every site, by code; the site filter narrows', async () => {
    const all = (await get(`/api/v1/pm-compliance?${PERIOD}`, admin)).json();
    expect(all.totals).toEqual({ due: 9, on_time: 4, late: 3, open: 2, cancelled: 1, rate: 4 / 9 });
    expect(all.sites.map((s: { site_code: string }) => s.site_code)).toEqual(['CMPA', 'CMPB']);
    expect(all.sites[1]).toMatchObject({ due: 1, late: 1, rate: 0 });
    const onlyB = (await get(`/api/v1/pm-compliance?${PERIOD}&site_id=${siteB.id}`, admin)).json();
    expect(onlyB.totals).toMatchObject({ due: 1, late: 1 });
  });

  test('other sites never count; an empty period has no rate', async () => {
    const ofB = (await get(`/api/v1/pm-compliance?${PERIOD}&site_id=${siteA.id}`, managerB)).json();
    expect(ofB.totals).toEqual({ due: 0, on_time: 0, late: 0, open: 0, cancelled: 0, rate: null });
    expect(ofB.sites).toEqual([]);
    const lonely = await signedIn(t.db, 'manager', []);
    expect((await get(`/api/v1/pm-compliance?${PERIOD}`, lonely)).json().totals.due).toBe(0);
  });

  test('technicians and requesters 403; signed out 401; invalid period 400', async () => {
    for (const who of [technician, requester]) {
      const res = await get(`/api/v1/pm-compliance?${PERIOD}`, who);
      expect(res.statusCode).toBe(403);
      expect(res.json().error.details.action).toBe('reports.view');
    }
    expect((await get(`/api/v1/pm-compliance?${PERIOD}`, null)).statusCode).toBe(401);
    const bad = await get('/api/v1/pm-compliance?from=2026-11-30&to=2026-10-01', manager);
    expect(bad.statusCode).toBe(400);
    expect((await get('/api/v1/pm-compliance?from=2026-10-01', manager)).statusCode).toBe(400);
  });
});

describe('GET /api/v1/pm-compliance/work-orders', () => {
  test('the work orders behind the numbers, by population, with deadline and completion day', async () => {
    const late = await get(`/api/v1/pm-compliance/work-orders?${PERIOD}&compliance=late`, manager);
    expect(late.statusCode).toBe(200);
    expect(late.json().total).toBe(2);
    expect(late.json().items).toEqual([
      expect.objectContaining({
        number: numbers['completed-late'],
        site_code: 'CMPA',
        asset_code: 'CMP-PUMP',
        title: 'PM completed-late',
        status: 'completed',
        due_on: '2026-10-10',
        deadline_on: '2026-10-13',
        completed_on: '2026-10-14',
        compliance: 'late',
      }),
      expect.objectContaining({
        number: numbers.overdue,
        completed_on: null,
        compliance: 'late',
      }),
    ]);
    const onTime = (
      await get(`/api/v1/pm-compliance/work-orders?${PERIOD}&compliance=on_time`, manager)
    ).json();
    expect(
      onTime.items.map((i: { title: string; completed_on: string }) => [i.title, i.completed_on]),
    ).toEqual([
      ['PM early', '2026-10-07'],
      ['PM reopened', '2026-10-12'],
      ['PM verified', '2026-10-22'],
      ['PM no-event', '2026-10-30'],
    ]);
    const page = (
      await get(`/api/v1/pm-compliance/work-orders?${PERIOD}&limit=3&offset=3`, manager)
    ).json();
    expect(page.total).toBe(9);
    expect(page.items).toHaveLength(3);
    expect((await get(`/api/v1/pm-compliance/work-orders?${PERIOD}`, technician)).statusCode).toBe(
      403,
    );
  });

  test('CSV export of a population', async () => {
    const res = await get(
      `/api/v1/pm-compliance/work-orders?${PERIOD}&compliance=cancelled&format=csv`,
      manager,
    );
    expect(res.statusCode).toBe(200);
    const lines = res.body.replace(/^﻿/, '').trim().split(/\r?\n/);
    expect(lines).toEqual([
      'number,site,asset,title,status,due_on,deadline_on,completed_on,compliance',
      `WO-${String(numbers.cancelled).padStart(6, '0')},CMPA,CMP-PUMP,PM cancelled,cancelled,2026-10-18,2026-10-21,,cancelled`,
    ]);
    const json = await get(`/api/v1/pm-compliance/work-orders?${PERIOD}&format=json`, admin);
    expect(json.json().items).toHaveLength(10);
  });
});
