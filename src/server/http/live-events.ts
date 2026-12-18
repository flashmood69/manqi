// The real-time hub (ARCHITECTURE §13, DECISIONS A-10, B-66). audit() sends a PostgreSQL
// NOTIFY with every audit row; it is delivered when the transaction commits. The hub listens
// on its own connection (not one of the pool) and passes each change to the open event streams
// whose user may view that record. If the listening connection drops, events may be lost: the
// hub reconnects with backoff and then sends `resync`, so browsers refetch everything.
// Notifications are the one change meant for a single user: their NOTIFY names the recipient
// (notifications/service.ts), and only that user's streams get it.

import type { FastifyBaseLogger } from 'fastify';
import pg from 'pg';
import {
  type Action,
  can,
  PERMISSIONS,
  type PermissionUser,
} from '../../shared/domain/permissions.ts';
import { type LiveEntity, type LiveEvent, liveEventSchema } from '../../shared/schemas/events.ts';
import { CHANGES_CHANNEL } from '../audit.ts';

/**
 * Who receives a change: the users who may view the record (PRD §13). Requesters see only
 * their own requests, and an event does not say whose request it is, so they get none.
 */
const VIEW_ACTION: Record<LiveEntity, Action> = {
  work_order: 'work_orders.view',
  work_request: 'requests.view',
  asset: 'assets.view_basic',
  asset_type: 'asset_types.view',
  lookup: 'lookups.view',
  site: 'sites.view',
  pm_schedule: 'pm.view',
  pm_template: 'pm_templates.view',
  part: 'parts_catalog.view',
  part_stock: 'parts.view',
  stock_movement: 'parts.view',
  sensor: 'sensors.view',
  rule: 'sensors.view',
  alert: 'sensors.view',
  user: 'users.manage',
  api_key: 'api_keys.manage',
  notification: 'notifications.view_own',
};

/** A change from PostgreSQL: the event for browsers and, for notifications, its one recipient. */
export type Change = { event: LiveEvent; recipient: string | null };

/** Whether `user` may receive the change. `resync` goes to everyone. */
export function mayReceive(user: PermissionUser, { event, recipient }: Change): boolean {
  if (event.type === 'resync') return true;
  if (recipient !== null && recipient !== user.id) return false;
  const entity = event.type.slice(0, -'.changed'.length) as LiveEntity;
  const action = VIEW_ACTION[entity];
  if (PERMISSIONS[action].scope === 'global') return can(user, action);
  return can(user, action, { site_id: event.site_id });
}

/**
 * The change of a NOTIFY payload, or null for entity types that are not sent to browsers. A
 * notification must name its recipient, who is not passed on to the browser.
 */
export function changeFromPayload(payload: string | undefined): Change | null {
  let change: { entity?: unknown; id?: unknown; site_id?: unknown; user_id?: unknown };
  try {
    change = JSON.parse(payload ?? '');
  } catch {
    return null;
  }
  const parsed = liveEventSchema.safeParse({
    type: `${String(change.entity)}.changed`,
    id: change.id ?? null,
    site_id: change.site_id ?? null,
  });
  if (!parsed.success || parsed.data.type === 'resync') return null;
  if (parsed.data.type !== 'notification.changed') return { event: parsed.data, recipient: null };
  const recipient = liveEventSchema.shape.id.safeParse(change.user_id);
  if (!recipient.success || recipient.data === null) return null;
  return { event: parsed.data, recipient: recipient.data };
}

export type LiveSubscriber = {
  /** Updated by the stream's session re-check (role and sites may change). */
  user: PermissionUser;
  send: (event: LiveEvent) => void;
  /** Closes the stream (server shutdown). */
  end: () => void;
};

export type LiveEventHub = {
  /** Adds a stream; returns the function that removes it. */
  subscribe: (subscriber: LiveSubscriber) => () => void;
  /** Connects the listener. Never throws: a failed attempt is logged and retried. */
  start: () => Promise<void>;
  /** Ends every stream and the listener. */
  close: () => Promise<void>;
};

const RETRY_FIRST_MS = 1000;
const RETRY_MAX_MS = 30_000;

export function createLiveEventHub(options: {
  databaseUrl: string;
  log: FastifyBaseLogger;
  /** Called with every change after the streams got it (the Web Push sender, B-68). */
  onChange?: (change: Change) => void;
}): LiveEventHub {
  const { log } = options;
  const subscribers = new Set<LiveSubscriber>();
  let client: pg.Client | null = null;
  let connectedBefore = false;
  let closed = false;
  let retryMs = RETRY_FIRST_MS;
  let retryTimer: NodeJS.Timeout | undefined;

  function broadcast(change: Change): void {
    for (const subscriber of subscribers) {
      if (mayReceive(subscriber.user, change)) subscriber.send(change.event);
    }
  }

  function scheduleReconnect(): void {
    if (closed || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      void connect();
    }, retryMs);
    retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
  }

  /** Forgets a broken or finished connection once, and plans the next attempt. */
  function drop(lost: pg.Client): void {
    if (client === lost) client = null;
    if (lost.listenerCount('notification') === 0) return;
    lost.removeAllListeners('notification');
    lost.end().catch(() => {});
    scheduleReconnect();
  }

  async function connect(): Promise<void> {
    if (closed) return;
    const next = new pg.Client({
      connectionString: options.databaseUrl,
      application_name: 'manqi-events',
    });
    next.on('notification', (message) => {
      const change = changeFromPayload(message.payload);
      if (!change) return;
      broadcast(change);
      options.onChange?.(change);
    });
    // Stays attached: an unhandled 'error' would crash the process.
    next.on('error', (err) => {
      log.warn({ err }, 'Real-time listener connection failed; reconnecting');
      drop(next);
    });
    next.on('end', () => drop(next));
    try {
      await next.connect();
      await next.query(`LISTEN ${CHANGES_CHANNEL}`);
    } catch (err) {
      log.warn({ err }, 'Real-time listener cannot connect; retrying');
      drop(next);
      return;
    }
    if (closed) {
      await next.end().catch(() => {});
      return;
    }
    client = next;
    retryMs = RETRY_FIRST_MS;
    if (connectedBefore) {
      log.info('Real-time listener reconnected; clients resync');
      broadcast({ event: { type: 'resync', id: null, site_id: null }, recipient: null });
    }
    connectedBefore = true;
  }

  return {
    subscribe(subscriber) {
      subscribers.add(subscriber);
      return () => {
        subscribers.delete(subscriber);
      };
    },
    start: connect,
    async close() {
      closed = true;
      clearTimeout(retryTimer);
      for (const subscriber of subscribers) subscriber.end();
      subscribers.clear();
      const current = client;
      client = null;
      if (current) {
        current.removeAllListeners('notification');
        await current.end().catch(() => {});
      }
    },
  };
}
