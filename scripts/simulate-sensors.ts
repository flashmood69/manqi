// Sample sensor publisher (M12 "Done when"; docs/contracts/iot.md; DECISIONS B-90, B-91): sends
// gauge readings with a daily wave to ManQI, alternately over REST and MQTT with one API key,
// so an installation (or a gateway integrator) can see both channels work end to end.
//
//   npm run simulate -- --url http://localhost:3000 --key mq_ab12cd34_… \
//     --assets PUMP-03:pressure,temperature FAN-12:vibration \
//     [--mqtt mqtt://localhost:1883] [--prefix manqi] [--interval 60] [--count 0]
//
// The assets and sensors must be configured in ManQI first, in the key's sites. Without
// --mqtt every tick goes over REST. --count 0 (default) runs until stopped (Ctrl+C).
// It prints one line per tick with what was sent and ManQI's answer; never the key.

import { parseArgs } from 'node:util';
import mqtt, { type MqttClient } from 'mqtt';

export type SimulatedAsset = { asset: string; sensors: string[] };

export type SimulateOptions = {
  /** Base URL of ManQI, e.g. http://localhost:3000. */
  url: string;
  /** The API key `mq_<prefix>_<secret>`; also the MQTT password. */
  key: string;
  /** The embedded broker, e.g. mqtt://localhost:1883; null: REST only. */
  mqttUrl: string | null;
  prefix: string;
  assets: SimulatedAsset[];
  intervalMs: number;
  /** Ticks to send; 0 = until stopped. */
  count: number;
  /** The clock (tests pass their own); each tick reads it once. */
  now?: () => Date;
  log?: (line: string) => void;
};

export type SimulateResult = { rest: number; mqtt: number; accepted: number; rejected: number };

/** A plausible value: a daily wave around a base that differs per sensor, plus some noise. */
export function sampleValue(sensor: string, at: Date): number {
  const base = 10 + ([...sensor].reduce((n, c) => n + c.charCodeAt(0), 0) % 90);
  const day = ((at.getTime() % 86_400_000) / 86_400_000) * 2 * Math.PI;
  const value = base * (1 + 0.1 * Math.sin(day)) + (Math.random() - 0.5) * base * 0.02;
  return Math.round(value * 100) / 100;
}

export async function simulate(options: SimulateOptions): Promise<SimulateResult> {
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((line: string) => process.stdout.write(`${line}\n`));
  const prefix = /^mq_([a-z0-9]{8})_/.exec(options.key)?.[1];
  if (!prefix) throw new Error('--key must be an API key mq_<prefix>_<secret>');

  let client: MqttClient | null = null;
  if (options.mqttUrl) {
    client = await mqtt.connectAsync(options.mqttUrl, {
      username: prefix,
      password: options.key,
      protocolVersion: 4,
      reconnectPeriod: 1000,
    });
  }
  const result: SimulateResult = { rest: 0, mqtt: 0, accepted: 0, rejected: 0 };
  try {
    for (let tick = 0; options.count === 0 || tick < options.count; tick += 1) {
      const at = now();
      const sets = options.assets.map(({ asset, sensors }) => ({
        asset,
        at: at.toISOString(),
        readings: Object.fromEntries(sensors.map((s) => [s, sampleValue(s, at)])),
      }));
      if (client && tick % 2 === 1) {
        // MQTT: one message per asset on its asset topic, QoS 1 (stored before the PUBACK).
        for (const set of sets) {
          await client.publishAsync(`${options.prefix}/${set.asset}`, JSON.stringify(set), {
            qos: 1,
          });
        }
        result.mqtt += 1;
        log(`${at.toISOString()} MQTT ${sets.length} message(s) published`);
      } else {
        const res = await fetch(`${options.url.replace(/\/$/, '')}/api/v1/ingest`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${options.key}` },
          body: JSON.stringify(sets),
        });
        const body = (await res.json()) as {
          accepted?: number;
          rejected?: { code: string }[];
          error?: { code: string };
        };
        if (!res.ok) throw new Error(`REST ${res.status} ${body.error?.code ?? ''}`.trim());
        result.rest += 1;
        result.accepted += body.accepted ?? 0;
        result.rejected += body.rejected?.length ?? 0;
        const codes = (body.rejected ?? []).map((r) => r.code).join(', ');
        log(
          `${at.toISOString()} REST accepted ${body.accepted}, rejected ${body.rejected?.length ?? 0}${codes ? ` (${codes})` : ''}`,
        );
      }
      const last = options.count !== 0 && tick === options.count - 1;
      if (!last && options.intervalMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, options.intervalMs));
      }
    }
  } finally {
    await client?.endAsync();
  }
  return result;
}

/** `PUMP-03:pressure,temperature` → { asset, sensors }. */
export function parseAsset(text: string): SimulatedAsset {
  const [asset, list = ''] = text.split(':');
  const sensors = list.split(',').filter((s) => s !== '');
  if (!asset || sensors.length === 0) {
    throw new Error(`--assets entries look like PUMP-03:pressure,temperature (got "${text}")`);
  }
  return { asset, sensors };
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      url: { type: 'string', default: 'http://localhost:3000' },
      key: { type: 'string' },
      assets: { type: 'string', multiple: true },
      mqtt: { type: 'string' },
      prefix: { type: 'string', default: 'manqi' },
      interval: { type: 'string', default: '60' },
      count: { type: 'string', default: '0' },
    },
  });
  try {
    if (!values.key) throw new Error('--key is required');
    const assets = [...(values.assets ?? []), ...positionals].map(parseAsset);
    if (assets.length === 0) throw new Error('--assets is required');
    const result = await simulate({
      url: values.url,
      key: values.key,
      mqttUrl: values.mqtt ?? null,
      prefix: values.prefix,
      assets,
      intervalMs: Number(values.interval) * 1000,
      count: Number(values.count),
    });
    process.stdout.write(`Done: ${JSON.stringify(result)}\n`);
  } catch (err) {
    process.stderr.write(`simulate-sensors: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
