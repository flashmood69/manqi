// MQTT ingestion (PRD IOT-01, IOT-03; docs/contracts/iot.md §3; DECISIONS A-09, B-91): a real
// MQTT client against the embedded broker, and the external-broker client against a plain
// Aedes broker standing in for Mosquitto.

import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Aedes } from 'aedes';
import mqtt, { type MqttClient } from 'mqtt';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createIngestRuntime, EXTERNAL_BROKER } from '../../src/server/ingest/runtime.ts';
import { type MqttBroker, startBroker } from '../../src/server/mqtt/broker.ts';
import { startExternal } from '../../src/server/mqtt/external.ts';
import { newId } from '../../src/shared/ids.ts';
import { insertAsset, insertSensor, insertSite } from '../factories.ts';
import { type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const START = new Date('2026-11-20T12:00:00.000Z');

let t: TestApp;
let clock = START;
const runtime = createIngestRuntime();
let broker: MqttBroker;
let siteA: { id: string };
let siteB: { id: string };
let admin: SignedIn;
const clients: MqttClient[] = [];

beforeAll(async () => {
  t = await createTestApp({ now: () => clock });
  siteA = await insertSite(t.db, { code: 'QA' });
  siteB = await insertSite(t.db, { code: 'QB' });
  admin = await signedIn(t.db, 'admin');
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
});
afterAll(async () => {
  for (const c of clients) c.end(true);
  await broker.close();
  await t.close();
});

async function newKey(sites: string[] = [siteA.id]) {
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/v1/api-keys',
    headers: admin.headers,
    payload: { op_id: newId(), name: 'MQTT gateway', site_ids: sites },
  });
  const { api_key, secret } = res.json() as {
    api_key: { id: string; prefix: string };
    secret: string;
  };
  return { id: api_key.id, prefix: api_key.prefix, secret };
}

async function connect(
  key: { prefix: string; secret: string },
  url = `mqtt://127.0.0.1:${broker.port}`,
  extra: mqtt.IClientOptions = {},
): Promise<MqttClient> {
  const client = await mqtt.connectAsync(url, {
    username: key.prefix,
    password: key.secret,
    protocolVersion: 4,
    reconnectPeriod: 0,
    ...extra,
  });
  clients.push(client);
  return client;
}

