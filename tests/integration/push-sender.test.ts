// The Web Push sender (ARCHITECTURE §13, DECISIONS B-68) on PostgreSQL with a fake push
// service: who gets what, at most once, mutes, read and old notifications, dropped and failing
// subscriptions, and the wake-up by the real-time hub when a notification commits.

import { createHash } from 'node:crypto';
import type { Insertable } from 'kysely';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { NotificationsTable } from '../../src/server/db/schema.ts';
import { notify } from '../../src/server/modules/notifications/service.ts';
import {
  createPushSender,
  type PushLogger,
  type PushSender,
  pushJob,
  type SendPush,
} from '../../src/server/push/sender.ts';
import { newId } from '../../src/shared/ids.ts';
import type { PushMessage } from '../../src/shared/schemas/push.ts';
import { insertNotification, insertPushMute, insertPushSubscription } from '../factories.ts';
import { type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-16T09:00:00.000Z');
const CONTACT = 'mailto:maintenance-it@example.test';

type Sent = { endpoint: string; message: PushMessage; urgency: string | undefined };

let t: TestApp;
let sent: Sent[];
/** Endpoint → status the fake push service answers with (default 201). */
let answers: Map<string, number>;
const logs: { level: string; obj: object; msg: string }[] = [];

const log: PushLogger = {
  info: (obj, msg) => logs.push({ level: 'info', obj, msg }),
  warn: (obj, msg) => logs.push({ level: 'warn', obj, msg }),
  error: (obj, msg) => logs.push({ level: 'error', obj, msg }),
};

const fakeSend: SendPush = async (subscription, payload, options) => {
  const status = answers.get(subscription.endpoint) ?? 201;
  if (status >= 400) {
    const { WebPushError } = await import('web-push');
    const err = Object.assign(new WebPushError(), {
      message: `Received unexpected response code ${status}`,
      statusCode: status,
      body: '',
      endpoint: subscription.endpoint,
    });
    throw err;
  }
  sent.push({
    endpoint: subscription.endpoint,
    message: JSON.parse(payload),
    urgency: options.urgency,
  });
  expect(options.vapidDetails.subject).toBe(CONTACT);
  return { statusCode: status, body: '', headers: {} };
};

function sender(contact: string | null = CONTACT): PushSender {
  return createPushSender({ db: t.db, contact, now: () => NOW, send: fakeSend });
}

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
});
afterAll(() => t.close());

function reset() {
  sent = [];
  answers = new Map();
  logs.length = 0;
}

/** Marks everything handled, so each test starts from an empty queue. */
async function drain() {
  await t.db
    .updateTable('notifications')
    .set({ pushed_at: NOW })
    .where('pushed_at', 'is', null)
    .execute();
}

async function subscribed(who: SignedIn) {
  const token = (who.headers.cookie as string).replace('manqi_session=', '');
  const session = await t.db
    .selectFrom('sessions')
    .select('id')
    .where('token_hash', '=', createHash('sha256').update(token).digest('hex'))
    .executeTakeFirstOrThrow();
  return insertPushSubscription(t.db, { session_id: session.id });
}

async function notifyOf(who: SignedIn, overrides: Partial<Insertable<NotificationsTable>> = {}) {
  return insertNotification(t.db, {
    user_id: who.user.id,
    created_at: NOW,
    params: JSON.stringify({ number: 'WO-000042', title: 'Replace seal' }),
    ...overrides,
  });
}

