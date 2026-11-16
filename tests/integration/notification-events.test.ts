// The B-11 notifications wired in M8 (DECISIONS B-11, B-30, B-64, B-70), through the real
// routes and jobs: work assigned, work set to Critical, request submitted (routed, else the
// site's managers; app and portal), request recategorized, and low stock once per crossing.
// Nobody is told of their own action; Admins are reached through request routes only.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { runLowStock } from '../../src/server/jobs/low-stock.ts';
import { runPmGenerate } from '../../src/server/jobs/pm-generate.ts';
import { newId } from '../../src/shared/ids.ts';
import {
  insertAsset,
  insertLookup,
  insertPart,
  insertPartStock,
  insertPmSchedule,
  insertPmTemplate,
  insertRequestRoute,
  insertSite,
} from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-16T09:00:00.000Z');
const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

let t: TestApp;
let site: { id: string; name: string };
let otherSite: { id: string };
let mia: SignedIn; // manager of the site
let max: SignedIn; // manager of the site
let ada: SignedIn; // admin
let tim: SignedIn; // technician of the site
let tess: SignedIn; // technician of the site
let rita: SignedIn; // requester of the site
let otherManager: SignedIn;
let mechanical: { id: string; label: string };
let plumbing: { id: string; label: string };
let unrouted: { id: string; label: string };

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  site = await insertSite(t.db, {
    name: 'North plant',
    is_portal_enabled: true,
    is_portal_without_qr: true,
  });
  otherSite = await insertSite(t.db);
  mia = await signedIn(t.db, 'manager', [site.id], { name: 'Mia' });
  max = await signedIn(t.db, 'manager', [site.id], { name: 'Max' });
  // A disabled manager is never told.
  await signedIn(t.db, 'manager', [site.id], { disabled_at: NOW });
  ada = await signedIn(t.db, 'admin');
  tim = await signedIn(t.db, 'technician', [site.id]);
  tess = await signedIn(t.db, 'technician', [site.id]);
  rita = await signedIn(t.db, 'requester', [site.id]);
  otherManager = await signedIn(t.db, 'manager', [otherSite.id]);
  mechanical = await insertLookup(t.db, { category: 'work_category', label: 'Mechanical' });
  plumbing = await insertLookup(t.db, { category: 'work_category', label: 'Plumbing' });
  unrouted = await insertLookup(t.db, { category: 'work_category', label: 'Cleaning' });
  await insertRequestRoute(t.db, {
    site_id: site.id,
    category_id: mechanical.id,
    user_id: mia.user.id,
  });
  await insertRequestRoute(t.db, {
    site_id: site.id,
    category_id: plumbing.id,
    user_id: ada.user.id,
  });
});
afterAll(() => t.close());

function call(method: 'POST' | 'PATCH', url: string, who: SignedIn | null, payload: object) {
  return t.app.inject({ method, url, headers: who ? who.headers : SAME_ORIGIN, payload });
}

/** Notifications about one record, as `{ who, kind, params }` sorted by who and kind. */
async function notificationsAbout(entityId: string) {
  const people: Record<string, string> = {
    [mia.user.id]: 'mia',
    [max.user.id]: 'max',
    [ada.user.id]: 'ada',
    [tim.user.id]: 'tim',
    [tess.user.id]: 'tess',
    [rita.user.id]: 'rita',
    [otherManager.user.id]: 'other',
  };
  const rows = await t.db
    .selectFrom('notifications')
    .select(['user_id', 'kind', 'params', 'site_id', 'entity_type'])
    .where('entity_id', '=', entityId)
    .execute();
  return rows
    .map((r) => ({ who: people[r.user_id] ?? r.user_id, kind: r.kind, params: r.params }))
    .sort((a, b) => `${a.who} ${a.kind}`.localeCompare(`${b.who} ${b.kind}`));
}

function who(list: Awaited<ReturnType<typeof notificationsAbout>>) {
  return list.map((n) => `${n.who} ${n.kind}`);
}

