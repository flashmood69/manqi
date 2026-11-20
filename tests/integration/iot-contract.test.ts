// The IoT contract as tests (PRD IOT-08; docs/contracts/iot.md; DECISIONS B-87). The examples
// are read from the contract itself, so the document and ManQI cannot drift apart unnoticed,
// and every rejection code of §4.2 is sent through REST and MQTT alike: the same mistake must
// give the same code on both channels.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import mqtt, { type MqttClient } from 'mqtt';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createIngestRuntime } from '../../src/server/ingest/runtime.ts';
import { type MqttBroker, startBroker } from '../../src/server/mqtt/broker.ts';
import { newId } from '../../src/shared/ids.ts';
import { insertAsset, insertSensor, insertSite } from '../factories.ts';
import { type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const CONTRACT = readFileSync(
  path.join(import.meta.dirname, '../../docs/contracts/iot.md'),
  'utf8',
);

/** The ```json blocks of the contract, in order. */
function jsonBlocks(): unknown[] {
  return [...CONTRACT.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1] as string));
}

/** The `topic` ← `payload` examples of §3.1. */
function mqttExamples(): [string, string][] {
  const line = CONTRACT.split('\n').find((l) => l.startsWith('- Examples: `manqi/')) ?? '';
  return [...line.matchAll(/`([^`]+)` ← `([^`]+)`/g)].map((m) => [m[1] as string, m[2] as string]);
}

// The contract's examples are dated 2026-11-14 around 10:00 UTC.
let clock = new Date('2026-11-14T10:02:11.418Z');
let t: TestApp;
let broker: MqttBroker;
const runtime = createIngestRuntime();
let admin: SignedIn;
let key: { id: string; prefix: string; secret: string };
let client: MqttClient;
const sensors: Record<string, string> = {};

beforeAll(async () => {
  t = await createTestApp({ now: () => clock });
  const site = await insertSite(t.db, { code: 'CT' });
  admin = await signedIn(t.db, 'admin');
  // The assets and sensors the contract's examples name.
  for (const [code, keys] of [
    ['PUMP-03', ['pressure', 'temperature']],
    ['FAN-12', ['vibration']],
  ] as const) {
    const asset = await insertAsset(t.db, { site_id: site.id, code });
    for (const k of keys) {
      sensors[`${code}/${k}`] = (
        await insertSensor(t.db, { site_id: site.id, asset_id: asset.id, sensor_key: k })
      ).id;
    }
  }
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/v1/api-keys',
    headers: admin.headers,
    payload: { op_id: newId(), name: 'Contract gateway', site_ids: [site.id] },
  });
  key = { id: res.json().api_key.id, prefix: res.json().api_key.prefix, secret: res.json().secret };
  broker = await startBroker({
    db: t.db,
    now: () => clock,
    runtime,
    prefix: 'manqi',
    port: 0,
    host: '127.0.0.1',
    tls: null,
    log: t.app.log,
  });
  client = await mqtt.connectAsync(`mqtt://127.0.0.1:${broker.port}`, {
    username: key.prefix,
    password: key.secret,
    protocolVersion: 4,
    reconnectPeriod: 0,
  });
});
afterAll(async () => {
  client.end(true);
  await broker.close();
  await t.close();
});

/** A new second for every message, so the key's rate never interferes. */
function tick(): void {
  clock = new Date(clock.getTime() + 1000);
}

