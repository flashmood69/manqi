// REST ingestion (PRD IOT-02, IOT-08; docs/contracts/iot.md §1, §2, §5; DECISIONS B-87, B-90).

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import { insertAsset, insertSensor, insertSite } from '../factories.ts';
import { type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const START = new Date('2026-11-20T12:00:00.000Z');

let t: TestApp;
let clock = START;
let siteA: { id: string };
let siteB: { id: string };
let admin: SignedIn;
let manager: SignedIn;
/** Each test gets its own key, so rate limits and reports do not mix. */
let keyCount = 0;

beforeAll(async () => {
  t = await createTestApp({ now: () => clock });
  siteA = await insertSite(t.db, { code: 'GA' });
  siteB = await insertSite(t.db, { code: 'GB' });
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id]);
});
afterAll(() => t.close());

/** A new API key of site A (or `sites`), created through the admin API. */
async function newKey(sites: string[] = [siteA.id]): Promise<{ id: string; secret: string }> {
  keyCount += 1;
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/v1/api-keys',
    headers: admin.headers,
    payload: { op_id: newId(), name: `Gateway ${keyCount}`, site_ids: sites },
  });
  expect(res.statusCode).toBe(201);
  return { id: res.json().api_key.id, secret: res.json().secret };
}

function post(secret: string | null, body: unknown, headers: Record<string, string> = {}) {
  return t.app.inject({
    method: 'POST',
    url: '/api/v1/ingest',
    headers: {
      'content-type': 'application/json',
      ...(secret === null ? {} : { authorization: `Bearer ${secret}` }),
      ...headers,
    },
    payload: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function readingsOf(sensorId: string) {
  const rows = await t.db
    .selectFrom('readings')
    .select(['at', 'value'])
    .where('sensor_id', '=', sensorId)
    .orderBy('at')
    .execute();
  return rows.map((r) => [r.at.toISOString(), r.value]);
}

async function latestOf(sensorId: string) {
  const row = await t.db
    .selectFrom('sensors')
    .select(['last_value', 'last_at'])
    .where('id', '=', sensorId)
    .executeTakeFirstOrThrow();
  return [row.last_at?.toISOString() ?? null, row.last_value];
}

/** An asset in `site` with sensors `keys` (all gauges). */
async function equipment(site: { id: string }, code: string, keys: string[]) {
  const asset = await insertAsset(t.db, { site_id: site.id, code });
  const sensors: Record<string, string> = {};
  for (const key of keys) {
    sensors[key] = (
      await insertSensor(t.db, { site_id: site.id, asset_id: asset.id, sensor_key: key })
    ).id;
  }
  return { asset, sensors };
}

describe('POST /api/v1/ingest: storing readings', () => {
  test('a set and a batch are stored; codes and keys are matched case-insensitively', async () => {
    clock = START;
    const key = await newKey();
    const pump = await equipment(siteA, 'IN-PUMP', ['pressure', 'temp']);
    const one = await post(key.secret, {
      asset: 'in-pump',
      at: '2026-11-20T11:00:00Z',
      readings: { Pressure: 4.2, temp: 61.5 },
    });
    expect(one.statusCode).toBe(200);
    expect(one.json()).toEqual({ accepted: 2, duplicates: 0, rejected: [] });
    const batch = await post(key.secret, [
      { asset: 'IN-PUMP', at: '2026-11-20T11:01:00.250+01:00', readings: { pressure: 4.3 } },
      { asset: 'IN-PUMP', readings: { pressure: 4.4 } },
    ]);
    expect(batch.json()).toEqual({ accepted: 2, duplicates: 0, rejected: [] });
    expect(await readingsOf(pump.sensors.pressure as string)).toEqual([
      ['2026-11-20T10:01:00.250Z', 4.3],
      ['2026-11-20T11:00:00.000Z', 4.2],
      // Without `at`: the server's receipt time.
      ['2026-11-20T12:00:00.000Z', 4.4],
    ]);
    expect(await latestOf(pump.sensors.pressure as string)).toEqual([
      '2026-11-20T12:00:00.000Z',
      4.4,
    ]);
    expect(await latestOf(pump.sensors.temp as string)).toEqual(['2026-11-20T11:00:00.000Z', 61.5]);
    // Readings write no audit events (B-66).
    const audits = await t.db
      .selectFrom('audit_events')
      .select('id')
      .where('entity_type', '=', 'sensor')
      .execute();
    expect(audits).toEqual([]);
  });

  test('duplicates are ignored, first value wins, also within one request; a retry stores nothing twice', async () => {
    clock = START;
    const key = await newKey();
    const fan = await equipment(siteA, 'IN-FAN', ['vib']);
    const body = [
      { asset: 'IN-FAN', at: '2026-11-20T11:00:00Z', readings: { vib: 3.1 } },
      { asset: 'IN-FAN', at: '2026-11-20T11:00:00.000Z', readings: { vib: 9.9 } },
    ];
    expect((await post(key.secret, body)).json()).toEqual({
      accepted: 1,
      duplicates: 1,
      rejected: [],
    });
    expect((await post(key.secret, body)).json()).toEqual({
      accepted: 0,
      duplicates: 2,
      rejected: [],
    });
    expect(await readingsOf(fan.sensors.vib as string)).toEqual([
      ['2026-11-20T11:00:00.000Z', 3.1],
    ]);
  });

  test('an out-of-order reading is stored but does not become the latest value', async () => {
    clock = START;
    const key = await newKey();
    const tank = await equipment(siteA, 'IN-TANK', ['level']);
    await post(key.secret, {
      asset: 'IN-TANK',
      at: '2026-11-20T11:30:00Z',
      readings: { level: 5 },
    });
    const late = await post(key.secret, [
      { asset: 'IN-TANK', at: '2026-11-20T11:00:00Z', readings: { level: 4 } },
      { asset: 'IN-TANK', at: '2026-11-20T11:29:59Z', readings: { level: 4.5 } },
    ]);
    expect(late.json()).toMatchObject({ accepted: 2 });
    expect((await readingsOf(tank.sensors.level as string)).length).toBe(3);
    expect(await latestOf(tank.sensors.level as string)).toEqual(['2026-11-20T11:30:00.000Z', 5]);
  });
});

describe('POST /api/v1/ingest: refused readings (contracts/iot.md §4.2)', () => {
  test('each bad reading or set is reported; the good ones are stored; 200 even with none stored', async () => {
    clock = START;
    const key = await newKey();
    const press = await equipment(siteA, 'IN-PRESS', ['force', 'old']);
    await t.db
      .updateTable('sensors')
      .set({ archived_at: START })
      .where('id', '=', press.sensors.old as string)
      .execute();
    await equipment(siteB, 'IN-FOREIGN', ['force']);
    await insertAsset(t.db, { site_id: siteA.id, code: 'IN-GONE', archived_at: START });

    const res = await post(key.secret, [
      { asset: 'IN-PRESS', readings: { force: 1, missing: 2, old: 3, 'a/b': 4, bad: '5' } },
      { asset: 'IN-PRESS', readings: { force: 'x' } },
      { asset: 'IN-FOREIGN', readings: { force: 1 } },
      { asset: 'IN-GONE', readings: { force: 1 } },
      { asset: 'IN NOPE', readings: { force: 1 } },
      { asset: 'IN-PRESS', at: '2026-11-20T11:00:00', readings: { force: 1, x: 1 } },
      { asset: 'IN-PRESS', at: '2026-11-20T12:05:01Z', readings: { force: 1 } },
      { asset: 'IN-PRESS', at: '2026-08-01T00:00:00Z', readings: { force: 1 } },
    ]);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.accepted).toBe(1);
    expect(body.duplicates).toBe(0);
    expect(
      body.rejected.map(
        (r: { index: number; asset: string; sensor: string | null; code: string }) => [
          r.index,
          r.asset,
          r.sensor,
          r.code,
        ],
      ),
    ).toEqual([
      [0, 'IN-PRESS', 'missing', 'SENSOR_UNKNOWN'],
      [0, 'IN-PRESS', 'old', 'SENSOR_UNKNOWN'],
      [0, 'IN-PRESS', 'a/b', 'SENSOR_UNKNOWN'],
      [0, 'IN-PRESS', 'bad', 'SENSOR_UNKNOWN'],
      [1, 'IN-PRESS', 'force', 'VALUE_INVALID'],
      // Another site's asset reads the same as an unknown one.
      [2, 'IN-FOREIGN', null, 'ASSET_UNKNOWN'],
      [3, 'IN-GONE', null, 'ASSET_UNKNOWN'],
      [4, 'IN NOPE', null, 'ASSET_UNKNOWN'],
      [5, 'IN-PRESS', null, 'AT_INVALID'],
      [6, 'IN-PRESS', null, 'AT_IN_FUTURE'],
      [7, 'IN-PRESS', null, 'AT_TOO_OLD'],
    ]);
    expect(body.rejected[0]).toMatchObject({
      at: START.toISOString(),
      message: 'Sensor "missing" is not configured on asset IN-PRESS.',
    });
    expect(body.rejected[8].at).toBe('2026-11-20T11:00:00');
    expect(body.rejected[9].at).toBe('2026-11-20T12:05:01.000Z');
    expect(await readingsOf(press.sensors.force as string)).toEqual([[START.toISOString(), 1]]);

    const none = await post(key.secret, { asset: 'IN-NOPE', readings: { force: 1 } });
    expect(none.statusCode).toBe(200);
    expect(none.json()).toMatchObject({ accepted: 0, duplicates: 0 });
  });
});

describe('POST /api/v1/ingest: refused requests (§2.3)', () => {
  test('without a valid key: 401, before the body is read', async () => {
    clock = START;
    const key = await newKey();
    const body = { asset: 'X', readings: { a: 1 } };
    for (const res of [
      await post(null, body),
      await post('mq_nope', body),
      await post(`${key.secret}x`, body),
      await post(null, body, { authorization: key.secret }),
      // Not even a JSON body is read without a key.
      await post(null, 'not json', { 'content-type': 'text/plain' }),
    ]) {
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe('UNAUTHENTICATED');
    }
    await t.app.inject({
      method: 'POST',
      url: `/api/v1/api-keys/${key.id}/revoke`,
      headers: admin.headers,
    });
    expect((await post(key.secret, body)).statusCode).toBe(401);
  });

  test('a request with a session cookie is refused, even with a key', async () => {
    const key = await newKey();
    const res = await post(key.secret, { asset: 'X', readings: { a: 1 } }, manager.headers);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('FORBIDDEN');
  });

  test('wrong media type, bad JSON, wrong shape and too much data store nothing', async () => {
    clock = START;
    const key = await newKey();
    const cases: [unknown, Record<string, string>, number, string][] = [
      ['x', { 'content-type': 'text/plain' }, 415, 'UNSUPPORTED_MEDIA_TYPE'],
      ['{"asset":', {}, 400, 'BAD_REQUEST'],
      [{ asset: 'X', readings: {} }, {}, 400, 'VALIDATION_FAILED'],
      [{ asset: 'X', time: 'now', readings: { a: 1 } }, {}, 400, 'VALIDATION_FAILED'],
      [{ readings: { a: 1 } }, {}, 400, 'VALIDATION_FAILED'],
      [{ asset: 'X', at: 1, readings: { a: 1 } }, {}, 400, 'VALIDATION_FAILED'],
      [[], {}, 400, 'VALIDATION_FAILED'],
      [42, {}, 400, 'VALIDATION_FAILED'],
      [
        {
          asset: 'X',
          readings: Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`s${i}`, 1])),
        },
        {},
        400,
        'VALIDATION_FAILED',
      ],
      [{ asset: 'X', readings: { a: 1 }, pad: 'x'.repeat(262_144) }, {}, 413, 'PAYLOAD_TOO_LARGE'],
    ];
    for (const [body, headers, status, code] of cases) {
      // A new second each time, so the rate limit stays out of the way.
      clock = new Date(clock.getTime() + 1000);
      const res = await post(key.secret, body, headers);
      expect(res.statusCode, code).toBe(status);
      expect(res.json().error.code).toBe(code);
    }
    const many = Array.from({ length: 500 }, (_, i) => [`s${i}`, 1]);
    clock = new Date(clock.getTime() + 1000);
    const max = await post(key.secret, { asset: 'X', readings: Object.fromEntries(many) });
    expect(max.statusCode).toBe(200);
  });

  test('the rate per key: 10 a second, then 429 with Retry-After; the next second is fine', async () => {
    clock = new Date('2026-11-20T12:30:00.000Z');
    const key = await newKey();
    const other = await newKey();
    const body = { asset: 'X', readings: { a: 1 } };
    for (let i = 0; i < 10; i += 1) expect((await post(key.secret, body)).statusCode).toBe(200);
    const limited = await post(key.secret, body);
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBe('1');
    expect(limited.json().error.code).toBe('RATE_LIMITED');
    // Another key has its own budget.
    expect((await post(other.secret, body)).statusCode).toBe(200);
    clock = new Date('2026-11-20T12:30:01.000Z');
    expect((await post(key.secret, body)).statusCode).toBe(200);
  });
});

