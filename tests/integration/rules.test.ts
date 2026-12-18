// Rule configuration (PRD IOT-04; DECISIONS B-94, B-97): rules on a sensor, read by staff of the
// site, changed by its Admins and Managers. A changed condition, deactivating, archiving the
// rule or archiving its sensor resets the rule to normal and clears its open alert.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import {
  insertAlert,
  insertAsset,
  insertPmTemplate,
  insertRule,
  insertSensor,
  insertSite,
} from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-12-18T09:00:00.000Z');
const EARLIER = new Date('2026-12-18T08:50:00.000Z');

let t: TestApp;
let siteA: { id: string };
let siteB: { id: string };
let admin: SignedIn;
let manager: SignedIn;
let managerB: SignedIn;
let technician: SignedIn;
let requester: SignedIn;
let codeCount = 0;

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db, { code: 'RA' });
  siteB = await insertSite(t.db, { code: 'RB' });
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
});
afterAll(() => t.close());

function req(
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  who: SignedIn | null,
  payload?: Record<string, unknown>,
) {
  return t.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: who ? who.headers : SAME_ORIGIN,
    ...(payload ? { payload } : {}),
  });
}

async function auditFor(entityId: string) {
  return t.db
    .selectFrom('audit_events')
    .select(['action', 'actor_id', 'details'])
    .where('entity_id', '=', entityId)
    .orderBy('occurred_at')
    .orderBy('id')
    .execute();
}

function issuePaths(body: { error: { details: { issues: { path: string }[] } } }): string[] {
  return body.error.details.issues.map((i) => i.path).sort();
}

/** An asset of `site` with a `vib` gauge. */
async function sensorIn(site: { id: string }, options: { archived?: boolean } = {}) {
  codeCount += 1;
  const asset = await insertAsset(t.db, { site_id: site.id, code: `RL-${codeCount}` });
  const sensor = await insertSensor(t.db, {
    site_id: site.id,
    asset_id: asset.id,
    sensor_key: 'vib',
    unit: 'mm/s',
    archived_at: options.archived ? NOW : null,
  });
  return { asset, sensor };
}

/** A rule of `site` that is firing with an open alert. */
async function firingRule(site: { id: string }, overrides: Record<string, unknown> = {}) {
  const { asset, sensor } = await sensorIn(site);
  const rule = await insertRule(t.db, {
    site_id: site.id,
    sensor_id: sensor.id,
    state: 'firing',
    evaluated_at: EARLIER,
    ...overrides,
  });
  const alert = await insertAlert(t.db, { site_id: site.id, rule_id: rule.id, fired_at: EARLIER });
  return { asset, sensor, rule, alert };
}

async function stateOf(ruleId: string) {
  const r = await t.db
    .selectFrom('rules')
    .select(['state', 'pending_since', 'evaluated_at'])
    .where('id', '=', ruleId)
    .executeTakeFirstOrThrow();
  return r;
}

async function clearedAt(alertId: string) {
  const a = await t.db
    .selectFrom('alerts')
    .select('cleared_at')
    .where('id', '=', alertId)
    .executeTakeFirstOrThrow();
  return a.cleared_at;
}

const BASE = { name: 'Vibration high', operator: '>', threshold: 8.5, action: 'alert' };

