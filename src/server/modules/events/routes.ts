// GET /api/v1/events: the real-time invalidation stream (Server-Sent Events, ARCHITECTURE §13,
// DECISIONS A-10, B-66). Every signed-in role may open it; the hub sends each change only to
// users who may view the record. The stream re-checks its session (without moving the expiry)
// and ends after logout, expiry or when the user is disabled; it adopts changed sites and role.

import { PassThrough } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import type { LiveEvent } from '../../../shared/schemas/events.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import type { LiveEventHub, LiveSubscriber } from '../../http/live-events.ts';
import { currentSessionUser } from '../auth/service.ts';

export type EventsTimings = {
  /** Comment line that keeps proxies from closing an idle stream. */
  heartbeatMs: number;
  /** How often the stream re-reads its session. */
  sessionCheckMs: number;
};

export const DEFAULT_EVENTS_TIMINGS: EventsTimings = {
  heartbeatMs: 25_000,
  sessionCheckMs: 60_000,
};

/** Browsers wait this long before reconnecting a dropped stream. */
const RETRY_MS = 5000;

export async function eventsRoutes(
  app: FastifyInstance,
  options: { db: Db; hub: LiveEventHub; now: () => Date; timings: EventsTimings },
): Promise<void> {
  const { db, hub, timings } = options;

  app.get('/events', async (request, reply) => {
    const user = authorize(request, 'events.subscribe');
    // Set together with request.user by the authentication hook.
    const token = request.sessionToken as string;

    const stream = new PassThrough();
    const subscriber: LiveSubscriber = {
      user,
      send: (event: LiveEvent) => stream.write(`data: ${JSON.stringify(event)}\n\n`),
      end: () => stream.end(),
    };
    const unsubscribe = hub.subscribe(subscriber);
    const heartbeat = setInterval(() => stream.write(': ping\n\n'), timings.heartbeatMs);
    const sessionCheck = setInterval(() => {
      currentSessionUser({ db, now: options.now() }, token).then(
        (current) => {
          if (!current || current.is_password_temporary) stream.end();
          else subscriber.user = current;
        },
        (err: unknown) => request.log.warn({ err }, 'Event stream session check failed'),
      );
    }, timings.sessionCheckMs);

    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearInterval(heartbeat);
      clearInterval(sessionCheck);
      unsubscribe();
    };
    stream.on('close', stop);
    stream.on('end', stop);
    // The browser went away.
    reply.raw.on('close', () => {
      stop();
      stream.destroy();
    });

    stream.write(`retry: ${RETRY_MS}\n\n`);
    return (
      reply
        .header('content-type', 'text/event-stream; charset=utf-8')
        .header('cache-control', 'no-store')
        // nginx and similar proxies must pass events on at once, not buffer them.
        .header('x-accel-buffering', 'no')
        .send(stream)
    );
  });
}