async function createWo(by: SignedIn, body: object = {}, opId = newId()) {
  const res = await call('POST', '/api/v1/work-orders', by, {
    op_id: opId,
    site_id: site.id,
    title: 'Pump leaking',
    ...body,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; number: number; version: number };
}

describe('work orders', () => {
  test('created with an assignee: the assignee, once, with number and title', async () => {
    const opId = newId();
    const wo = await createWo(mia, { assignee_id: tim.user.id }, opId);
    await createWo(mia, { assignee_id: tim.user.id }, opId);
    const number = `WO-${String(wo.number).padStart(6, '0')}`;
    expect(await notificationsAbout(wo.id)).toEqual([
      { who: 'tim', kind: 'wo_assigned', params: { number, title: 'Pump leaking' } },
    ]);
  });

  test('created Critical: the site’s enabled managers but not the actor or admins', async () => {
    const wo = await createWo(mia, { priority: 'critical' });
    expect(who(await notificationsAbout(wo.id))).toEqual(['max wo_critical']);
  });

  test('a technician’s corrective WO notifies nobody', async () => {
    const wo = await createWo(tim);
    expect(await notificationsAbout(wo.id)).toEqual([]);
  });

  test('edits: assign, reassign, unassign, make Critical, stay Critical', async () => {
    let wo = await createWo(mia);
    async function edit(body: object) {
      const res = await call('PATCH', `/api/v1/work-orders/${wo.id}`, mia, {
        version: wo.version,
        ...body,
      });
      expect(res.statusCode, res.body).toBe(200);
      wo = res.json();
    }
    await edit({ assignee_id: tim.user.id });
    expect(who(await notificationsAbout(wo.id))).toEqual(['tim wo_assigned']);
    await edit({ assignee_id: tess.user.id });
    await edit({ assignee_id: null });
    expect(who(await notificationsAbout(wo.id))).toEqual(['tess wo_assigned', 'tim wo_assigned']);
    await edit({ assignee_id: tim.user.id, priority: 'critical' });
    await edit({ title: 'Pump leaking badly' });
    expect(who(await notificationsAbout(wo.id))).toEqual([
      'max wo_critical',
      'tess wo_assigned',
      'tim wo_assigned',
      'tim wo_assigned',
      'tim wo_critical',
    ]);
  });

  test('a request converted at Critical: the other managers', async () => {
    const created = await call('POST', '/api/v1/work-requests', rita, {
      op_id: newId(),
      site_id: site.id,
      asset_id: null,
      category_id: unrouted.id,
      description: 'Smoke from the motor',
    });
    expect(created.statusCode, created.body).toBe(201);
    const res = await call('POST', `/api/v1/work-requests/${created.json().id}/convert`, max, {
      op_id: newId(),
      priority: 'critical',
    });
    expect(res.statusCode, res.body).toBe(201);
    const woId = res.json().work_order.id as string;
    expect(who(await notificationsAbout(woId))).toEqual(['mia wo_critical']);
  });

  test('PM generation: the schedule’s assignee, and the managers for Critical PM', async () => {
    const asset = await insertAsset(t.db, { site_id: site.id });
    const template = await insertPmTemplate(t.db, { name: 'Grease bearings' });
    const schedule = await insertPmSchedule(t.db, {
      site_id: site.id,
      asset_id: asset.id,
      template_id: template.id,
      assignee_id: tim.user.id,
      priority: 'critical',
      anchor_on: '2026-11-16',
      next_due_on: '2026-11-16',
    });
    await runPmGenerate({ db: t.db, now: NOW, log: quiet });
    const wo = await t.db
      .selectFrom('work_orders')
      .select('id')
      .where('pm_schedule_id', '=', schedule.id)
      .executeTakeFirstOrThrow();
    expect(who(await notificationsAbout(wo.id))).toEqual([
      'max wo_critical',
      'mia wo_critical',
      'tim wo_assigned',
      'tim wo_critical',
    ]);
  });
});

describe('work requests', () => {
  async function submit(by: SignedIn, categoryId: string, opId = newId()) {
    const res = await call('POST', '/api/v1/work-requests', by, {
      op_id: opId,
      site_id: site.id,
      asset_id: null,
      category_id: categoryId,
      description: 'Water on the floor\nnear pump 3',
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as { id: string; number: number; version: number };
  }

  test('submitted: the routed users, once, with number and summary', async () => {
    const opId = newId();
    const request = await submit(rita, mechanical.id, opId);
    await submit(rita, mechanical.id, opId);
    const number = `RQ-${String(request.number).padStart(6, '0')}`;
    expect(await notificationsAbout(request.id)).toEqual([
      { who: 'mia', kind: 'request_submitted', params: { number, summary: 'Water on the floor' } },
    ]);
    // An Admin is reached through an explicit route.
    const piped = await submit(rita, plumbing.id);
    expect(who(await notificationsAbout(piped.id))).toEqual(['ada request_submitted']);
  });

  test('no route: the site’s managers (not admins), minus the submitter', async () => {
    const request = await submit(rita, unrouted.id);
    expect(who(await notificationsAbout(request.id))).toEqual([
      'max request_submitted',
      'mia request_submitted',
    ]);
    const own = await submit(mia, unrouted.id);
    expect(who(await notificationsAbout(own.id))).toEqual(['max request_submitted']);
  });

  test('from the public portal: the routed users', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/public/requests',
      headers: SAME_ORIGIN,
      payload: {
        op_id: newId(),
        site_id: site.id,
        category_id: mechanical.id,
        reporter_name: 'Pat Visitor',
        description: 'Door does not close',
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const request = await t.db
      .selectFrom('work_requests')
      .select('id')
      .where('number', '=', res.json().number)
      .executeTakeFirstOrThrow();
    expect(await notificationsAbout(request.id)).toEqual([
      {
        who: 'mia',
        kind: 'request_submitted',
        params: {
          number: `RQ-${String(res.json().number).padStart(6, '0')}`,
          summary: 'Door does not close',
        },
      },
    ]);
  });

  test('recategorized: only the people newly responsible, with the category', async () => {
    let request = await submit(rita, mechanical.id);
    async function recategorize(by: SignedIn, categoryId: string) {
      const res = await call('PATCH', `/api/v1/work-requests/${request.id}`, by, {
        version: request.version,
        category_id: categoryId,
      });
      expect(res.statusCode, res.body).toBe(200);
      request = res.json();
    }
    // Mechanical (Mia) → Plumbing (Ada): Ada is told.
    await recategorize(max, plumbing.id);
    const told = (await notificationsAbout(request.id)).filter(
      (n) => n.kind === 'request_recategorized',
    );
    expect(told).toEqual([
      {
        who: 'ada',
        kind: 'request_recategorized',
        params: {
          number: `RQ-${String(request.number).padStart(6, '0')}`,
          summary: 'Water on the floor',
          category: 'Plumbing',
        },
      },
    ]);
    // Plumbing (Ada) → Cleaning (no route: Mia and Max), changed by Max: Mia only.
    await recategorize(max, unrouted.id);
    // Cleaning → Mechanical (Mia), who was already told: nobody.
    await recategorize(max, mechanical.id);
    expect(
      who(await notificationsAbout(request.id)).filter((n) => n.endsWith('recategorized')),
    ).toEqual(['ada request_recategorized', 'mia request_recategorized']);
  });
});

describe('low stock', () => {
  test('each new crossing tells the site’s managers once', async () => {
    const unit = await insertLookup(t.db, { category: 'unit' });
    const part = await insertPart(t.db, { code: 'BRG-6204', unit_id: unit.id });
    await insertPartStock(t.db, {
      part_id: part.id,
      site_id: site.id,
      on_hand: 2,
      reorder_point: 5,
      low_since: NOW,
    });
    await insertPartStock(t.db, { part_id: part.id, site_id: otherSite.id, on_hand: 9 });
    await runLowStock({ db: t.db, now: NOW, log: quiet });
    await runLowStock({ db: t.db, now: NOW, log: quiet });
    const params = { part: 'BRG-6204', site: 'North plant', on_hand: 2, reorder_point: 5 };
    expect(await notificationsAbout(part.id)).toEqual([
      { who: 'max', kind: 'low_stock', params },
      { who: 'mia', kind: 'low_stock', params },
    ]);
  });
});
