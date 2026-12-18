// Rule evaluation on ingest (ARCHITECTURE §11, PRD IOT-05, DECISIONS B-08, B-94–B-96): readings
// drive the rules of their sensor in the ingest transaction; firing raises one alert per episode
// and, for `alert_wo` rules, at most one open work order per rule.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createIngestRuntime } from '../../src/server/ingest/runtime.ts';
import { handleMessage } from '../../src/server/mqtt/messages.ts';
import { newId } from '../../src/shared/ids.ts';
import {
  insertAsset,
  insertPmTemplate,
  insertRule,
  insertSensor,
  insertSite,
  insertUser,
  insertUserSite,
} from '../factories.ts';
import { type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const START = new Date('2026-12-18T12:00:00.000Z');
/** An instant `m` minutes after START. */
const min = (m: number) => new Date(START.getTime() + m * 60_000).toISOString();

let t: TestApp;
/** One hour after START, plus a second per request (the key's rate is 10 per second). */
let clock = new Date(START.getTime() + 60 * 60_000);
let site: { id: string };
let otherSite: { id: string };
let admin: SignedIn;
let technician: SignedIn;
let outsider: SignedIn;
let key: string;
let codeCount = 0;

beforeAll(async () => {
  t = await createTestApp({ now: () => clock });
  site = await insertSite(t.db, { code: 'RE' });
  otherSite = await insertSite(t.db, { code: 'RX' });
  admin = await signedIn(t.db, 'admin');
  technician = await signedIn(t.db, 'technician', [site.id]);
  outsider = await signedIn(t.db, 'technician', [otherSite.id]);
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/v1/api-keys',
    headers: admin.headers,
    payload: { op_id: newId(), name: 'Rules gateway', site_ids: [site.id] },
  });
  expect(res.statusCode).toBe(201);
  key = res.json().secret;
});
afterAll(() => t.close());

/** A pump with a `vib` gauge in the test site, and a rule on it. */
async function pumpWithRule(rule: Partial<Parameters<typeof insertRule>[1]> = {}) {
  codeCount += 1;
  const asset = await insertAsset(t.db, { site_id: site.id, code: `RE-PUMP-${codeCount}` });
  const sensor = await insertSensor(t.db, {
    site_id: site.id,
    asset_id: asset.id,
    sensor_key: 'vib',
    unit: 'mm/s',
  });
  const created = await insertRule(t.db, {
    site_id: site.id,
    sensor_id: sensor.id,
    name: 'Vibration high',
    operator: '>',
    threshold: 8.5,
    ...rule,
  });
  return { asset, sensor, rule: created };
}

/** Posts `[minutes after START, value]` readings of the pump's `vib` sensor in one request. */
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
  return res.json();
}

async function ruleState(ruleId: string) {
  const r = await t.db
    .selectFrom('rules')
    .select(['state', 'pending_since', 'evaluated_at', 'version'])
    .where('id', '=', ruleId)
    .executeTakeFirstOrThrow();
  return {
    state: r.state,
    pending_since: r.pending_since?.toISOString() ?? null,
    evaluated_at: r.evaluated_at?.toISOString() ?? null,
    version: r.version,
  };
}

async function alertsOf(ruleId: string) {
  const rows = await t.db
    .selectFrom('alerts')
    .selectAll()
    .where('rule_id', '=', ruleId)
    .orderBy('fired_at')
    .execute();
  return rows.map((a) => ({
    id: a.id,
    fired_at: a.fired_at.toISOString(),
    value: a.value,
    cleared_at: a.cleared_at?.toISOString() ?? null,
    wo_id: a.wo_id,
  }));
}

async function workOrdersOfAsset(assetId: string) {
  return t.db
    .selectFrom('work_orders')
    .selectAll()
    .where('asset_id', '=', assetId)
    .orderBy('created_at')
    .orderBy('id')
    .execute();
}

async function auditsOf(entityType: string, entityId: string) {
  const rows = await t.db
    .selectFrom('audit_events')
    .select(['action', 'actor_type', 'actor_id', 'details'])
    .where('entity_type', '=', entityType)
    .where('entity_id', '=', entityId)
    .orderBy('occurred_at')
    .orderBy('id')
    .execute();
  return rows;
}

