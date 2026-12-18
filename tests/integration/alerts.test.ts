// The alert log, acknowledging, alert notifications and the dashboard's alerts card (PRD IOT-06;
// DECISIONS B-11, B-72, B-98).

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import {
  insertAlert,
  insertAsset,
  insertRule,
  insertSensor,
  insertSite,
  insertUser,
  insertUserSite,
  insertWorkOrder,
} from '../factories.ts';
import { type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const START = new Date('2026-12-18T12:00:00.000Z');
const min = (m: number) => new Date(START.getTime() + m * 60_000).toISOString();

let t: TestApp;
let clock = new Date(START.getTime() + 60 * 60_000);
let site: { id: string };
let otherSite: { id: string };
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;
let outsider: SignedIn;
let key: string;
let codeCount = 0;

beforeAll(async () => {
  t = await createTestApp({ now: () => clock });
  site = await insertSite(t.db, { code: 'AL' });
  otherSite = await insertSite(t.db, { code: 'AX' });
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [site.id]);
  technician = await signedIn(t.db, 'technician', [site.id]);
  requester = await signedIn(t.db, 'requester', [site.id]);
  outsider = await signedIn(t.db, 'manager', [otherSite.id]);
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/v1/api-keys',
    headers: admin.headers,
    payload: { op_id: newId(), name: 'Alerts gateway', site_ids: [site.id] },
  });
  expect(res.statusCode).toBe(201);
  key = res.json().secret;
});
afterAll(() => t.close());

async function pumpWithRule(siteId: string, rule: Partial<Parameters<typeof insertRule>[1]> = {}) {
  codeCount += 1;
  const asset = await insertAsset(t.db, { site_id: siteId, code: `AL-PUMP-${codeCount}` });
  const sensor = await insertSensor(t.db, {
    site_id: siteId,
    asset_id: asset.id,
    sensor_key: 'vib',
    unit: 'mm/s',
  });
  const created = await insertRule(t.db, {
    site_id: siteId,
    sensor_id: sensor.id,
    name: `Vibration high ${codeCount}`,
    operator: '>',
    threshold: 8.5,
    ...rule,
  });
  return { asset, sensor, rule: created };
}

async function send(asset: { code: string }, readings: [number, number][]) {
  clock = new Date(clock.getTime() + 1000);
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/v1/ingest',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    payload: JSON.stringify(
      readings.map(([m, v]) => ({ asset: asset.code, at: min(m), readings: { vib: v } })),
    ),
  });
  expect(res.statusCode).toBe(200);
  expect(res.json().rejected).toEqual([]);
}

function get(who: SignedIn, url: string) {
  return t.app.inject({ method: 'GET', url: `/api/v1${url}`, headers: who.headers });
}

function acknowledge(who: SignedIn, id: string) {
  return t.app.inject({
    method: 'POST',
    url: `/api/v1/alerts/${id}/acknowledge`,
    headers: who.headers,
  });
}

async function notificationsOf(userId: string, alertId: string) {
  return t.db
    .selectFrom('notifications')
    .select(['kind', 'params', 'site_id'])
    .where('user_id', '=', userId)
    .where('entity_id', '=', alertId)
    .execute();
}

