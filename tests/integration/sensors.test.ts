// Sensors configured on assets (PRD IOT-01, IOT-02, IOT-06; DECISIONS B-88, B-89).

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import { insertAsset, insertSensor, insertSite } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-20T09:00:00.000Z');

let t: TestApp;
let siteA: { id: string; code: string };
let siteB: { id: string; code: string };
let admin: SignedIn;
let manager: SignedIn;
let managerB: SignedIn;
let technician: SignedIn;
let requester: SignedIn;

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db, { code: 'SA' });
  siteB = await insertSite(t.db, { code: 'SB' });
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
    .selectAll()
    .where('entity_id', '=', entityId)
    .orderBy('occurred_at')
    .orderBy('id')
    .execute();
}

function issuePaths(body: { error: { details: { issues: { path: string }[] } } }): string[] {
  return body.error.details.issues.map((i) => i.path).sort();
}

async function assetIn(site: { id: string }, code: string, archived = false) {
  return insertAsset(t.db, { site_id: site.id, code, archived_at: archived ? NOW : null });
}

async function addReading(sensorId: string) {
  await t.db
    .insertInto('readings')
    .values({ sensor_id: sensorId, at: new Date('2026-11-20T08:00:00Z'), value: 1 })
    .execute();
}

describe('POST /api/v1/assets/:id/sensors', () => {
  test('a manager adds a sensor; key lower-cased, unit trimmed; audited; retry returns it', async () => {
    const asset = await assetIn(siteA, 'SN-PUMP');
    const opId = newId();
    const body = { op_id: opId, sensor_key: ' Pressure ', unit: ' bar ', kind: 'gauge' };
    const res = await req('POST', `/assets/${asset.id}/sensors`, manager, body);
    expect(res.statusCode).toBe(201);
    const sensor = res.json();
    expect(sensor).toMatchObject({
      site_id: siteA.id,
      asset_id: asset.id,
      asset_code: 'SN-PUMP',
      sensor_key: 'pressure',
      unit: 'bar',
      kind: 'gauge',
      last_value: null,
      last_at: null,
      has_readings: false,
      version: 1,
      archived_at: null,
      created_at: NOW.toISOString(),
    });
    const events = await auditFor(sensor.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'sensor.create',
      entity_type: 'sensor',
      site_id: siteA.id,
      actor_id: manager.user.id,
      details: { asset_code: 'SN-PUMP', sensor_key: 'pressure', unit: 'bar', kind: 'gauge' },
    });

    const again = await req('POST', `/assets/${asset.id}/sensors`, manager, body);
    expect(again.statusCode).toBe(201);
    expect(again.json().id).toBe(sensor.id);
    expect(await auditFor(sensor.id)).toHaveLength(1);
  });

  test('invalid fields are reported; a used key (archived too) is CODE_TAKEN', async () => {
    const asset = await assetIn(siteA, 'SN-FAN');
    const bad = await req('POST', `/assets/${asset.id}/sensors`, admin, {
      op_id: 'x',
      sensor_key: 'a/b',
      unit: '',
      kind: 'meter',
    });
    expect(bad.statusCode).toBe(400);
    expect(issuePaths(bad.json())).toEqual(['kind', 'op_id', 'sensor_key', 'unit']);
    const extra = await req('POST', `/assets/${asset.id}/sensors`, admin, {
      op_id: newId(),
      sensor_key: 'temp',
      unit: 'C',
      kind: 'gauge',
      name: 'Temperature',
    });
    expect(extra.statusCode).toBe(400);

    await insertSensor(t.db, {
      site_id: siteA.id,
      asset_id: asset.id,
      sensor_key: 'vibration',
      archived_at: NOW,
    });
    const taken = await req('POST', `/assets/${asset.id}/sensors`, admin, {
      op_id: newId(),
      sensor_key: 'VIBRATION',
      unit: 'mm/s',
      kind: 'gauge',
    });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error.code).toBe('CODE_TAKEN');
  });

  test('an archived asset takes no new sensors', async () => {
    const asset = await assetIn(siteA, 'SN-OLD', true);
    const res = await req('POST', `/assets/${asset.id}/sensors`, admin, {
      op_id: newId(),
      sensor_key: 'temp',
      unit: '°C',
      kind: 'gauge',
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('ASSET_ARCHIVED');
  });

  test('technicians and requesters are refused; another site’s asset is not found', async () => {
    const asset = await assetIn(siteA, 'SN-DENY');
    const body = { op_id: newId(), sensor_key: 'temp', unit: '°C', kind: 'gauge' };
    expect((await req('POST', `/assets/${asset.id}/sensors`, technician, body)).statusCode).toBe(
      403,
    );
    expect((await req('POST', `/assets/${asset.id}/sensors`, requester, body)).statusCode).toBe(
      403,
    );
    expect((await req('POST', `/assets/${asset.id}/sensors`, null, body)).statusCode).toBe(401);
    const foreign = await req('POST', `/assets/${asset.id}/sensors`, managerB, body);
    expect(foreign.statusCode).toBe(404);
    const unknown = await req('POST', `/assets/${newId()}/sensors`, admin, body);
    expect(unknown.statusCode).toBe(404);
    const rows = await t.db
      .selectFrom('sensors')
      .select('id')
      .where('asset_id', '=', asset.id)
      .execute();
    expect(rows).toEqual([]);
  });
});

