// The embedded MQTT broker (PRD IOT-01, IOT-03; DECISIONS A-09, B-87, B-91;
// docs/contracts/iot.md §3.2): Aedes in the ManQI process, for ingestion only.
//
// - Sign-in: username = the API key's prefix, password = the whole key. The key is checked
//   again for every message, so a revoked key or a removed site stops it at once.
// - Publish: only under `<prefix>/` (anything else disconnects); every message goes through
//   handleMessage() → ingest() before it is acknowledged (QoS 1), so a database error leaves it
//   unacknowledged and the client sends it again. Unknown or foreign assets are dropped and
//   reported, without disconnecting. The retain flag is ignored; nothing is forwarded.
// - Subscribe: refused (SUBACK 0x80).
// - Packets over 256 KB close the connection (packet-size.ts).
// - TLS only when certificates are configured; then the plain port is not opened.

import net from 'node:net';
import tls from 'node:tls';
import { Aedes, type Client } from 'aedes';
import type { FastifyBaseLogger } from 'fastify';
import { MAX_PAYLOAD_BYTES } from '../../shared/domain/ingest.ts';
import type { Db } from '../db/connection.ts';
import type { IngestRuntime } from '../ingest/runtime.ts';
import { type AuthenticatedKey, authenticateApiKey } from '../modules/api-keys/service.ts';
import { handleMessage } from './messages.ts';
import { createPacketSizeGuard } from './packet-size.ts';

/** CONNACK return code 5 (MQTT 3.1.1): not authorized. */
const NOT_AUTHORIZED = 5;

/** Room for the fixed header fields around a 256 KB payload (topic, message id). */
const MAX_REMAINING_LENGTH = MAX_PAYLOAD_BYTES + 1024;

export type BrokerOptions = {
  db: Db;
  now: () => Date;
  runtime: IngestRuntime;
  prefix: string;
  port: number;
  host?: string;
  /** PEM certificate and key: listen with TLS only. */
  tls: { cert: string | Buffer; key: string | Buffer } | null;
  log: FastifyBaseLogger;
};

export type MqttBroker = {
  /** The port actually listened on (useful with port 0 in tests). */
  port: number;
  listening: () => boolean;
  close: () => Promise<void>;
};

export async function startBroker(options: BrokerOptions): Promise<MqttBroker> {
  const { db, now, runtime, prefix, log } = options;
  /** The key each connected client signed in with, re-checked for every message. */
  const secrets = new WeakMap<Client, string>();

  async function currentKey(client: Client): Promise<AuthenticatedKey | null> {
    const secret = secrets.get(client);
    return secret === undefined ? null : authenticateApiKey({ db, now: now() }, secret);
  }

  const aedes = await Aedes.createBroker({
    authenticate: (client, username, password, done) => {
      const secret = password?.toString('utf8') ?? '';
      authenticateApiKey({ db, now: now() }, secret).then(
        (key) => {
          if (!key || username !== key.prefix) {
            log.warn({ client_id: client.id, username }, 'MQTT sign-in refused');
            const error = Object.assign(new Error('Not authorized'), {
              returnCode: NOT_AUTHORIZED,
            });
            return done(error, null);
          }
          secrets.set(client, secret);
          log.info({ client_id: client.id, api_key: key.prefix }, 'MQTT client connected');
          done(null, true);
        },
        (err: unknown) => {
          log.error({ err }, 'MQTT sign-in failed');
          done(Object.assign(new Error('Server unavailable'), { returnCode: 3 }), null);
        },
      );
    },

    authorizePublish: (client, packet, callback) => {
      // Will messages of clients that are gone: devices have no use for them here.
      if (client === null) return callback(new Error('No client'));
      packet.retain = false;
      currentKey(client)
        .then(async (key) => {
          if (!key) return callback(new Error('The API key is no longer valid'));
          const outcome = await handleMessage(
            { db, now, runtime, prefix },
            { key_id: key.id, site_ids: key.site_ids },
            packet.topic,
            packet.payload as Buffer,
          );
          if (outcome === 'outside') return callback(new Error('Topic outside the prefix'));
          callback(null);
        })
        .catch((err: unknown) => {
          // Not acknowledged: the client sends the message again after reconnecting.
          log.error({ err, client_id: client.id }, 'MQTT message could not be stored');
          callback(err instanceof Error ? err : new Error(String(err)));
        });
    },

    // Ingestion only: no subscriptions, so nothing is ever delivered to devices.
    authorizeSubscribe: (_client, _subscription, callback) => callback(null, null),
    authorizeForward: () => null,
  });

  aedes.on('clientDisconnect', (client) => {
    log.info({ client_id: client.id }, 'MQTT client disconnected');
  });
  aedes.on('clientError', (client, err) => {
    log.info({ client_id: client.id, reason: err.message }, 'MQTT client closed');
  });

  const onConnection = (socket: net.Socket) => {
    aedes.handle(socket);
    // Attached after Aedes' 'readable' listener: it only sees what Aedes reads (see packet-size.ts).
    const guard = createPacketSizeGuard(MAX_REMAINING_LENGTH);
    socket.on('data', (chunk: Buffer) => {
      if (!guard(chunk)) {
        log.warn({ remote: socket.remoteAddress }, 'MQTT packet too large; connection closed');
        socket.destroy();
      }
    });
  };
  const server = options.tls
    ? tls.createServer({ cert: options.tls.cert, key: options.tls.key }, onConnection)
    : net.createServer(onConnection);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host ?? '0.0.0.0', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address() as net.AddressInfo;
  log.info({ port: address.port, tls: options.tls !== null }, 'MQTT broker listening');

  return {
    port: address.port,
    listening: () => server.listening,
    close: async () => {
      // Aedes disconnects its clients first; then the server has no open sockets left.
      await new Promise<void>((resolve) => aedes.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
