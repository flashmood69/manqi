// External broker mode (PRD IOT-03; DECISIONS A-09, B-91; docs/contracts/iot.md §3.3): ManQI
// connects to Mosquitto, HiveMQ, EMQX… as a client, subscribes to `<prefix>/#` with QoS 1 and
// ingests every message. There is no API key, so no site scope and no rate limit: the broker's
// own authentication and ACLs are the only control (the operator's responsibility).
//
// A fixed client id `manqi` with a persistent session (`clean: false`) lets the broker keep
// QoS 1 messages while ManQI restarts. Each message is stored before it is acknowledged; when
// storing fails, the connection is dropped so the broker delivers the message again.

import type { FastifyBaseLogger } from 'fastify';
import mqtt, { type MqttClient } from 'mqtt';
import type { Db } from '../db/connection.ts';
import type { IngestRuntime } from '../ingest/runtime.ts';
import { handleMessage } from './messages.ts';

export const EXTERNAL_CLIENT_ID = 'manqi';

export type ExternalOptions = {
  db: Db;
  now: () => Date;
  runtime: IngestRuntime;
  prefix: string;
  url: string;
  username: string | null;
  password: string | null;
  log: FastifyBaseLogger;
  /** Seconds between reconnect attempts (tests shorten it). */
  reconnectPeriodMs?: number;
};

export type ExternalClient = {
  connected: () => boolean;
  close: () => Promise<void>;
};

export function startExternal(options: ExternalOptions): ExternalClient {
  const { db, now, runtime, prefix, log } = options;
  const client: MqttClient = mqtt.connect(options.url, {
    clientId: EXTERNAL_CLIENT_ID,
    clean: false,
    protocolVersion: 4,
    reconnectPeriod: options.reconnectPeriodMs ?? 5000,
    ...(options.username === null ? {} : { username: options.username }),
    ...(options.password === null ? {} : { password: options.password }),
  });

  client.on('connect', () => {
    log.info({ url: redact(options.url) }, 'Connected to the external MQTT broker');
    client.subscribe(`${prefix}/#`, { qos: 1 }, (err) => {
      if (err) log.error({ err }, 'Subscribing on the external MQTT broker failed');
    });
  });
  client.on('close', () => log.info('Disconnected from the external MQTT broker'));
  client.on('error', (err) => log.warn({ reason: err.message }, 'External MQTT broker error'));

  // Called for each message before it is acknowledged (mqtt.js backpressure, one at a time).
  client.handleMessage = (packet, done) => {
    handleMessage({ db, now, runtime, prefix }, 'external', packet.topic, packet.payload as Buffer)
      .then(() => done())
      .catch((err: unknown) => {
        log.error({ err }, 'MQTT message could not be stored; reconnecting for redelivery');
        // Not acknowledged; dropping the connection makes the broker send it again.
        client.stream.destroy();
        done();
      });
  };

  return {
    connected: () => client.connected,
    close: () => new Promise<void>((resolve) => client.end(false, {}, () => resolve())),
  };
}

/** The URL without credentials, for logs. */
function redact(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.username = '';
    parsed.password = '';
    return parsed.toString();
  } catch {
    return '(invalid URL)';
  }
}