describe('GET /api/v1/assets/:id/sensors', () => {
  test('staff of the site list sensors by key with the latest reading; archived on request', async () => {
    const asset = await assetIn(siteA, 'SN-LIST');
    const temp = await insertSensor(t.db, {
      site_id: siteA.id,
      asset_id: asset.id,
      sensor_key: 'temp',
      unit: '°C',
      last_value: 61.5,
      last_at: new Date('2026-11-20T08:59:00Z'),
    });
    await insertSensor(t.db, { site_id: siteA.id, asset_id: asset.id, sensor_key: 'amps' });
    await insertSensor(t.db, {
      site_id: siteA.id,
      asset_id: asset.id,
      sensor_key: 'old',
      archived_at: NOW,
    });
    await addReading(temp.id);
    for (const who of [admin, manager, technician]) {
      const res = await req('GET', `/assets/${asset.id}/sensors`, who);
      expect(res.statusCode, who.user.role).toBe(200);
      expect(res.json().items.map((s: { sensor_key: string }) => s.sensor_key)).toEqual([
        'amps',
        'temp',
      ]);
    }
    const res = await req('GET', `/assets/${asset.id}/sensors`, technician);
    expect(res.json().items[1]).toMatchObject({
      last_value: 61.5,
      last_at: '2026-11-20T08:59:00.000Z',
      has_readings: true,
    });
    expect(res.json().items[0].has_readings).toBe(false);
    const all = await req('GET', `/assets/${asset.id}/sensors?include_archived=true`, technician);
    expect(all.json().total).toBe(3);

    expect((await req('GET', `/assets/${asset.id}/sensors`, requester)).statusCode).toBe(403);
    expect((await req('GET', `/assets/${asset.id}/sensors`, managerB)).statusCode).toBe(404);
  });
});

describe('GET /api/v1/sensors', () => {
  test('lists the sensors of the user’s sites by asset and key; search, site filter, archived', async () => {
    const pump = await assetIn(siteA, 'GL-PUMP');
    const fan = await assetIn(siteB, 'GL-FAN');
    const gone = await assetIn(siteA, 'GL-GONE', true);
    await insertSensor(t.db, { site_id: siteA.id, asset_id: pump.id, sensor_key: 'glpress' });
    await insertSensor(t.db, { site_id: siteA.id, asset_id: pump.id, sensor_key: 'glamps' });
    await insertSensor(t.db, { site_id: siteB.id, asset_id: fan.id, sensor_key: 'glvib' });
    await insertSensor(t.db, { site_id: siteA.id, asset_id: gone.id, sensor_key: 'gltemp' });
    await insertSensor(t.db, {
      site_id: siteA.id,
      asset_id: pump.id,
      sensor_key: 'glold',
      archived_at: NOW,
    });
    const keys = (res: { json: () => { items: { sensor_key: string }[] } }) =>
      res.json().items.map((s) => s.sensor_key);

    expect(keys(await req('GET', '/sensors?q=gl', admin))).toEqual(['glvib', 'glamps', 'glpress']);
    expect(keys(await req('GET', '/sensors?q=gl', technician))).toEqual(['glamps', 'glpress']);
    expect(keys(await req('GET', '/sensors?q=GL-PUMP', manager))).toEqual(['glamps', 'glpress']);
    expect(keys(await req('GET', '/sensors?q=glv', managerB))).toEqual(['glvib']);
    expect(keys(await req('GET', `/sensors?q=gl&site_id=${siteB.id}`, admin))).toEqual(['glvib']);
    // A foreign site filter finds nothing.
    expect(keys(await req('GET', `/sensors?q=gl&site_id=${siteB.id}`, manager))).toEqual([]);
    expect(keys(await req('GET', '/sensors?q=gl&include_archived=true', technician))).toEqual([
      // Ordered by asset code first: GL-GONE before GL-PUMP.
      'gltemp',
      'glamps',
      'glold',
      'glpress',
    ]);
    expect((await req('GET', '/sensors?q=gl&limit=1&offset=1', admin)).json()).toMatchObject({
      total: 3,
      items: [{ sensor_key: 'glamps' }],
    });
    // Wildcards are literal.
    expect((await req('GET', '/sensors?q=%25', admin)).json().total).toBe(0);
    expect((await req('GET', '/sensors', requester)).statusCode).toBe(403);
    expect((await req('GET', '/sensors', null)).statusCode).toBe(401);
  });
});