describe('POST /api/v1/sensors/:id/rules', () => {
  test('a manager adds a rule; defaults; audited; a retry returns the same rule', async () => {
    const { asset, sensor } = await sensorIn(siteA);
    const opId = newId();
    const body = { ...BASE, op_id: opId, duration_s: 300, hysteresis: 0.5 };
    const res = await req('POST', `/sensors/${sensor.id}/rules`, manager, body);
    expect(res.statusCode).toBe(201);
    const rule = res.json();
    expect(rule).toEqual({
      id: expect.any(String),
      site_id: siteA.id,
      asset_id: asset.id,
      sensor_id: sensor.id,
      sensor_key: 'vib',
      unit: 'mm/s',
      name: 'Vibration high',
      operator: '>',
      threshold: 8.5,
      duration_s: 300,
      hysteresis: 0.5,
      action: 'alert',
      wo_priority: null,
      pm_template_id: null,
      pm_template_name: null,
      is_active: true,
      state: 'normal',
      pending_since: null,
      evaluated_at: null,
      version: 1,
      archived_at: null,
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    });
    const again = await req('POST', `/sensors/${sensor.id}/rules`, manager, body);
    expect(again.statusCode).toBe(201);
    expect(again.json().id).toBe(rule.id);
    const audits = await auditFor(rule.id);
    expect(audits).toEqual([
      {
        action: 'rule.create',
        actor_id: manager.user.id,
        details: expect.objectContaining({
          sensor_id: sensor.id,
          sensor_key: 'vib',
          name: 'Vibration high',
          operator: '>',
          threshold: 8.5,
          action: 'alert',
        }),
      },
    ]);
  });

  test('work-order rules: priority required, an active template optional', async () => {
    const { sensor } = await sensorIn(siteA);
    const template = await insertPmTemplate(t.db);
    const archivedTemplate = await insertPmTemplate(t.db, { archived_at: NOW });
    const ok = await req('POST', `/sensors/${sensor.id}/rules`, admin, {
      ...BASE,
      op_id: newId(),
      action: 'alert_wo',
      wo_priority: 'high',
      pm_template_id: template.id,
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({
      action: 'alert_wo',
      wo_priority: 'high',
      pm_template_id: template.id,
      pm_template_name: template.name,
    });

    const cases: [Record<string, unknown>, string[]][] = [
      [{ action: 'alert_wo' }, ['wo_priority']],
      [{ wo_priority: 'high' }, ['wo_priority']],
      [{ pm_template_id: template.id }, ['pm_template_id']],
      [
        { action: 'alert_wo', wo_priority: 'low', pm_template_id: archivedTemplate.id },
        ['pm_template_id'],
      ],
      [{ action: 'alert_wo', wo_priority: 'low', pm_template_id: newId() }, ['pm_template_id']],
      [
        { name: ' ', threshold: 'x', duration_s: 604_801, hysteresis: -1 },
        ['duration_s', 'hysteresis', 'name', 'threshold'],
      ],
    ];
    for (const [change, paths] of cases) {
      const res = await req('POST', `/sensors/${sensor.id}/rules`, manager, {
        ...BASE,
        op_id: newId(),
        ...change,
      });
      expect(res.statusCode, JSON.stringify(change)).toBe(400);
      expect(issuePaths(res.json()), JSON.stringify(change)).toEqual(paths);
    }
  });

  test('an archived sensor or asset takes no new rules', async () => {
    const archived = await sensorIn(siteA, { archived: true });
    const res = await req('POST', `/sensors/${archived.sensor.id}/rules`, manager, {
      ...BASE,
      op_id: newId(),
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('SENSOR_ARCHIVED');

    const { asset, sensor } = await sensorIn(siteA);
    await t.db.updateTable('assets').set({ archived_at: NOW }).where('id', '=', asset.id).execute();
    const onArchivedAsset = await req('POST', `/sensors/${sensor.id}/rules`, manager, {
      ...BASE,
      op_id: newId(),
    });
    expect(onArchivedAsset.statusCode).toBe(409);
    expect(onArchivedAsset.json().error.code).toBe('ASSET_ARCHIVED');
  });

  test('technicians and requesters are refused; another site’s sensor is not found', async () => {
    const { sensor } = await sensorIn(siteA);
    const body = { ...BASE, op_id: newId() };
    expect((await req('POST', `/sensors/${sensor.id}/rules`, technician, body)).statusCode).toBe(
      403,
    );
    expect((await req('POST', `/sensors/${sensor.id}/rules`, requester, body)).statusCode).toBe(
      403,
    );
    expect((await req('POST', `/sensors/${sensor.id}/rules`, null, body)).statusCode).toBe(401);
    const foreign = await req('POST', `/sensors/${sensor.id}/rules`, managerB, body);
    expect(foreign.statusCode).toBe(404);
    const unknown = await req('POST', `/sensors/${newId()}/rules`, manager, body);
    expect(unknown.statusCode).toBe(404);
  });
});

describe('GET /api/v1/assets/:id/rules', () => {
  test('staff of the site list the rules of the asset’s sensors; archived on request', async () => {
    const { asset, sensor } = await sensorIn(siteA);
    const temp = await insertSensor(t.db, {
      site_id: siteA.id,
      asset_id: asset.id,
      sensor_key: 'temp',
    });
    const b = await insertRule(t.db, { site_id: siteA.id, sensor_id: sensor.id, name: 'B' });
    const a = await insertRule(t.db, { site_id: siteA.id, sensor_id: sensor.id, name: 'A' });
    const onTemp = await insertRule(t.db, { site_id: siteA.id, sensor_id: temp.id, name: 'A' });
    const archived = await insertRule(t.db, {
      site_id: siteA.id,
      sensor_id: sensor.id,
      name: 'C',
      archived_at: NOW,
    });
    // Another asset's rule is not listed.
    const other = await sensorIn(siteA);
    await insertRule(t.db, { site_id: siteA.id, sensor_id: other.sensor.id });

    const res = await req('GET', `/assets/${asset.id}/rules`, technician);
    expect(res.statusCode).toBe(200);
    // By sensor key, then name.
    expect(res.json().items.map((r: { id: string }) => r.id)).toEqual([onTemp.id, a.id, b.id]);
    expect(res.json().total).toBe(3);
    const all = await req('GET', `/assets/${asset.id}/rules?include_archived=true`, manager);
    expect(all.json().items.map((r: { id: string }) => r.id)).toEqual([
      onTemp.id,
      a.id,
      b.id,
      archived.id,
    ]);

    expect((await req('GET', `/assets/${asset.id}/rules`, requester)).statusCode).toBe(403);
    expect((await req('GET', `/assets/${asset.id}/rules`, managerB)).statusCode).toBe(404);
    expect((await req('GET', `/assets/${newId()}/rules`, manager)).statusCode).toBe(404);
  });
});

describe('PATCH /api/v1/rules/:id', () => {
  test('renaming keeps the state; the version must match; audited with the changes', async () => {
    const { rule, alert } = await firingRule(siteA);
    const stale = await req('PATCH', `/rules/${rule.id}`, manager, { version: 2, name: 'X' });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('VERSION_CONFLICT');

    const res = await req('PATCH', `/rules/${rule.id}`, manager, {
      version: 1,
      name: 'Pump vibration',
      action: 'alert_wo',
      wo_priority: 'critical',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      name: 'Pump vibration',
      action: 'alert_wo',
      wo_priority: 'critical',
      state: 'firing',
      version: 2,
      updated_at: NOW.toISOString(),
    });
    expect(await clearedAt(alert.id)).toBeNull();
    const audits = await auditFor(rule.id);
    expect(audits.map((a) => a.action)).toEqual(['rule.update']);
    expect(audits[0]?.details).toEqual({
      name: 'Pump vibration',
      sensor_key: 'vib',
      changes: {
        name: { from: rule.name, to: 'Pump vibration' },
        action: { from: 'alert', to: 'alert_wo' },
        wo_priority: { from: null, to: 'critical' },
      },
      reset: false,
    });

    // Sending the current values changes nothing.
    const same = await req('PATCH', `/rules/${rule.id}`, manager, {
      version: 2,
      name: 'Pump vibration',
    });
    expect(same.json().version).toBe(2);
    expect(await auditFor(rule.id)).toHaveLength(1);
  });

  test('the merged rule is checked: priority and template must fit the action', async () => {
    const { rule } = await firingRule(siteA);
    const missing = await req('PATCH', `/rules/${rule.id}`, manager, {
      version: 1,
      action: 'alert_wo',
    });
    expect(missing.statusCode).toBe(400);
    expect(issuePaths(missing.json())).toEqual(['wo_priority']);
    const archivedTemplate = await insertPmTemplate(t.db, { archived_at: NOW });
    const archived = await req('PATCH', `/rules/${rule.id}`, manager, {
      version: 1,
      action: 'alert_wo',
      wo_priority: 'low',
      pm_template_id: archivedTemplate.id,
    });
    expect(issuePaths(archived.json())).toEqual(['pm_template_id']);
  });

  test('an unchanged archived template may stay on the rule', async () => {
    const template = await insertPmTemplate(t.db);
    const { sensor } = await sensorIn(siteA);
    const rule = await insertRule(t.db, {
      site_id: siteA.id,
      sensor_id: sensor.id,
      action: 'alert_wo',
      wo_priority: 'low',
      pm_template_id: template.id,
    });
    await t.db
      .updateTable('pm_templates')
      .set({ archived_at: NOW })
      .where('id', '=', template.id)
      .execute();
    const res = await req('PATCH', `/rules/${rule.id}`, manager, { version: 1, name: 'Renamed' });
    expect(res.statusCode).toBe(200);
    expect(res.json().pm_template_id).toBe(template.id);
  });

  test('a changed condition resets the rule and clears its open alert at the change', async () => {
    for (const change of [
      { threshold: 9 },
      { operator: '>=' },
      { duration_s: 60 },
      { hysteresis: 0.2 },
    ]) {
      const { rule, alert } = await firingRule(siteA);
      const res = await req('PATCH', `/rules/${rule.id}`, manager, { version: 1, ...change });
      expect(res.statusCode, JSON.stringify(change)).toBe(200);
      expect(res.json()).toMatchObject({ state: 'normal', pending_since: null });
      expect(await stateOf(rule.id)).toEqual({
        state: 'normal',
        pending_since: null,
        evaluated_at: EARLIER,
      });
      expect(await clearedAt(alert.id)).toEqual(NOW);
      const audits = await auditFor(alert.id);
      expect(audits.map((a) => [a.action, a.actor_id])).toEqual([['alert.clear', manager.user.id]]);
      expect(audits[0]?.details).toMatchObject({ rule_id: rule.id, reason: 'rule_changed' });
      expect((await auditFor(rule.id))[0]?.details).toMatchObject({ reset: true });
    }
  });

  test('a pending rule is reset by a changed condition; nothing to clear', async () => {
    const { sensor } = await sensorIn(siteA);
    const rule = await insertRule(t.db, {
      site_id: siteA.id,
      sensor_id: sensor.id,
      state: 'pending',
      pending_since: EARLIER,
      evaluated_at: EARLIER,
      duration_s: 600,
    });
    const res = await req('PATCH', `/rules/${rule.id}`, manager, { version: 1, duration_s: 900 });
    expect(res.json()).toMatchObject({ state: 'normal', pending_since: null });
  });

  test('deactivating resets and clears; activating again starts from the next reading', async () => {
    const { rule, alert } = await firingRule(siteA);
    const off = await req('PATCH', `/rules/${rule.id}`, manager, { version: 1, is_active: false });
    expect(off.json()).toMatchObject({ is_active: false, state: 'normal' });
    expect(await clearedAt(alert.id)).toEqual(NOW);
    expect((await auditFor(alert.id))[0]?.details).toMatchObject({ reason: 'rule_deactivated' });

    const on = await req('PATCH', `/rules/${rule.id}`, manager, { version: 2, is_active: true });
    expect(on.json()).toMatchObject({ is_active: true, state: 'normal', version: 3 });
    expect(await stateOf(rule.id)).toMatchObject({ evaluated_at: EARLIER });
  });

  test('an alert that fired ahead of the clock is cleared no earlier than it fired', async () => {
    const ahead = new Date(NOW.getTime() + 3 * 60_000);
    const { sensor } = await sensorIn(siteA);
    const rule = await insertRule(t.db, {
      site_id: siteA.id,
      sensor_id: sensor.id,
      state: 'firing',
      evaluated_at: ahead,
    });
    const alert = await insertAlert(t.db, { site_id: siteA.id, rule_id: rule.id, fired_at: ahead });
    const res = await req('PATCH', `/rules/${rule.id}`, manager, { version: 1, threshold: 20 });
    expect(res.statusCode).toBe(200);
    expect(await clearedAt(alert.id)).toEqual(ahead);
  });

  test('technicians are refused; another site’s rule is not found', async () => {
    const { rule } = await firingRule(siteA);
    const body = { version: 1, name: 'X' };
    expect((await req('PATCH', `/rules/${rule.id}`, technician, body)).statusCode).toBe(403);
    expect((await req('PATCH', `/rules/${rule.id}`, managerB, body)).statusCode).toBe(404);
    expect((await req('PATCH', `/rules/${newId()}`, manager, body)).statusCode).toBe(404);
    expect((await req('PATCH', `/rules/${rule.id}`, manager, { version: 1 })).statusCode).toBe(400);
  });
});

describe('POST /api/v1/rules/:id/archive and /restore', () => {
  test('archiving resets and clears; repeating changes nothing; restore', async () => {
    const { rule, alert } = await firingRule(siteA);
    const archived = await req('POST', `/rules/${rule.id}/archive`, manager);
    expect(archived.statusCode).toBe(200);
    expect(archived.json()).toMatchObject({
      archived_at: NOW.toISOString(),
      state: 'normal',
      version: 2,
    });
    expect(await clearedAt(alert.id)).toEqual(NOW);
    expect((await auditFor(alert.id))[0]?.details).toMatchObject({ reason: 'rule_archived' });
    const again = await req('POST', `/rules/${rule.id}/archive`, manager);
    expect(again.json().version).toBe(2);

    const restored = await req('POST', `/rules/${rule.id}/restore`, manager);
    expect(restored.json()).toMatchObject({ archived_at: null, state: 'normal', version: 3 });
    await req('POST', `/rules/${rule.id}/restore`, manager);
    expect((await auditFor(rule.id)).map((a) => a.action)).toEqual([
      'rule.archive',
      'rule.restore',
    ]);
  });

  test('technicians are refused; another site’s rule is not found', async () => {
    const { rule } = await firingRule(siteA);
    expect((await req('POST', `/rules/${rule.id}/archive`, technician)).statusCode).toBe(403);
    expect((await req('POST', `/rules/${rule.id}/restore`, managerB)).statusCode).toBe(404);
  });
});

describe('archiving a sensor (B-97)', () => {
  test('resets its rules and clears their open alerts; the rules stay active', async () => {
    const { sensor, rule, alert } = await firingRule(siteA);
    const res = await req('POST', `/sensors/${sensor.id}/archive`, manager);
    expect(res.statusCode).toBe(200);
    expect(await stateOf(rule.id)).toMatchObject({ state: 'normal' });
    expect(await clearedAt(alert.id)).toEqual(NOW);
    expect((await auditFor(alert.id))[0]?.details).toMatchObject({ reason: 'sensor_archived' });
    const rules = await req('GET', `/assets/${sensor.asset_id}/rules`, manager);
    expect(rules.json().items).toMatchObject([{ id: rule.id, is_active: true, archived_at: null }]);
  });
});