describe('evaluation on ingest', () => {
  test('an alert-only rule fires once per episode and clears', async () => {
    const { asset, rule } = await pumpWithRule();
    await send(asset, [
      [0, 7],
      [1, 9.1],
      [2, 9.4],
    ]);
    expect(await ruleState(rule.id)).toEqual({
      state: 'firing',
      pending_since: null,
      evaluated_at: min(2),
      // Evaluation is bookkeeping: it never conflicts with an edit.
      version: 1,
    });
    let alerts = await alertsOf(rule.id);
    expect(alerts).toEqual([
      { id: expect.any(String), fired_at: min(1), value: 9.1, cleared_at: null, wo_id: null },
    ]);
    const firstId = alerts[0]?.id as string;

    // More readings above the threshold do not raise a second alert.
    await send(asset, [
      [3, 10],
      [4, 9],
    ]);
    expect(await alertsOf(rule.id)).toHaveLength(1);

    await send(asset, [[5, 8]]);
    alerts = await alertsOf(rule.id);
    expect(alerts[0]).toMatchObject({ id: firstId, cleared_at: min(5) });
    expect((await ruleState(rule.id)).state).toBe('normal');
    // No work order for an alert-only rule.
    expect(await workOrdersOfAsset(asset.id)).toEqual([]);

    const audits = await auditsOf('alert', firstId);
    expect(audits.map((a) => [a.action, a.actor_type, a.actor_id])).toEqual([
      ['alert.fire', 'system', null],
      ['alert.clear', 'system', null],
    ]);
    expect(audits[0]?.details).toMatchObject({
      rule_id: rule.id,
      fired_at: min(1),
      value: 9.1,
      wo_id: null,
    });
    expect(audits[1]?.details).toMatchObject({ rule_id: rule.id, cleared_at: min(5) });
  });

  test('alert_wo: one alert and one corrective WO; repeats link to the open WO', async () => {
    const { asset, rule } = await pumpWithRule({ action: 'alert_wo', wo_priority: 'high' });
    await send(asset, [[0, 9]]);
    let wos = await workOrdersOfAsset(asset.id);
    expect(wos).toHaveLength(1);
    const wo = wos[0] as (typeof wos)[number];
    let alerts = await alertsOf(rule.id);
    expect(wo).toMatchObject({
      site_id: site.id,
      kind: 'corrective',
      title: 'Vibration high',
      description: '',
      priority: 'high',
      status: 'open',
      assignee_id: null,
      category_id: null,
      due_on: null,
      created_by: null,
      alert_id: alerts[0]?.id,
      pm_schedule_id: null,
      pm_template_id: null,
    });
    expect(alerts[0]?.wo_id).toBe(wo.id);
    const created = await auditsOf('work_order', wo.id);
    expect(created.map((a) => [a.action, a.actor_type])).toEqual([['work_order.create', 'system']]);
    expect(created[0]?.details).toMatchObject({ rule_id: rule.id, alert_id: alerts[0]?.id });

    // More readings: still one WO.
    await send(asset, [
      [1, 9.5],
      [2, 12],
    ]);
    expect(await workOrdersOfAsset(asset.id)).toHaveLength(1);

    // Cleared, then firing again while the WO is still open: a second alert, the same WO.
    await send(asset, [
      [3, 1],
      [4, 9.9],
    ]);
    alerts = await alertsOf(rule.id);
    expect(alerts.map((a) => [a.fired_at, a.cleared_at, a.wo_id])).toEqual([
      [min(0), min(3), wo.id],
      [min(4), null, wo.id],
    ]);
    wos = await workOrdersOfAsset(asset.id);
    expect(wos).toHaveLength(1);

    // In progress and on hold still count as open.
    for (const status of ['in_progress', 'on_hold'] as const) {
      await t.db
        .updateTable('work_orders')
        .set({ status, hold_reason: status === 'on_hold' ? 'parts' : null })
        .where('id', '=', wo.id)
        .execute();
      const at = status === 'in_progress' ? 5 : 7;
      await send(asset, [
        [at, 1],
        [at + 1, 9.9],
      ]);
      expect(await workOrdersOfAsset(asset.id)).toHaveLength(1);
    }

    // Once the WO is completed, the next episode creates a new one.
    await t.db
      .updateTable('work_orders')
      .set({ status: 'completed', hold_reason: null })
      .where('id', '=', wo.id)
      .execute();
    await send(asset, [
      [9, 1],
      [10, 9.9],
    ]);
    wos = await workOrdersOfAsset(asset.id);
    expect(wos).toHaveLength(2);
    alerts = await alertsOf(rule.id);
    const last = alerts[alerts.length - 1];
    expect(wos[1]?.alert_id).toBe(last?.id);
    expect(last?.wo_id).toBe(wos[1]?.id);
  });

  test('a PM template makes preventive work with the template content', async () => {
    const template = await insertPmTemplate(t.db, {
      name: `Bearing service ${newId()}`,
      description: 'Grease and check the bearing.',
      estimated_minutes: 45,
      checklist: JSON.stringify([
        { label: 'Grease bearing', is_required: true },
        { label: 'Check noise', is_required: false },
      ]),
    } as never);
    const { asset, rule } = await pumpWithRule({
      action: 'alert_wo',
      wo_priority: 'medium',
      pm_template_id: template.id,
    });
    await send(asset, [[0, 9]]);
    const [wo] = await workOrdersOfAsset(asset.id);
    expect(wo).toMatchObject({
      kind: 'preventive',
      title: template.name,
      description: 'Grease and check the bearing.',
      estimated_minutes: 45,
      priority: 'medium',
      pm_schedule_id: null,
      pm_template_id: null,
    });
    const steps = await t.db
      .selectFrom('wo_checklist_items')
      .select(['sort_order', 'label', 'is_required'])
      .where('wo_id', '=', wo?.id as string)
      .orderBy('sort_order')
      .execute();
    expect(steps).toEqual([
      { sort_order: 1, label: 'Grease bearing', is_required: true },
      { sort_order: 2, label: 'Check noise', is_required: false },
    ]);
    expect((await auditsOf('work_order', wo?.id as string))[0]?.details).toMatchObject({
      rule_id: rule.id,
      pm_template_id: template.id,
      checklist_steps: 2,
    });
  });

  test('a Critical rule WO notifies the site managers of the WO and the alert (B-11)', async () => {
    const manager = await insertUser(t.db, { role: 'manager' });
    await insertUserSite(t.db, { user_id: manager.id, site_id: site.id });
    const { asset, rule } = await pumpWithRule({ action: 'alert_wo', wo_priority: 'critical' });
    await send(asset, [[0, 9]]);
    const [wo] = await workOrdersOfAsset(asset.id);
    const [alert] = await alertsOf(rule.id);
    const notes = await t.db
      .selectFrom('notifications')
      .select(['kind', 'entity_id'])
      .where('user_id', '=', manager.id)
      .orderBy('kind')
      .execute();
    expect(notes).toEqual([
      { kind: 'alert_fired', entity_id: alert?.id },
      { kind: 'wo_critical', entity_id: wo?.id },
    ]);
  });

  test('a decommissioned asset raises the alert but gets no work order', async () => {
    const { asset, rule } = await pumpWithRule({ action: 'alert_wo', wo_priority: 'low' });
    await t.db
      .updateTable('assets')
      .set({ status: 'decommissioned' })
      .where('id', '=', asset.id)
      .execute();
    await send(asset, [[0, 9]]);
    expect(await alertsOf(rule.id)).toMatchObject([{ fired_at: min(0), wo_id: null }]);
    expect(await workOrdersOfAsset(asset.id)).toEqual([]);
  });

  test('duration: pending across requests, firing once it has held long enough', async () => {
    const { asset, rule } = await pumpWithRule({ duration_s: 300 });
    await send(asset, [[0, 9]]);
    expect(await ruleState(rule.id)).toMatchObject({ state: 'pending', pending_since: min(0) });
    await send(asset, [[4, 9]]);
    expect(await ruleState(rule.id)).toMatchObject({ state: 'pending', pending_since: min(0) });
    expect(await alertsOf(rule.id)).toEqual([]);
    await send(asset, [[5, 9]]);
    expect(await ruleState(rule.id)).toMatchObject({ state: 'firing', pending_since: null });
    expect(await alertsOf(rule.id)).toMatchObject([{ fired_at: min(5) }]);
  });

  test('a batch in any order is evaluated in time order', async () => {
    const { asset, rule } = await pumpWithRule();
    await send(asset, [
      [2, 9.5],
      [0, 9],
      [1, 7],
    ]);
    expect((await alertsOf(rule.id)).map((a) => [a.fired_at, a.value, a.cleared_at])).toEqual([
      [min(0), 9, min(1)],
      [min(2), 9.5, null],
    ]);
  });

  test('out-of-order readings are stored but do not drive rules', async () => {
    const { asset, sensor, rule } = await pumpWithRule();
    await send(asset, [[10, 1]]);
    expect(await ruleState(rule.id)).toMatchObject({ state: 'normal', evaluated_at: min(10) });
    const late = await send(asset, [[5, 99]]);
    expect(late.accepted).toBe(1);
    expect(await alertsOf(rule.id)).toEqual([]);
    expect(await ruleState(rule.id)).toMatchObject({ state: 'normal', evaluated_at: min(10) });

    // A rule added after readings were stored starts at the next in-order reading.
    const later = await insertRule(t.db, {
      site_id: site.id,
      sensor_id: sensor.id,
      operator: '>',
      threshold: 50,
    });
    await send(asset, [[7, 99]]);
    expect(await alertsOf(later.id)).toEqual([]);
    expect((await ruleState(later.id)).evaluated_at).toBeNull();
  });

  test('a retried request changes nothing: the readings are duplicates', async () => {
    const { asset, rule } = await pumpWithRule({ action: 'alert_wo', wo_priority: 'low' });
    const body: [number, number][] = [
      [0, 9],
      [1, 1],
    ];
    await send(asset, body);
    const before = { alerts: await alertsOf(rule.id), rule: await ruleState(rule.id) };
    const again = await send(asset, body);
    expect(again).toMatchObject({ accepted: 0, duplicates: 2 });
    expect(await alertsOf(rule.id)).toEqual(before.alerts);
    expect(await ruleState(rule.id)).toEqual(before.rule);
    expect(await workOrdersOfAsset(asset.id)).toHaveLength(1);
  });

  test('inactive and archived rules are not evaluated; other rules of the sensor are', async () => {
    const { asset, sensor, rule: active } = await pumpWithRule();
    const inactive = await insertRule(t.db, {
      site_id: site.id,
      sensor_id: sensor.id,
      is_active: false,
    });
    const archived = await insertRule(t.db, {
      site_id: site.id,
      sensor_id: sensor.id,
      archived_at: START,
    });
    const low = await insertRule(t.db, {
      site_id: site.id,
      sensor_id: sensor.id,
      operator: '<',
      threshold: 0,
    });
    await send(asset, [[0, 9]]);
    expect(await alertsOf(active.id)).toHaveLength(1);
    expect(await alertsOf(inactive.id)).toEqual([]);
    expect(await alertsOf(archived.id)).toEqual([]);
    expect((await ruleState(inactive.id)).evaluated_at).toBeNull();
    expect((await ruleState(archived.id)).evaluated_at).toBeNull();
    expect(await ruleState(low.id)).toMatchObject({ state: 'normal', evaluated_at: min(0) });
  });

  test('MQTT messages drive rules through the same path', async () => {
    const { asset, rule } = await pumpWithRule();
    const result = await handleMessage(
      { db: t.db, now: () => clock, runtime: createIngestRuntime(), prefix: 'manqi' },
      'external',
      `manqi/${asset.code}/vib`,
      new TextEncoder().encode(JSON.stringify({ v: 9.2, at: min(0) })),
    );
    expect(result).toBe('handled');
    expect(await alertsOf(rule.id)).toMatchObject([{ fired_at: min(0), value: 9.2 }]);
  });
});

