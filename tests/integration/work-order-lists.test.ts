import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { insertAsset, insertLookup, insertSite, insertWorkOrder } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-15T09:00:00.000Z');

let t: TestApp;
let siteA: { id: string };
let siteB: { id: string };
let admin: SignedIn;
let manager: SignedIn;
let tom: SignedIn;
let tina: SignedIn;
let requester: SignedIn;
let managerB: SignedIn;

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db, { code: 'ALPHA' });
  siteB = await insertSite(t.db, { code: 'BRAVO' });
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  tom = await signedIn(t.db, 'technician', [siteA.id], { name: 'Tom Tech' });
  tina = await signedIn(t.db, 'technician', [siteA.id], { name: 'Tina Tech' });
  requester = await signedIn(t.db, 'requester', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
});
afterAll(() => t.close());

function get(url: string, who: SignedIn | null) {
  return t.app.inject({ method: 'GET', url, headers: who ? who.headers : SAME_ORIGIN });
}

async function titles(url: string, who: SignedIn): Promise<string[]> {
  const res = await get(url, who);
  expect(res.statusCode, `${url}: ${res.body}`).toBe(200);
  return res.json().items.map((w: { title: string }) => w.title);
}

describe('GET /api/v1/work-orders', () => {
  test('backlog: filters, priority order, names; only the user’s sites', async () => {
    const site = await insertSite(t.db, { code: 'LIST-1' });
    const boss = await signedIn(t.db, 'manager', [site.id]);
    const tech = await signedIn(t.db, 'technician', [site.id], { name: 'Lia Tech' });
    const pump = await insertAsset(t.db, { site_id: site.id, code: 'PUMP-9', name: 'Feed pump' });
    const water = await insertLookup(t.db, { category: 'work_category' });
    const base = { site_id: site.id };
    await insertWorkOrder(t.db, { ...base, title: 'Low', priority: 'low' });
    await insertWorkOrder(t.db, {
      ...base,
      title: 'Critical later',
      priority: 'critical',
      due_on: '2026-11-30',
    });
    await insertWorkOrder(t.db, {
      ...base,
      title: 'Critical soon',
      priority: 'critical',
      due_on: '2026-11-16',
      asset_id: pump.id,
      category_id: water.id,
      assignee_id: tech.user.id,
    });
    await insertWorkOrder(t.db, { ...base, title: 'Done', status: 'completed' });
    await insertWorkOrder(t.db, { site_id: siteB.id, title: 'Other site' });

    const backlog = `/api/v1/work-orders?site_id=${site.id}&status=open,in_progress,on_hold`;
    expect(await titles(backlog, boss)).toEqual(['Critical soon', 'Critical later', 'Low']);
    const first = (await get(backlog, boss)).json();
    expect(first.total).toBe(3);
    expect(first.items[0]).toMatchObject({
      asset_code: 'PUMP-9',
      asset_name: 'Feed pump',
      assignee_name: 'Lia Tech',
      category_id: water.id,
    });

    expect(await titles(`/api/v1/work-orders?site_id=${site.id}&status=completed`, boss)).toEqual([
      'Done',
    ]);
    expect(
      await titles(`/api/v1/work-orders?site_id=${site.id}&category_id=${water.id}`, boss),
    ).toEqual(['Critical soon']);
    expect(await titles(`/api/v1/work-orders?site_id=${site.id}&priority=low`, boss)).toEqual([
      'Low',
    ]);
    expect(
      await titles(`/api/v1/work-orders?site_id=${site.id}&assignee_id=none&status=open`, boss),
    ).toEqual(['Critical later', 'Low']);
    expect(await titles(`/api/v1/work-orders?site_id=${site.id}&q=pump-9`, boss)).toEqual([
      'Critical soon',
    ]);
    expect(
      await titles(`/api/v1/work-orders?site_id=${site.id}&due_before=2026-11-20`, boss),
    ).toEqual(['Critical soon']);
    // Another site's work never shows.
    expect(await titles(`/api/v1/work-orders?limit=500`, boss)).not.toContain('Other site');
    expect(await titles(`/api/v1/work-orders?site_id=${siteB.id}`, boss)).toEqual([]);
    // Paging is stable.
    const page = (await get(`${backlog}&limit=1&offset=1`, boss)).json();
    expect(page.items.map((w: { title: string }) => w.title)).toEqual(['Critical later']);
  });

  test('search: title, asset code or name, with the total on every page', async () => {
    // Matched since M16 by one scan of the assets and one of the work orders (B-106).
    const site = await insertSite(t.db, { code: 'SEARCH-1' });
    const boss = await signedIn(t.db, 'manager', [site.id]);
    const valve = await insertAsset(t.db, { site_id: site.id, code: 'VLV-7', name: 'Steam valve' });
    const fan = await insertAsset(t.db, { site_id: site.id, code: 'FAN-1', name: 'Roof fan' });
    const other = await insertAsset(t.db, {
      site_id: siteB.id,
      code: 'VLV-8',
      name: 'Steam valve',
    });
    const base = { site_id: site.id };
    await insertWorkOrder(t.db, { ...base, title: 'Leaking steam joint', asset_id: fan.id });
    await insertWorkOrder(t.db, { ...base, title: 'Repack gland', asset_id: valve.id });
    await insertWorkOrder(t.db, { ...base, title: 'Replace 100% of bolts' });
    await insertWorkOrder(t.db, { ...base, title: 'No match here', asset_id: fan.id });
    await insertWorkOrder(t.db, {
      site_id: siteB.id,
      title: 'Steam elsewhere',
      asset_id: other.id,
    });

    const search = (q: string, extra = '') =>
      get(
        `/api/v1/work-orders?site_id=${site.id}&q=${encodeURIComponent(q)}&sort=number${extra}`,
        boss,
      );
    const steam = (await search('STEAM')).json();
    // The title of one, the asset name of another; never another site's.
    expect(steam.items.map((w: { title: string }) => w.title)).toEqual([
      'Leaking steam joint',
      'Repack gland',
    ]);
    expect(steam.total).toBe(2);
    expect((await search('vlv-7')).json().items.map((w: { title: string }) => w.title)).toEqual([
      'Repack gland',
    ]);
    // Wildcards are literal (likeContains).
    expect((await search('100%')).json().total).toBe(1);
    expect((await search('_')).json().total).toBe(0);
    // Each page carries the whole total, also past the last page.
    expect((await search('steam', '&limit=1&offset=1')).json()).toMatchObject({
      items: [{ title: 'Repack gland' }],
      total: 2,
    });
    expect((await search('steam', '&limit=1&offset=5')).json()).toEqual({ items: [], total: 2 });
    expect((await search('nothing like it')).json()).toEqual({ items: [], total: 0 });
  });

  test('my work: assigned to me and not finished', async () => {
    const mine = await insertWorkOrder(t.db, {
      site_id: siteA.id,
      title: 'Tom open',
      assignee_id: tom.user.id,
    });
    await insertWorkOrder(t.db, {
      site_id: siteA.id,
      title: 'Tom held',
      assignee_id: tom.user.id,
      status: 'on_hold',
      hold_reason: 'parts',
    });
    await insertWorkOrder(t.db, {
      site_id: siteA.id,
      title: 'Tom done',
      assignee_id: tom.user.id,
      status: 'completed',
    });
    await insertWorkOrder(t.db, {
      site_id: siteA.id,
      title: 'Tina open',
      assignee_id: tina.user.id,
    });
    const url = '/api/v1/work-orders?assignee_id=me&status=open,in_progress,on_hold';
    expect((await titles(url, tom)).sort()).toEqual(['Tom held', 'Tom open']);
    expect(await titles(url, tina)).toEqual(['Tina open']);
    expect(mine.assignee_id).toBe(tom.user.id);
  });

  test('week calendar: by planned start within the range', async () => {
    const site = await insertSite(t.db, { code: 'CAL-1' });
    const boss = await signedIn(t.db, 'manager', [site.id]);
    for (const [title, day] of [
      ['Sunday before', '2026-11-15'],
      ['Monday', '2026-11-16'],
      ['Sunday', '2026-11-22'],
      ['Next Monday', '2026-11-23'],
    ] as const) {
      await insertWorkOrder(t.db, { site_id: site.id, title, planned_start_on: day });
    }
    await insertWorkOrder(t.db, { site_id: site.id, title: 'Unplanned' });
    const url = `/api/v1/work-orders?site_id=${site.id}&planned_from=2026-11-16&planned_to=2026-11-22&sort=planned_start_on`;
    expect(await titles(url, boss)).toEqual(['Monday', 'Sunday']);
  });

  test('CSV and JSON exports follow the filters', async () => {
    const site = await insertSite(t.db, { code: 'EXP-1' });
    const boss = await signedIn(t.db, 'manager', [site.id]);
    const wo = await insertWorkOrder(t.db, { site_id: site.id, title: 'Exported, "quoted"' });
    const csv = await get(`/api/v1/work-orders?site_id=${site.id}&format=csv`, boss);
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toBe(
      'attachment; filename="work-orders-20261115T090000Z.csv"',
    );
    const lines = csv.body.replace(/^﻿/, '').trim().split(/\r?\n/);
    expect(lines[0]).toBe(
      'number,site,title,kind,priority,status,hold_reason,asset,category,assignee,planned_start_on,due_on,estimated_minutes,failure_problem,failure_cause,failure_remedy,parent,created_at',
    );
    expect(lines[1]).toContain(
      `WO-${String(wo.number).padStart(6, '0')},EXP-1,"Exported, ""quoted"""`,
    );
    const json = await get(`/api/v1/work-orders?site_id=${site.id}&format=json`, boss);
    expect(json.json().items.map((w: { id: string }) => w.id)).toEqual([wo.id]);
  });

  test('requesters 403; users without sites see nothing; bad filters 400', async () => {
    expect((await get('/api/v1/work-orders', requester)).statusCode).toBe(403);
    expect((await get('/api/v1/work-orders', null)).statusCode).toBe(401);
    const lonely = await signedIn(t.db, 'manager', []);
    expect((await get('/api/v1/work-orders', lonely)).json()).toEqual({ items: [], total: 0 });
    for (const bad of [
      'status=closed',
      'status=',
      'priority=urgent',
      'planned_from=16.11.2026',
      'sort=title',
    ]) {
      expect((await get(`/api/v1/work-orders?${bad}`, manager)).statusCode, bad).toBe(400);
    }
    expect((await get('/api/v1/work-orders?limit=500', admin)).statusCode).toBe(200);
  });
});

describe('GET /api/v1/work-orders/assignees', () => {
  test('enabled technicians of the site, by name; managers of the site and admins only', async () => {
    await signedIn(t.db, 'technician', [siteA.id], { name: 'Zed Disabled', disabled_at: NOW });
    const res = await get(`/api/v1/work-orders/assignees?site_id=${siteA.id}`, manager);
    expect(res.statusCode).toBe(200);
    const names = res.json().map((a: { name: string }) => a.name);
    expect(names).toEqual(expect.arrayContaining(['Tina Tech', 'Tom Tech']));
    expect(names).not.toContain('Zed Disabled');
    expect(names.indexOf('Tina Tech')).toBeLessThan(names.indexOf('Tom Tech'));
    expect(res.json()[0]).toEqual({ id: expect.any(String), name: expect.any(String) });

    expect((await get(`/api/v1/work-orders/assignees?site_id=${siteA.id}`, admin)).statusCode).toBe(
      200,
    );
    expect((await get(`/api/v1/work-orders/assignees?site_id=${siteA.id}`, tom)).statusCode).toBe(
      403,
    );
    expect(
      (await get(`/api/v1/work-orders/assignees?site_id=${siteA.id}`, managerB)).statusCode,
    ).toBe(404);
  });
});