function closed(client: MqttClient): Promise<void> {
  return new Promise((resolve) => {
    if (!client.connected) return resolve();
    client.once('close', () => resolve());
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

async function equipment(site: { id: string }, code: string, keys: string[]) {
  const asset = await insertAsset(t.db, { site_id: site.id, code });
  const ids: Record<string, string> = {};
  for (const key of keys) {
    ids[key] = (
      await insertSensor(t.db, { site_id: site.id, asset_id: asset.id, sensor_key: key })
    ).id;
  }
  return ids;
}

/** Waits until `check` passes (the external client stores asynchronously). */
async function eventually(check: () => Promise<void>, ms = 5000): Promise<void> {
  const until = Date.now() + ms;
  for (;;) {
    try {
      return await check();
    } catch (err) {
      if (Date.now() > until) throw err;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

describe('embedded broker: sign-in', () => {
  test('the key prefix and the whole key sign in; anything else is not authorized', async () => {
    const key = await newKey();
    const client = await connect(key);
    expect(client.connected).toBe(true);
    for (const wrong of [
      { prefix: key.prefix, secret: `${key.secret}x` },
      { prefix: 'abcdefgh', secret: key.secret },
      { prefix: key.prefix, secret: '' },
    ]) {
      await expect(connect(wrong)).rejects.toMatchObject({ code: 5 });
    }
  });
});

describe('embedded broker: publishing', () => {
  test('the three payload forms are stored before the QoS 1 acknowledgement', async () => {
    clock = START;
    const key = await newKey();
    const ids = await equipment(siteA, 'MQ-PUMP', ['pressure', 'temp']);
    const client = await connect(key);
    await client.publishAsync('manqi/MQ-PUMP/pressure', '4.2', { qos: 1 });
    await client.publishAsync(
      'manqi/mq-pump/Pressure',
      JSON.stringify({ v: 4.3, at: '2026-11-20T11:00:00Z' }),
      { qos: 1 },
    );
    await client.publishAsync(
      'manqi/MQ-PUMP',
      JSON.stringify({ at: '2026-11-20T11:30:00Z', readings: { temp: 61.5, pressure: 4.4 } }),
      { qos: 1, retain: true },
    );
    expect(await readingsOf(ids.pressure as string)).toEqual([
      ['2026-11-20T11:00:00.000Z', 4.3],
      ['2026-11-20T11:30:00.000Z', 4.4],
      ['2026-11-20T12:00:00.000Z', 4.2],
    ]);
    expect(await readingsOf(ids.temp as string)).toEqual([['2026-11-20T11:30:00.000Z', 61.5]]);
    expect(runtime.report(key.id)).toMatchObject({ accepted: 4, duplicates: 0, recent: [] });
  });

  test('foreign assets, bad topics and payloads are dropped and reported; the client stays', async () => {
    clock = new Date('2026-11-20T12:10:00.000Z');
    const key = await newKey();
    const own = await equipment(siteA, 'MQ-OWN', ['flow']);
    await equipment(siteB, 'MQ-FOREIGN', ['flow']);
    const client = await connect(key);
    await client.publishAsync('manqi/MQ-FOREIGN/flow', '1', { qos: 1 });
    await client.publishAsync('manqi/MQ-OWN/flow/extra', '1', { qos: 1 });
    await client.publishAsync('manqi/MQ-OWN/flow', 'one', { qos: 1 });
    await client.publishAsync('manqi/MQ-OWN/nope', '1', { qos: 1 });
    await client.publishAsync('manqi/MQ-OWN/flow', '2', { qos: 1 });
    expect(client.connected).toBe(true);
    expect(await readingsOf(own.flow as string)).toEqual([['2026-11-20T12:10:00.000Z', 2]]);
    const report = runtime.report(key.id);
    expect(report.rejected).toEqual({
      ASSET_UNKNOWN: 1,
      TOPIC_INVALID: 1,
      PAYLOAD_INVALID: 1,
      SENSOR_UNKNOWN: 1,
    });
    expect(report.recent.map((e) => [e.channel, e.code, e.topic])).toEqual([
      ['mqtt', 'SENSOR_UNKNOWN', 'manqi/MQ-OWN/nope'],
      ['mqtt', 'PAYLOAD_INVALID', 'manqi/MQ-OWN/flow'],
      ['mqtt', 'TOPIC_INVALID', 'manqi/MQ-OWN/flow/extra'],
      ['mqtt', 'ASSET_UNKNOWN', 'manqi/MQ-FOREIGN/flow'],
    ]);
  });

  test('a topic outside the prefix disconnects the client', async () => {
    const key = await newKey();
    const client = await connect(key);
    const gone = closed(client);
    client.publish('other/MQ-OWN/flow', '1', { qos: 1 });
    await gone;
    expect(client.connected).toBe(false);
  });

  test('subscriptions are refused', async () => {
    const key = await newKey();
    const client = await connect(key);
    // SUBACK 0x80 (failure); mqtt.js reports it as an error carrying the packet.
    await expect(client.subscribeAsync('manqi/#', { qos: 1 })).rejects.toMatchObject({
      packet: { granted: [128] },
    });
  });

  test('messages count against the key’s rate with REST requests', async () => {
    clock = new Date('2026-11-20T12:20:00.000Z');
    const key = await newKey();
    const ids = await equipment(siteA, 'MQ-RATE', ['n']);
    const client = await connect(key);
    for (let i = 0; i < 11; i += 1) {
      await client.publishAsync(
        'manqi/MQ-RATE',
        JSON.stringify({
          at: `2026-11-20T12:19:${String(i).padStart(2, '0')}Z`,
          readings: { n: i },
        }),
        { qos: 1 },
      );
    }
    expect((await readingsOf(ids.n as string)).length).toBe(10);
    expect(runtime.report(key.id)).toMatchObject({ rate_limited: 1 });
  });

  test('a revoked key is disconnected at its next message', async () => {
    const key = await newKey();
    const client = await connect(key);
    await t.app.inject({
      method: 'POST',
      url: `/api/v1/api-keys/${key.id}/revoke`,
      headers: admin.headers,
    });
    const gone = closed(client);
    client.publish('manqi/MQ-OWN/flow', '1', { qos: 1 });
    await gone;
  });

  test('a packet over 256 KB closes the connection', async () => {
    const key = await newKey();
    const client = await connect(key);
    const gone = closed(client);
    client.publish('manqi/MQ-OWN/flow', 'x'.repeat(300_000), { qos: 0 });
    await gone;
  });
});

describe('embedded broker over TLS', () => {
  test('with certificates it accepts TLS clients only', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'manqi-tls-'));
    try {
      // A throwaway self-signed certificate for this test (openssl is on CI and in Git for Windows).
      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-subj',
          '/CN=localhost',
          '-days',
          '1',
          '-keyout',
          path.join(dir, 'key.pem'),
          '-out',
          path.join(dir, 'cert.pem'),
        ],
        { stdio: 'ignore' },
      );
      const tlsBroker = await startBroker({
        db: t.db,
        now: () => clock,
        runtime,
        prefix: 'manqi',
        port: 0,
        host: '127.0.0.1',
        tls: {
          cert: await readFile(path.join(dir, 'cert.pem')),
          key: await readFile(path.join(dir, 'key.pem')),
        },
        log: t.app.log,
      });
      try {
        const key = await newKey();
        const secure = await connect(key, `mqtts://127.0.0.1:${tlsBroker.port}`, {
          rejectUnauthorized: false,
        });
        expect(secure.connected).toBe(true);
        // A plain MQTT CONNECT on the TLS port is not a TLS handshake: the server hangs up.
        const plain = net.connect(tlsBroker.port, '127.0.0.1');
        const hungUp = new Promise<void>((resolve) => plain.once('close', () => resolve()));
        plain.on('error', () => {});
        plain.write(
          Buffer.from([
            0x10, 0x0c, 0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 0x3c, 0x00, 0x00,
          ]),
        );
        await hungUp;
      } finally {
        await tlsBroker.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('external broker mode', () => {
  test('ManQI subscribes to <prefix>/# and stores any configured asset, with no site scope', async () => {
    clock = new Date('2026-11-20T12:40:00.000Z');
    // A plain broker without authentication, like a local Mosquitto.
    const outside = await Aedes.createBroker();
    const server = net.createServer(outside.handle);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `mqtt://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
    const extRuntime = createIngestRuntime();
    const external = startExternal({
      db: t.db,
      now: () => clock,
      runtime: extRuntime,
      prefix: 'plant',
      url,
      username: null,
      password: null,
      log: t.app.log,
      reconnectPeriodMs: 100,
    });
    const device = await mqtt.connectAsync(url, { protocolVersion: 4, reconnectPeriod: 0 });
    try {
      const a = await equipment(siteA, 'EX-A', ['t']);
      const b = await equipment(siteB, 'EX-B', ['t']);
      await eventually(async () => expect(external.connected()).toBe(true));
      // The subscription is made right after connecting; wait until the broker has it.
      await eventually(async () => {
        await device.publishAsync('plant/EX-A/t', '1', { qos: 1 });
        expect((await readingsOf(a.t as string)).length).toBe(1);
      });
      await device.publishAsync('plant/EX-B/t', '2', { qos: 1 });
      await device.publishAsync('plant/EX-NONE/t', '3', { qos: 1 });
      await eventually(async () => {
        expect(await readingsOf(b.t as string)).toEqual([['2026-11-20T12:40:00.000Z', 2]]);
        expect(extRuntime.report(EXTERNAL_BROKER).rejected).toEqual({ ASSET_UNKNOWN: 1 });
      });
    } finally {
      device.end(true);
      await external.close();
      await new Promise<void>((resolve) => outside.close(() => resolve()));
      server.close();
    }
  });
});