describe('GET /api/v1/api-keys/:id/ingest-report (§5)', () => {
  test('counts and the last rejections, newest first, without values; admins only', async () => {
    clock = new Date('2026-11-20T13:00:00.000Z');
    const key = await newKey();
    await equipment(siteA, 'RP-PUMP', ['flow']);
    const report = () =>
      t.app.inject({
        method: 'GET',
        url: `/api/v1/api-keys/${key.id}/ingest-report`,
        headers: admin.headers,
      });
    expect((await report()).json()).toEqual({
      since: null,
      accepted: 0,
      duplicates: 0,
      rejected: {},
      rate_limited: 0,
      recent: [],
    });
    await post(key.secret, { asset: 'RP-PUMP', readings: { flow: 7, nope: 8 } });
    await post(key.secret, { asset: 'RP-PUMP', readings: { flow: 7 } });
    clock = new Date('2026-11-20T13:00:01.000Z');
    await post(key.secret, { asset: 'RP-NONE', readings: { flow: 7 } });
    // Refused requests use the budget too: 1 + 9 = 10 this second, so the next one is limited.
    for (let i = 0; i < 9; i += 1) await post(key.secret, { asset: 'RP-PUMP', readings: {} });
    await post(key.secret, { asset: 'RP-PUMP', readings: { flow: 1 } });

    const res = await report();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      since: '2026-11-20T13:00:00.000Z',
      accepted: 1,
      duplicates: 1,
      rejected: { SENSOR_UNKNOWN: 1, ASSET_UNKNOWN: 1, RATE_LIMITED: 1 },
      rate_limited: 1,
      recent: [
        {
          occurred_at: '2026-11-20T13:00:01.000Z',
          channel: 'rest',
          code: 'RATE_LIMITED',
          asset: null,
          sensor: null,
          at: null,
          topic: null,
        },
        {
          occurred_at: '2026-11-20T13:00:01.000Z',
          channel: 'rest',
          code: 'ASSET_UNKNOWN',
          asset: 'RP-NONE',
          sensor: null,
          at: '2026-11-20T13:00:01.000Z',
          topic: null,
        },
        {
          occurred_at: '2026-11-20T13:00:00.000Z',
          channel: 'rest',
          code: 'SENSOR_UNKNOWN',
          asset: 'RP-PUMP',
          sensor: 'nope',
          at: '2026-11-20T13:00:00.000Z',
          topic: null,
        },
      ],
    });

    const asManager = await t.app.inject({
      method: 'GET',
      url: `/api/v1/api-keys/${key.id}/ingest-report`,
      headers: manager.headers,
    });
    expect(asManager.statusCode).toBe(403);
    const unknown = await t.app.inject({
      method: 'GET',
      url: `/api/v1/api-keys/${newId()}/ingest-report`,
      headers: admin.headers,
    });
    expect(unknown.statusCode).toBe(404);
  });

  test('the report keeps the last 50 rejections', async () => {
    clock = new Date('2026-11-20T14:00:00.000Z');
    const key = await newKey();
    const readings = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${i}`, 1]));
    await post(key.secret, { asset: 'RP-NONE', readings });
    await post(
      key.secret,
      Array.from({ length: 60 }, () => ({ asset: 'RP-NONE', readings: { a: 1 } })),
    );
    const res = await t.app.inject({
      method: 'GET',
      url: `/api/v1/api-keys/${key.id}/ingest-report`,
      headers: admin.headers,
    });
    expect(res.json().recent).toHaveLength(50);
    expect(res.json().rejected).toEqual({ ASSET_UNKNOWN: 61 });
  });
});
