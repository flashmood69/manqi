// M12 "Done when": the sample publisher (scripts/simulate-sensors.ts) streams to both REST and
// MQTT; the readings arrive and the rollups add up to them.

import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { parseAsset, sampleValue, simulate } from '../../scripts/simulate-sensors.ts';
import { createIngestRuntime } from '../../src/server/ingest/runtime.ts';
import { runRollup } from '../../src/server/jobs/telemetry.ts';
import { type MqttBroker, startBroker } from '../../src/server/mqtt/broker.ts';
import { newId } from '../../src/shared/ids.ts';
import { insertAsset, insertSensor, insertSite } from '../factories.ts';
import { signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

let clock = new Date('2026-11-20T09:58:00.000Z');
let t: TestApp;
let broker: MqttBroker;
let baseUrl: string;
let secret: string;

beforeAll(async () => {
  t = await createTestApp({ now: () => clock });
  const site = await insertSite(t.db, { code: 'SM' });
  for (const [code, keys] of [
    ['SIM-PUMP', ['pressure', 'temperature']],
    ['SIM-FAN', ['vibration']],
  ] as const) {
    const asset = await insertAsset(t.db, { site_id: site.id, code });
    for (const k of keys) {
      await insertSensor(t.db, { site_id: site.id, asset_id: asset.id, sensor_key: k });
    }
  }
  const admin = await signedIn(t.db, 'admin');
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/v1/api-keys',
    headers: admin.headers,
    payload: { op_id: newId(), name: 'Simulator', site_ids: [site.id] },
  });
  secret = res.json().secret;
  await t.app.listen({ port: 0, host: '127.0.0.1' });
  const address = t.app.server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${address.port}`;
  broker = await startBroker({
    db: t.db,
    now: () => clock,
    runtime: createIngestRuntime(),
    prefix: 'manqi',
    port: 0,
    host: '127.0.0.1',
    tls: null,
    log: t.app.log,
  });
});
afterAll(async () => {
  await broker.close();
  await t.close();
});

describe('scripts/simulate-sensors.ts', () => {
  test('streams over REST and MQTT; readings arrive and rollups match them', async () => {
    const lines: string[] = [];
    const result = await simulate({
      url: baseUrl,
      key: secret,
      mqttUrl: `mqtt://127.0.0.1:${broker.port}`,
      prefix: 'manqi',
      assets: [parseAsset('SIM-PUMP:pressure,temperature'), parseAsset('SIM-FAN:vibration')],
      intervalMs: 0,
      count: 6,
      // One minute per tick, shared with ManQI's clock (so the rate limit sees new seconds).
      now: () => {
        clock = new Date(clock.getTime() + 60_000);
        return clock;
      },
      log: (line) => lines.push(line),
    });
    expect(result).toEqual({ rest: 3, mqtt: 3, accepted: 9, rejected: 0 });
    expect(lines.filter((l) => l.includes(' MQTT '))).toHaveLength(3);

    const raw = await sql<{ n: number }>`select count(*)::int as n from readings`.execute(t.db);
    // 6 ticks × 3 sensors, half of them over MQTT.
    expect(raw.rows[0]?.n).toBe(18);

    // The ticks span 09:59–10:04, so two hours and one day; rollups must add up to the readings.
    await runRollup({
      db: t.db,
      now: clock,
      log: { debug() {}, info() {}, warn() {}, error() {} },
    });
    const check = await sql<{ period: string; sum_ok: boolean; count: number }>`
      select r.period, abs(sum(r.sum) - (select sum(value) from readings)) < 1e-6 as sum_ok,
             sum(r.count)::int as count
      from reading_rollups r
      group by r.period
      order by r.period
    `.execute(t.db);
    expect(check.rows).toEqual([
      { period: 'day', sum_ok: true, count: 18 },
      { period: 'hour', sum_ok: true, count: 18 },
    ]);
    const hours = await sql<{ n: number }>`
      select count(distinct bucket_at)::int as n from reading_rollups where period = 'hour'
    `.execute(t.db);
    expect(hours.rows[0]?.n).toBe(2);
  });

  test('a REST-only run, and its argument and value helpers', async () => {
    clock = new Date('2026-11-20T11:00:00.000Z');
    const result = await simulate({
      url: baseUrl,
      key: secret,
      mqttUrl: null,
      prefix: 'manqi',
      assets: [{ asset: 'SIM-FAN', sensors: ['vibration'] }],
      intervalMs: 0,
      count: 2,
      now: () => {
        clock = new Date(clock.getTime() + 60_000);
        return clock;
      },
      log: () => {},
    });
    expect(result).toEqual({ rest: 2, mqtt: 0, accepted: 2, rejected: 0 });
    expect(() => parseAsset('SIM-FAN')).toThrow('--assets entries look like');
    await expect(
      simulate({
        url: baseUrl,
        key: 'not-a-key',
        mqttUrl: null,
        prefix: 'manqi',
        assets: [],
        intervalMs: 0,
        count: 1,
      }),
    ).rejects.toThrow('--key must be an API key');
    const value = sampleValue('pressure', new Date('2026-11-20T06:00:00Z'));
    expect(Number.isFinite(value)).toBe(true);
  });

  test('ManQI refusing the key stops the run with its status', async () => {
    await expect(
      simulate({
        url: baseUrl,
        key: `mq_abcdefgh_${'x'.repeat(43)}`,
        mqttUrl: null,
        prefix: 'manqi',
        assets: [{ asset: 'SIM-FAN', sensors: ['vibration'] }],
        intervalMs: 0,
        count: 1,
        log: () => {},
      }),
    ).rejects.toThrow('REST 401 UNAUTHENTICATED');
  });
});