describe('a run', () => {
  test('pushes each new notification to the recipient’s subscriptions, once', async () => {
    reset();
    await drain();
    const who = await signedIn(t.db, 'technician');
    const phone = await subscribed(who);
    const laptop = await subscribed(who);
    const other = await signedIn(t.db, 'technician');
    const theirs = await subscribed(other);
    const n = await notifyOf(who);
    const critical = await notifyOf(other, { kind: 'wo_critical' });

    const result = await sender().run({ now: NOW, log });
    expect(result).toEqual({ claimed: 2, sent: 3, failed: 0, removed: 0 });
    const message: PushMessage = {
      tag: n.id,
      title: 'ManQI',
      body: 'WO-000042 was assigned to you: Replace seal',
      url: `/work-orders/${n.entity_id}`,
    };
    expect(sent).toEqual(
      expect.arrayContaining([
        { endpoint: phone.endpoint, message, urgency: 'normal' },
        { endpoint: laptop.endpoint, message, urgency: 'normal' },
        {
          endpoint: theirs.endpoint,
          message: {
            ...message,
            tag: critical.id,
            body: 'WO-000042 is now Critical: Replace seal',
            url: `/work-orders/${critical.entity_id}`,
          },
          urgency: 'high',
        },
      ]),
    );

    // At most once: a second run finds nothing.
    sent = [];
    expect(await sender().run({ now: NOW, log })).toEqual({
      claimed: 0,
      sent: 0,
      failed: 0,
      removed: 0,
    });
    expect(sent).toEqual([]);
  });

  test('parallel runs never push the same notification twice', async () => {
    reset();
    await drain();
    const who = await signedIn(t.db, 'manager');
    await subscribed(who);
    for (let i = 0; i < 30; i += 1) await notifyOf(who);
    const results = await Promise.all([1, 2, 3].map(() => sender().run({ now: NOW, log })));
    expect(results.reduce((sum, r) => sum + r.claimed, 0)).toBe(30);
    expect(sent).toHaveLength(30);
    expect(new Set(sent.map((s) => s.message.tag)).size).toBe(30);
  });

  test('muted kinds, read and old notifications are handled but not pushed', async () => {
    reset();
    await drain();
    const who = await signedIn(t.db, 'manager');
    await subscribed(who);
    await insertPushMute(t.db, { user_id: who.user.id, kind: 'low_stock' });
    const muted = await notifyOf(who, { kind: 'low_stock', entity_type: 'part' });
    const read = await notifyOf(who, { read_at: NOW });
    const old = await notifyOf(who, { created_at: new Date(NOW.getTime() - 61 * 60 * 1000) });
    const due = await notifyOf(who, { created_at: new Date(NOW.getTime() - 59 * 60 * 1000) });

    const result = await sender().run({ now: NOW, log });
    expect(result).toMatchObject({ claimed: 4, sent: 1 });
    expect(sent.map((s) => s.message.tag)).toEqual([due.id]);
    const left = await t.db
      .selectFrom('notifications')
      .select('id')
      .where('id', 'in', [muted.id, read.id, old.id])
      .where('pushed_at', 'is', null)
      .execute();
    expect(left).toEqual([]);
  });

  test('only live sessions of enabled users; endpoints outside the push services are skipped', async () => {
    reset();
    await drain();
    const expired = await signedIn(t.db, 'technician');
    await subscribed(expired);
    await t.db
      .updateTable('sessions')
      .set({ expires_at: NOW })
      .where('user_id', '=', expired.user.id)
      .execute();
    const disabled = await signedIn(t.db, 'technician');
    await subscribed(disabled);
    await t.db
      .updateTable('users')
      .set({ disabled_at: NOW })
      .where('id', '=', disabled.user.id)
      .execute();
    const planted = await signedIn(t.db, 'technician');
    const sub = await subscribed(planted);
    await t.db
      .updateTable('push_subscriptions')
      .set({ endpoint: 'https://192.168.1.10/admin' })
      .where('id', '=', sub.id)
      .execute();
    for (const who of [expired, disabled, planted]) await notifyOf(who);

    const result = await sender().run({ now: NOW, log });
    expect(result).toEqual({ claimed: 3, sent: 0, failed: 0, removed: 0 });
    expect(sent).toEqual([]);
  });

  test('a dropped subscription (404/410) is removed; other failures are logged by host only', async () => {
    reset();
    await drain();
    const who = await signedIn(t.db, 'technician');
    const gone = await subscribed(who);
    const failing = await subscribed(who);
    const fine = await subscribed(who);
    answers.set(gone.endpoint, 410);
    answers.set(failing.endpoint, 500);
    await notifyOf(who);

    const result = await sender().run({ now: NOW, log });
    expect(result).toEqual({ claimed: 1, sent: 1, failed: 1, removed: 1 });
    expect(sent.map((s) => s.endpoint)).toEqual([fine.endpoint]);
    const rows = await t.db
      .selectFrom('push_subscriptions')
      .select('id')
      .where('id', 'in', [gone.id, failing.id, fine.id])
      .execute();
    expect(rows.map((r) => r.id).sort()).toEqual([failing.id, fine.id].sort());
    const warning = logs.find((l) => l.msg === 'Web Push failed');
    expect(warning?.obj).toEqual({
      status: 500,
      host: 'fcm.googleapis.com',
      message: 'Received unexpected response code 500',
    });
    expect(JSON.stringify(logs)).not.toContain(failing.endpoint);
  });

  test('without a push contact notifications are handled and nothing is sent', async () => {
    reset();
    await drain();
    const who = await signedIn(t.db, 'technician');
    await subscribed(who);
    await notifyOf(who);
    expect(await sender(null).run({ now: NOW, log })).toEqual({
      claimed: 1,
      sent: 0,
      failed: 0,
      removed: 0,
    });
    expect(sent).toEqual([]);
  });

  test('the notifications.push job runs the sender with the scheduler’s clock', async () => {
    reset();
    await drain();
    const who = await signedIn(t.db, 'technician');
    await subscribed(who);
    await notifyOf(who);
    const job = pushJob(sender());
    expect(job).toMatchObject({ name: 'notifications.push', intervalMs: 30_000 });
    await job.run({ db: t.db, now: NOW, log: { ...log, debug: () => {} } });
    expect(sent).toHaveLength(1);
  });
});