describe('alert log', () => {
  test('lists the alerts of the user sites, newest first, with names and work order', async () => {
    const { asset, rule } = await pumpWithRule(site.id);
    const wo = await insertWorkOrder(t.db, { site_id: site.id, asset_id: asset.id });
    const older = await insertAlert(t.db, {
      site_id: site.id,
      rule_id: rule.id,
      fired_at: new Date(min(1)),
      cleared_at: new Date(min(2)),
      value: 9,
      wo_id: wo.id,
    });
    const newer = await insertAlert(t.db, {
      site_id: site.id,
      rule_id: rule.id,
      fired_at: new Date(min(3)),
      value: 9.4,
    });
    const foreign = await pumpWithRule(otherSite.id);
    await insertAlert(t.db, { site_id: otherSite.id, rule_id: foreign.rule.id });

    const res = await get(technician, `/alerts?view=all&asset_id=${asset.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      total: 2,
      items: [
        expect.objectContaining({ id: newer.id, cleared_at: null, wo_id: null, wo_number: null }),
        expect.objectContaining({
          id: older.id,
          site_code: 'AL',
          asset_id: asset.id,
          asset_code: asset.code,
          rule_id: rule.id,
          rule_name: rule.name,
          sensor_key: 'vib',
          unit: 'mm/s',
          operator: '>',
          threshold: 8.5,
          fired_at: min(1),
          value: 9,
          cleared_at: min(2),
          acknowledged_at: null,
          acknowledged_by: null,
          acknowledged_by_name: null,
          wo_id: wo.id,
          wo_number: wo.number,
        }),
      ],
    });
    // Another site's alerts never show, not even by naming the site.
    const all = await get(technician, '/alerts?view=all&limit=200');
    expect(all.json().items.every((a: { site_id: string }) => a.site_id === site.id)).toBe(true);
    expect((await get(technician, `/alerts?site_id=${otherSite.id}`)).json()).toEqual({
      items: [],
      total: 0,
    });
  });

  test('views: unacknowledged (default), active, all', async () => {
    const { asset, rule } = await pumpWithRule(site.id);
    const open = await insertAlert(t.db, {
      site_id: site.id,
      rule_id: rule.id,
      fired_at: new Date(min(0)),
    });
    const cleared = await insertAlert(t.db, {
      site_id: site.id,
      rule_id: rule.id,
      fired_at: new Date(min(-10)),
      cleared_at: new Date(min(-5)),
    });
    expect((await acknowledge(manager, cleared.id)).statusCode).toBe(200);
    const ids = async (query: string) =>
      (await get(manager, `/alerts?asset_id=${asset.id}${query}`))
        .json()
        .items.map((a: { id: string }) => a.id);
    expect(await ids('')).toEqual([open.id]);
    expect(await ids('&view=active')).toEqual([open.id]);
    expect(await ids('&view=all')).toEqual([open.id, cleared.id]);
  });

  test('exports CSV and JSON with the same filters', async () => {
    const { asset, rule } = await pumpWithRule(site.id);
    await insertAlert(t.db, { site_id: site.id, rule_id: rule.id, value: 9.25 });
    const csv = await get(manager, `/alerts?asset_id=${asset.id}&format=csv`);
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    const lines = csv.body
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n');
    expect(lines[0]).toBe(
      'site,asset,sensor,rule,value,unit,fired_at,cleared_at,acknowledged_at,acknowledged_by,work_order',
    );
    expect(lines.slice(1)).toEqual([
      `AL,${asset.code},vib,${rule.name},9.25,mm/s,2026-11-14T10:00:00.000Z,,,,`,
    ]);
    const json = await get(manager, `/alerts?asset_id=${asset.id}&format=json`);
    expect(json.json().items).toHaveLength(1);
  });

  test('requesters have no alert log; bad filters are refused', async () => {
    expect((await get(requester, '/alerts')).statusCode).toBe(403);
    expect((await get(manager, '/alerts?view=open')).statusCode).toBe(400);
  });
});

describe('acknowledging', () => {
  test('records who and when, once, with an audit event', async () => {
    const { rule } = await pumpWithRule(site.id);
    const alert = await insertAlert(t.db, { site_id: site.id, rule_id: rule.id });
    const res = await acknowledge(technician, alert.id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: alert.id,
      acknowledged_at: clock.toISOString(),
      acknowledged_by: technician.user.id,
    });
    const first = res.json().acknowledged_at;

    // Repeating, even by someone else later, changes nothing.
    clock = new Date(clock.getTime() + 60_000);
    const again = await acknowledge(manager, alert.id);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({
      acknowledged_at: first,
      acknowledged_by: technician.user.id,
    });
    const audits = await t.db
      .selectFrom('audit_events')
      .select(['action', 'actor_id', 'details'])
      .where('entity_id', '=', alert.id)
      .execute();
    expect(audits).toEqual([
      { action: 'alert.acknowledge', actor_id: technician.user.id, details: { rule_id: rule.id } },
    ]);
  });

  test('never touches the rule, the clearing or the work order', async () => {
    const { asset, rule } = await pumpWithRule(site.id, {
      action: 'alert_wo',
      wo_priority: 'high',
    });
    await send(asset, [[1, 9.1]]);
    const alert = await t.db
      .selectFrom('alerts')
      .selectAll()
      .where('rule_id', '=', rule.id)
      .executeTakeFirstOrThrow();
    expect((await acknowledge(manager, alert.id)).statusCode).toBe(200);
    const after = await t.db
      .selectFrom('alerts')
      .selectAll()
      .where('id', '=', alert.id)
      .executeTakeFirstOrThrow();
    expect(after.cleared_at).toBeNull();
    expect(after.wo_id).toBe(alert.wo_id);
    const state = await t.db
      .selectFrom('rules')
      .select('state')
      .where('id', '=', rule.id)
      .executeTakeFirstOrThrow();
    expect(state.state).toBe('firing');
  });

  test('another site, an unknown alert: 404; requesters: 403', async () => {
    const foreign = await pumpWithRule(otherSite.id);
    const alert = await insertAlert(t.db, { site_id: otherSite.id, rule_id: foreign.rule.id });
    expect((await acknowledge(manager, alert.id)).statusCode).toBe(404);
    expect((await acknowledge(manager, newId())).statusCode).toBe(404);
    const { rule } = await pumpWithRule(site.id);
    const own = await insertAlert(t.db, { site_id: site.id, rule_id: rule.id });
    expect((await acknowledge(requester, own.id)).statusCode).toBe(403);
    expect((await acknowledge(outsider, own.id)).statusCode).toBe(404);
    // Admins acknowledge in any site.
    expect((await acknowledge(admin, alert.id)).statusCode).toBe(200);
  });
});

describe('alert fired notifications', () => {
  test('the site managers, with asset and rule; not on clearing', async () => {
    const disabled = await insertUser(t.db, { role: 'manager', disabled_at: START });
    await insertUserSite(t.db, { user_id: disabled.id, site_id: site.id });
    const { asset, rule } = await pumpWithRule(site.id);
    await send(asset, [[1, 9.1]]);
    const alert = await t.db
      .selectFrom('alerts')
      .select('id')
      .where('rule_id', '=', rule.id)
      .executeTakeFirstOrThrow();
    expect(await notificationsOf(manager.user.id, alert.id)).toEqual([
      { kind: 'alert_fired', params: { asset: asset.code, rule: rule.name }, site_id: site.id },
    ]);
    expect(await notificationsOf(technician.user.id, alert.id)).toEqual([]);
    expect(await notificationsOf(disabled.id, alert.id)).toEqual([]);
    expect(await notificationsOf(outsider.user.id, alert.id)).toEqual([]);

    await send(asset, [[2, 1]]);
    const all = await t.db
      .selectFrom('notifications')
      .select('id')
      .where('user_id', '=', manager.user.id)
      .where('entity_id', '=', alert.id)
      .execute();
    expect(all).toHaveLength(1);
  });

  test('a repeat that joins an open work order also tells its assignee', async () => {
    const { asset, rule } = await pumpWithRule(site.id, {
      action: 'alert_wo',
      wo_priority: 'high',
    });
    await send(asset, [[1, 9.1]]);
    const [first] = await t.db
      .selectFrom('alerts')
      .select(['id', 'wo_id'])
      .where('rule_id', '=', rule.id)
      .execute();
    // The new WO has no assignee: only the managers.
    expect(await notificationsOf(technician.user.id, first?.id as string)).toEqual([]);
    await t.db
      .updateTable('work_orders')
      .set({ assignee_id: technician.user.id })
      .where('id', '=', first?.wo_id as string)
      .execute();

    await send(asset, [
      [2, 1],
      [3, 9.6],
    ]);
    const second = await t.db
      .selectFrom('alerts')
      .select(['id', 'wo_id'])
      .where('rule_id', '=', rule.id)
      .where('id', '!=', first?.id as string)
      .executeTakeFirstOrThrow();
    expect(second.wo_id).toBe(first?.wo_id);
    expect(await notificationsOf(technician.user.id, second.id)).toEqual([
      { kind: 'alert_fired', params: { asset: asset.code, rule: rule.name }, site_id: site.id },
    ]);
    expect(await notificationsOf(manager.user.id, second.id)).toHaveLength(1);
  });
});

describe('dashboard alerts card', () => {
  test('counts unacknowledged and active alerts and lists the newest unacknowledged', async () => {
    const card = await insertSite(t.db, { code: 'AD' });
    const viewer = await signedIn(t.db, 'technician', [card.id]);
    const { rule } = await pumpWithRule(card.id);
    const a1 = await insertAlert(t.db, {
      site_id: card.id,
      rule_id: rule.id,
      fired_at: new Date(min(1)),
      cleared_at: new Date(min(2)),
    });
    const a2 = await insertAlert(t.db, {
      site_id: card.id,
      rule_id: rule.id,
      fired_at: new Date(min(3)),
    });
    const a3 = await insertAlert(t.db, {
      site_id: card.id,
      rule_id: rule.id,
      fired_at: new Date(min(0)),
      cleared_at: new Date(min(0.5)),
      acknowledged_at: new Date(min(1)),
      acknowledged_by: viewer.user.id,
    });
    const res = await get(viewer, '/dashboard');
    expect(res.statusCode).toBe(200);
    const { alerts } = res.json();
    expect(alerts.unacknowledged).toBe(2);
    expect(alerts.active).toBe(1);
    expect(alerts.items.map((a: { id: string }) => a.id)).toEqual([a2.id, a1.id]);
    expect(alerts.items.some((a: { id: string }) => a.id === a3.id)).toBe(false);
    // Filtered to a site the user does not have: nothing.
    const none = await get(viewer, `/dashboard?site_id=${site.id}`);
    expect(none.json().alerts).toEqual({ unacknowledged: 0, active: 0, items: [] });
  });
});