describe('PATCH /api/v1/sensors/:id', () => {
  test('changes unit and kind with the right version; audited; no change writes nothing', async () => {
    const asset = await assetIn(siteA, 'SN-EDIT');
    const sensor = await insertSensor(t.db, { site_id: siteA.id, asset_id: asset.id });
    const res = await req('PATCH', `/sensors/${sensor.id}`, manager, {
      version: 1,
      unit: ' kPa ',
      kind: 'counter',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ unit: 'kPa', kind: 'counter', version: 2 });
    const same = await req('PATCH', `/sensors/${sensor.id}`, manager, { version: 2, unit: 'kPa' });
    expect(same.json().version).toBe(2);
    const events = await auditFor(sensor.id);
    expect(events.map((e) => e.action)).toEqual(['sensor.update']);
    expect(events[0]?.details).toMatchObject({
      changes: { unit: { from: 'bar', to: 'kPa' }, kind: { from: 'gauge', to: 'counter' } },
    });

    const stale = await req('PATCH', `/sensors/${sensor.id}`, manager, { version: 1, unit: 'x' });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('VERSION_CONFLICT');
    expect(stale.json().error.details.current.version).toBe(2);

    const empty = await req('PATCH', `/sensors/${sensor.id}`, manager, { version: 2 });
    expect(empty.statusCode).toBe(400);
    const key = await req('PATCH', `/sensors/${sensor.id}`, manager, {
      version: 2,
      sensor_key: 'other',
    });
    expect(key.statusCode).toBe(400);
  });

  test('a sensor with readings or rollups keeps its unit and kind', async () => {
    const asset = await assetIn(siteA, 'SN-USED');
    const raw = await insertSensor(t.db, { site_id: siteA.id, asset_id: asset.id });
    await addReading(raw.id);
    const rolled = await insertSensor(t.db, { site_id: siteA.id, asset_id: asset.id });
    await t.db
      .insertInto('reading_rollups')
      .values({
        sensor_id: rolled.id,
        period: 'day',
        bucket_at: new Date('2026-08-01T00:00:00Z'),
        min: 1,
        max: 1,
        sum: 1,
        count: 1,
      })
      .execute();
    for (const [sensor, change] of [
      [raw, { unit: 'psi' }],
      [rolled, { kind: 'counter' }],
    ] as const) {
      const res = await req('PATCH', `/sensors/${sensor.id}`, admin, { version: 1, ...change });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('SENSOR_HAS_READINGS');
    }
    expect(await auditFor(raw.id)).toEqual([]);
  });

  test('technicians are refused; another site’s sensor is not found', async () => {
    const asset = await assetIn(siteA, 'SN-PDENY');
    const sensor = await insertSensor(t.db, { site_id: siteA.id, asset_id: asset.id });
    const body = { version: 1, unit: 'psi' };
    expect((await req('PATCH', `/sensors/${sensor.id}`, technician, body)).statusCode).toBe(403);
    expect((await req('PATCH', `/sensors/${sensor.id}`, managerB, body)).statusCode).toBe(404);
    expect((await req('PATCH', `/sensors/${newId()}`, admin, body)).statusCode).toBe(404);
  });
});

describe('POST /api/v1/sensors/:id/archive and /restore', () => {
  test('archive and restore are audited once each; repeating changes nothing', async () => {
    const asset = await assetIn(siteA, 'SN-ARCH');
    const sensor = await insertSensor(t.db, { site_id: siteA.id, asset_id: asset.id });
    await addReading(sensor.id);
    const archived = await req('POST', `/sensors/${sensor.id}/archive`, manager);
    expect(archived.statusCode).toBe(200);
    expect(archived.json()).toMatchObject({ archived_at: NOW.toISOString(), version: 2 });
    expect((await req('POST', `/sensors/${sensor.id}/archive`, manager)).json().version).toBe(2);
    const restored = await req('POST', `/sensors/${sensor.id}/restore`, manager);
    expect(restored.json()).toMatchObject({ archived_at: null, version: 3 });
    expect((await auditFor(sensor.id)).map((e) => e.action)).toEqual([
      'sensor.archive',
      'sensor.restore',
    ]);
    // Readings are kept.
    const readings = await t.db
      .selectFrom('readings')
      .select('value')
      .where('sensor_id', '=', sensor.id)
      .execute();
    expect(readings).toHaveLength(1);
  });

  test('technicians are refused; another site’s sensor is not found', async () => {
    const asset = await assetIn(siteA, 'SN-ADENY');
    const sensor = await insertSensor(t.db, { site_id: siteA.id, asset_id: asset.id });
    expect((await req('POST', `/sensors/${sensor.id}/archive`, technician)).statusCode).toBe(403);
    expect((await req('POST', `/sensors/${sensor.id}/archive`, managerB)).statusCode).toBe(404);
    expect((await req('POST', `/sensors/${sensor.id}/restore`, requester)).statusCode).toBe(403);
  });
});