describe('kick', () => {
  test('runs soon, coalesces kicks while running, and logs a failed run', async () => {
    reset();
    await drain();
    const who = await signedIn(t.db, 'technician');
    await subscribed(who);
    const s = sender();
    await notifyOf(who);
    s.kick(log);
    s.kick(log);
    await notifyOf(who);
    s.kick(log);
    await s.idle();
    expect(sent).toHaveLength(2);

    const broken = createPushSender({
      db: t.db,
      contact: CONTACT,
      now: () => {
        throw new Error('clock broke');
      },
      send: fakeSend,
    });
    broken.kick(log);
    await broken.idle();
    expect(logs.some((l) => l.level === 'error' && l.msg === 'Web Push run failed')).toBe(true);
  });
});

describe('with the app', () => {
  test('a committed notification is pushed at once, woken by the real-time hub', async () => {
    reset();
    // The app owns its database, so the sender is created right after it and reached through
    // a forwarding object.
    let real: PushSender | undefined;
    const forward: PushSender = {
      run: (ctx) => (real as PushSender).run(ctx),
      kick: (l) => real?.kick(l),
      idle: async () => real?.idle(),
    };
    const app = await createTestApp({ now: () => NOW, push: { sender: forward, enabled: true } });
    try {
      real = createPushSender({ db: app.db, contact: CONTACT, now: () => NOW, send: fakeSend });
      const who = await signedIn(app.db, 'technician');
      const token = (who.headers.cookie as string).replace('manqi_session=', '');
      const session = await app.db
        .selectFrom('sessions')
        .select('id')
        .where('token_hash', '=', createHash('sha256').update(token).digest('hex'))
        .executeTakeFirstOrThrow();
      const sub = await insertPushSubscription(app.db, { session_id: session.id });
      const woId = newId();
      await app.db.transaction().execute((trx) =>
        notify(trx, NOW, {
          user_ids: [who.user.id],
          kind: 'wo_assigned',
          site_id: null,
          entity_type: 'work_order',
          entity_id: woId,
          params: { number: 'WO-000007', title: 'Grease bearings' },
        }),
      );
      await vi.waitFor(() => expect(sent.map((x) => x.endpoint)).toEqual([sub.endpoint]), {
        timeout: 5000,
        interval: 20,
      });
      expect(sent[0]?.message.body).toBe('WO-000007 was assigned to you: Grease bearings');
    } finally {
      await app.close();
    }
  });
});