function rest(body: unknown) {
  tick();
  return t.app.inject({
    method: 'POST',
    url: '/api/v1/ingest',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key.secret}` },
    payload: JSON.stringify(body),
  });
}

/** Publishes with QoS 1 (stored before the acknowledgement) and returns the report's newest entry. */
async function publish(topic: string, payload: string | Buffer) {
  tick();
  const rejections = () =>
    Object.values(runtime.report(key.id).rejected).reduce((n, c) => n + (c ?? 0), 0);
  const before = rejections();
  // Fail fast instead of hanging if the broker drops the connection (no PUBACK then).
  await Promise.race([
    client.publishAsync(topic, payload, { qos: 1 }),
    new Promise((_, reject) =>
      client.once('close', () => reject(new Error(`disconnected after ${topic}`))),
    ),
  ]);
  return rejections() === before ? null : runtime.report(key.id).recent[0];
}

async function countOf(sensor: string) {
  const row = await t.db
    .selectFrom('readings')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .where('sensor_id', '=', sensors[sensor] as string)
    .executeTakeFirstOrThrow();
  return row.n;
}

describe('the contract’s own examples', () => {
  test('it has the examples these tests read', () => {
    expect(jsonBlocks()).toHaveLength(4);
    expect(mqttExamples()).toHaveLength(3);
  });

  test('§2.1: the single set and the batch are stored', async () => {
    const [single, batch] = jsonBlocks();
    expect((await rest(single)).json()).toEqual({ accepted: 2, duplicates: 0, rejected: [] });
    // The batch's first set repeats the single set's pressure: a duplicate, as §1.4 says.
    expect((await rest(batch)).json()).toEqual({ accepted: 2, duplicates: 1, rejected: [] });
    expect(await countOf('PUMP-03/pressure')).toBe(2);
    expect(await countOf('FAN-12/vibration')).toBe(1);
  });

  test('§2.2: the response example is exactly what ManQI answers to such a request', async () => {
    const example = jsonBlocks()[2];
    clock = new Date('2026-11-14T10:02:10.418Z');
    const res = await rest([
      {
        asset: 'PUMP-03',
        at: '2026-11-14T10:02:00Z',
        readings: { pressure: 4.4, temperature: 62 },
      },
      { asset: 'PUMP-03', at: '2026-11-14T10:02:00Z', readings: { pressure: 4.5 } },
      // No `at`: the receipt time, 10:02:11.418 as in the example.
      { asset: 'FAN-12', readings: { vibraton: 3.2, vibration: 3.2 } },
    ]);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(example);
  });

  test('§2.4: the curl example and its answer', async () => {
    const body = /-d '([^']+)'/.exec(CONTRACT)?.[1] as string;
    expect((await rest(JSON.parse(body))).json()).toEqual(jsonBlocks()[3]);
  });

  test('§3.1: the three MQTT examples are stored', async () => {
    const before = await countOf('PUMP-03/pressure');
    clock = new Date('2026-11-14T10:20:00.000Z');
    for (const [topic, payload] of mqttExamples()) {
      expect(await publish(topic, payload), topic).toBeNull();
    }
    // 4.2 at receipt time, plus 4.2 at 10:00 (already stored: a duplicate) and the asset
    // topic's reading at 10:00 (also a duplicate of the first).
    expect(await countOf('PUMP-03/pressure')).toBe(before + 1);
  });
});

describe('§4.2: the same mistake gives the same code on REST and MQTT', () => {
  // Each row: a code, the REST reading set, and the equivalent MQTT topic and payload.
  const cases: [string, Record<string, unknown>, string, string][] = [
    ['ASSET_UNKNOWN', { asset: 'NOPE-1', readings: { pressure: 1 } }, 'manqi/NOPE-1/pressure', '1'],
    [
      'ASSET_UNKNOWN',
      { asset: 'PUMP 03', readings: { pressure: 1 } },
      'manqi/PUMP 03/pressure',
      '1',
    ],
    ['SENSOR_UNKNOWN', { asset: 'PUMP-03', readings: { nope: 1 } }, 'manqi/PUMP-03/nope', '1'],
    ['SENSOR_UNKNOWN', { asset: 'PUMP-03', readings: { 'a.b': 1 } }, 'manqi/PUMP-03/a.b', '1'],
    [
      'VALUE_INVALID',
      { asset: 'PUMP-03', readings: { pressure: '4.2' } },
      'manqi/PUMP-03/pressure',
      '{"v":"4.2"}',
    ],
    [
      'VALUE_INVALID',
      { asset: 'PUMP-03', readings: { pressure: null } },
      'manqi/PUMP-03',
      '{"readings":{"pressure":null}}',
    ],
    [
      'AT_INVALID',
      { asset: 'PUMP-03', at: '2026-11-14T10:00:00', readings: { pressure: 1 } },
      'manqi/PUMP-03/pressure',
      '{"v":1,"at":"2026-11-14T10:00:00"}',
    ],
    [
      'AT_IN_FUTURE',
      { asset: 'PUMP-03', at: '2026-11-15T00:00:00Z', readings: { pressure: 1 } },
      'manqi/PUMP-03/pressure',
      '{"v":1,"at":"2026-11-15T00:00:00Z"}',
    ],
    [
      'AT_TOO_OLD',
      { asset: 'PUMP-03', at: '2026-08-01T00:00:00Z', readings: { pressure: 1 } },
      'manqi/PUMP-03',
      '{"at":"2026-08-01T00:00:00Z","readings":{"pressure":1}}',
    ],
  ];

  test.each(cases)('%s: %j', async (code, set, topic, payload) => {
    clock = new Date('2026-11-14T11:00:00.000Z');
    const viaRest = await rest(set);
    expect(viaRest.statusCode).toBe(200);
    expect(viaRest.json().rejected.map((r: { code: string }) => r.code)).toEqual([code]);
    const viaMqtt = await publish(topic, payload);
    expect(viaMqtt).toMatchObject({ channel: 'mqtt', code, topic });
    expect(client.connected).toBe(true);
  });
});

describe('§3.1: MQTT topic and payload forms', () => {
  test('valid forms are stored, QoS 0 too', async () => {
    clock = new Date('2026-11-14T12:00:00.000Z');
    const before = await countOf('PUMP-03/temperature');
    expect(await publish('manqi/pump-03/Temperature', ' 61.5\n')).toBeNull();
    expect(
      await publish('manqi/PUMP-03', '{"asset":"pump-03","readings":{"temperature":62}}'),
    ).toBeNull();
    tick();
    client.publish('manqi/PUMP-03/temperature', '63', { qos: 0 });
    // QoS 0 has no acknowledgement: wait until it is stored.
    for (let i = 0; i < 100 && (await countOf('PUMP-03/temperature')) < before + 3; i += 1) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(await countOf('PUMP-03/temperature')).toBe(before + 3);
  });

  test.each([
    ['TOPIC_INVALID', 'manqi/PUMP-03/temperature/extra', '1'],
    ['TOPIC_INVALID', 'manqi//temperature', '1'],
    ['PAYLOAD_INVALID', 'manqi/PUMP-03/temperature', '4,2'],
    ['PAYLOAD_INVALID', 'manqi/PUMP-03/temperature', '{"value":4.2}'],
    ['PAYLOAD_INVALID', 'manqi/PUMP-03', '{"asset":"FAN-12","readings":{"vibration":1}}'],
    ['PAYLOAD_INVALID', 'manqi/PUMP-03', '[{"readings":{"temperature":1}}]'],
    [
      'PAYLOAD_INVALID',
      'manqi/PUMP-03',
      JSON.stringify({
        readings: Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`s${i}`, 1])),
      }),
    ],
  ])('%s: %s ← %s', async (code, topic, payload) => {
    expect(await publish(topic, payload)).toMatchObject({ code, topic });
    expect(client.connected).toBe(true);
  });

  test('PAYLOAD_INVALID: bytes that are not UTF-8', async () => {
    expect(await publish('manqi/PUMP-03/temperature', Buffer.from([0xff, 0xfe]))).toMatchObject({
      code: 'PAYLOAD_INVALID',
    });
  });

  test('MQTT itself forbids + and # in a published topic: the broker disconnects', async () => {
    const other = await mqtt.connectAsync(`mqtt://127.0.0.1:${broker.port}`, {
      username: key.prefix,
      password: key.secret,
      protocolVersion: 4,
      reconnectPeriod: 0,
    });
    const closed = new Promise<void>((resolve) => other.once('close', () => resolve()));
    other.publish('manqi/PUMP-03/a+b', '1', { qos: 1 });
    await closed;
    expect(other.connected).toBe(false);
  });

  test('REST refuses what MQTT reports as TOPIC_INVALID or PAYLOAD_INVALID: 400', async () => {
    expect((await rest({ asset: 'PUMP-03', readings: {} })).statusCode).toBe(400);
    expect((await rest({ asset: 'PUMP-03', value: 4.2 })).statusCode).toBe(400);
  });
});