describe('GET /api/v1/work-orders/:id/alerts', () => {
  test('the alerts linked to a WO, the one that created it first; same rules as the WO', async () => {
    const { asset, sensor, rule } = await pumpWithRule({ action: 'alert_wo', wo_priority: 'low' });
    await send(asset, [
      [0, 9],
      [1, 1],
      [2, 9.7],
    ]);
    const [wo] = await workOrdersOfAsset(asset.id);
    const alerts = await alertsOf(rule.id);

    const res = await t.app.inject({
      method: 'GET',
      url: `/api/v1/work-orders/${wo?.id}/alerts`,
      headers: technician.headers,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      {
        id: alerts[0]?.id,
        rule_id: rule.id,
        rule_name: 'Vibration high',
        sensor_id: sensor.id,
        sensor_key: 'vib',
        unit: 'mm/s',
        operator: '>',
        threshold: 8.5,
        fired_at: min(0),
        value: 9,
        cleared_at: min(1),
        acknowledged_at: null,
        is_origin: true,
      },
      expect.objectContaining({
        id: alerts[1]?.id,
        value: 9.7,
        cleared_at: null,
        is_origin: false,
      }),
    ]);

    const foreign = await t.app.inject({
      method: 'GET',
      url: `/api/v1/work-orders/${wo?.id}/alerts`,
      headers: outsider.headers,
    });
    expect(foreign.statusCode).toBe(404);
    const unknown = await t.app.inject({
      method: 'GET',
      url: `/api/v1/work-orders/${newId()}/alerts`,
      headers: technician.headers,
    });
    expect(unknown.statusCode).toBe(404);
    const anonymous = await t.app.inject({
      method: 'GET',
      url: `/api/v1/work-orders/${wo?.id}/alerts`,
    });
    expect(anonymous.statusCode).toBe(401);
  });

  test('a WO without alerts has an empty list', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/work-orders',
      headers: technician.headers,
      payload: { op_id: newId(), site_id: site.id, kind: 'corrective', title: 'Manual work' },
    });
    expect(res.statusCode).toBe(201);
    const list = await t.app.inject({
      method: 'GET',
      url: `/api/v1/work-orders/${res.json().id}/alerts`,
      headers: technician.headers,
    });
    expect(list.json()).toEqual([]);
  });
});
