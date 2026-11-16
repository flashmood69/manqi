// /api/v1/push (ARCHITECTURE §13, DECISIONS B-11, B-68): the VAPID public key, this browser's
// subscription (only known push services; tied to the session) and the muted event types.
// Personal preferences: no audit events. Sending is tested in push-sender.test.ts.

import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { PushSender } from '../../src/server/push/sender.ts';
import { VAPID_KEY } from '../../src/server/push/vapid.ts';
import { insertPushMute, insertPushSubscription } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-16T09:00:00.000Z');
const KEYS = {
  p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
  auth: 'tBHItJI5svbpez7KI4CCXg',
};

let t: TestApp;
let off: TestApp;

/** These tests only need push switched on; sending is tested in push-sender.test.ts. */
const IDLE_SENDER: PushSender = {
  run: async () => ({ claimed: 0, sent: 0, failed: 0, removed: 0 }),
  kick: () => {},
  idle: async () => {},
};

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW, push: { sender: IDLE_SENDER, enabled: true } });
  off = await createTestApp({ now: () => NOW });
});
afterAll(async () => {
  await t.close();
  await off.close();
});

function req(
  app: TestApp,
  method: 'GET' | 'POST' | 'PUT',
  url: string,
  who: SignedIn | null,
  payload?: unknown,
) {
  return app.app.inject({
    method,
    url,
    headers: who ? who.headers : SAME_ORIGIN,
    ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
  });
}

async function auditCount(app: TestApp): Promise<number> {
  const row = await app.db
    .selectFrom('audit_events')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .where('entity_id', '!=', VAPID_KEY)
    .executeTakeFirstOrThrow();
  return row.n;
}

/** The session row of a signed-in test user (by the token in its cookie). */
async function sessionOf(app: TestApp, who: SignedIn): Promise<string> {
  const token = (who.headers.cookie as string).replace('manqi_session=', '');
  const row = await app.db
    .selectFrom('sessions')
    .select('id')
    .where('token_hash', '=', createHash('sha256').update(token).digest('hex'))
    .executeTakeFirstOrThrow();
  return row.id;
}

function endpoint(n: number): string {
  return `https://fcm.googleapis.com/fcm/send/device-${n}`;
}

describe('GET /api/v1/push', () => {
  test('the VAPID public key (created once, audited), push enabled and the user’s mutes', async () => {
    const who = await signedIn(t.db, 'technician');
    await insertPushMute(t.db, { user_id: who.user.id, kind: 'low_stock' });
    const first = await req(t, 'GET', '/api/v1/push', who);
    expect(first.statusCode, first.body).toBe(200);
    const body = first.json();
    expect(body).toEqual({
      enabled: true,
      public_key: expect.stringMatching(/^[A-Za-z0-9_-]{87}$/),
      muted_kinds: ['low_stock'],
    });
    expect(JSON.stringify(body)).not.toContain('private');
    const again = await req(t, 'GET', '/api/v1/push', await signedIn(t.db, 'requester'));
    expect(again.json().public_key).toBe(body.public_key);
    const audits = await t.db
      .selectFrom('audit_events')
      .select(['action', 'actor_type'])
      .where('entity_id', '=', VAPID_KEY)
      .execute();
    expect(audits).toEqual([{ action: 'setting.create', actor_type: 'system' }]);
  });

  test('without a push contact the server reports push off', async () => {
    const who = await signedIn(off.db, 'manager');
    const res = await req(off, 'GET', '/api/v1/push', who);
    expect(res.json().enabled).toBe(false);
  });

  test('signed out: 401', async () => {
    expect((await req(t, 'GET', '/api/v1/push', null)).statusCode).toBe(401);
  });
});

describe('PUT /api/v1/push/subscription', () => {
  test('stores the subscription for the current session; repeating changes nothing', async () => {
    const who = await signedIn(t.db, 'technician');
    const before = await auditCount(t);
    for (let i = 0; i < 2; i += 1) {
      const res = await req(t, 'PUT', '/api/v1/push/subscription', who, {
        endpoint: endpoint(1),
        keys: KEYS,
        expirationTime: null,
      });
      expect(res.statusCode, res.body).toBe(204);
    }
    const rows = await t.db
      .selectFrom('push_subscriptions')
      .selectAll()
      .where('endpoint', '=', endpoint(1))
      .execute();
    expect(rows).toEqual([
      expect.objectContaining({
        user_id: who.user.id,
        session_id: await sessionOf(t, who),
        p256dh: KEYS.p256dh,
        auth: KEYS.auth,
      }),
    ]);
    expect(await auditCount(t)).toBe(before);
  });

  test('another user signing in on the same browser takes the subscription over', async () => {
    const first = await signedIn(t.db, 'technician');
    const second = await signedIn(t.db, 'manager');
    await req(t, 'PUT', '/api/v1/push/subscription', first, { endpoint: endpoint(2), keys: KEYS });
    await req(t, 'PUT', '/api/v1/push/subscription', second, { endpoint: endpoint(2), keys: KEYS });
    const rows = await t.db
      .selectFrom('push_subscriptions')
      .select(['user_id', 'session_id'])
      .where('endpoint', '=', endpoint(2))
      .execute();
    expect(rows).toEqual([{ user_id: second.user.id, session_id: await sessionOf(t, second) }]);
  });

  test('only https endpoints of known push services (no requests into the network)', async () => {
    const who = await signedIn(t.db, 'technician');
    const refused = [
      'http://fcm.googleapis.com/fcm/send/x',
      'https://fcm.googleapis.com:8443/fcm/send/x',
      'https://evil.example.com/fcm.googleapis.com',
      'https://fcm.googleapis.com.evil.example.com/x',
      'https://127.0.0.1/x',
      'https://localhost/x',
      'https://user:pw@fcm.googleapis.com/x',
      'not a url',
      `https://fcm.googleapis.com/${'x'.repeat(2048)}`,
    ];
    for (const bad of refused) {
      const res = await req(t, 'PUT', '/api/v1/push/subscription', who, {
        endpoint: bad,
        keys: KEYS,
      });
      expect(res.statusCode, bad).toBe(400);
      expect(res.json().error.details.issues[0].path).toBe('endpoint');
    }
    for (const keys of [{ p256dh: 'has spaces', auth: KEYS.auth }, { p256dh: KEYS.p256dh }]) {
      const res = await req(t, 'PUT', '/api/v1/push/subscription', who, {
        endpoint: endpoint(3),
        keys,
      });
      expect(res.statusCode).toBe(400);
    }
    const ok = [
      'https://updates.push.services.mozilla.com/wpush/v2/x',
      'https://web.push.apple.com/QF2x',
      'https://wns2-par02p.notify.windows.com/w/?token=x',
    ];
    for (const good of ok) {
      const res = await req(t, 'PUT', '/api/v1/push/subscription', who, {
        endpoint: good,
        keys: KEYS,
      });
      expect(res.statusCode, good).toBe(204);
    }
  });

  test('a subscription ends with its session (logout)', async () => {
    const who = await signedIn(t.db, 'technician');
    await req(t, 'PUT', '/api/v1/push/subscription', who, { endpoint: endpoint(4), keys: KEYS });
    const logout = await req(t, 'POST', '/api/v1/auth/logout', who, {});
    expect(logout.statusCode).toBe(204);
    const rows = await t.db
      .selectFrom('push_subscriptions')
      .select('id')
      .where('endpoint', '=', endpoint(4))
      .execute();
    expect(rows).toEqual([]);
  });
});

describe('POST /api/v1/push/unsubscribe', () => {
  test('removes the user’s own subscription only; repeating is fine', async () => {
    const who = await signedIn(t.db, 'technician');
    const other = await signedIn(t.db, 'technician');
    const theirs = await insertPushSubscription(t.db, { session_id: await sessionOf(t, other) });
    await req(t, 'PUT', '/api/v1/push/subscription', who, { endpoint: endpoint(5), keys: KEYS });
    const before = await auditCount(t);

    for (const url of [endpoint(5), endpoint(5), theirs.endpoint]) {
      const res = await req(t, 'POST', '/api/v1/push/unsubscribe', who, { endpoint: url });
      expect(res.statusCode).toBe(204);
    }
    const left = await t.db
      .selectFrom('push_subscriptions')
      .select('endpoint')
      .where('endpoint', 'in', [endpoint(5), theirs.endpoint])
      .execute();
    expect(left).toEqual([{ endpoint: theirs.endpoint }]);
    expect(await auditCount(t)).toBe(before);
  });

  test('validation error', async () => {
    const who = await signedIn(t.db, 'technician');
    expect((await req(t, 'POST', '/api/v1/push/unsubscribe', who, {})).statusCode).toBe(400);
  });
});

describe('PUT /api/v1/push/mutes', () => {
  test('replaces the user’s muted kinds; others’ stay; no audit', async () => {
    const who = await signedIn(t.db, 'manager');
    const other = await signedIn(t.db, 'manager');
    await insertPushMute(t.db, { user_id: other.user.id, kind: 'wo_assigned' });
    const before = await auditCount(t);

    const first = await req(t, 'PUT', '/api/v1/push/mutes', who, {
      muted_kinds: ['low_stock', 'request_submitted'],
    });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().muted_kinds).toEqual(['low_stock', 'request_submitted']);
    const second = await req(t, 'PUT', '/api/v1/push/mutes', who, { muted_kinds: ['wo_critical'] });
    expect(second.json().muted_kinds).toEqual(['wo_critical']);
    const none = await req(t, 'PUT', '/api/v1/push/mutes', who, { muted_kinds: [] });
    expect(none.json().muted_kinds).toEqual([]);

    const theirs = await req(t, 'GET', '/api/v1/push', other);
    expect(theirs.json().muted_kinds).toEqual(['wo_assigned']);
    expect(await auditCount(t)).toBe(before);
  });

  test('unknown or repeated kinds are refused', async () => {
    const who = await signedIn(t.db, 'manager');
    for (const muted_kinds of [['nope'], ['low_stock', 'low_stock'], 'low_stock']) {
      const res = await req(t, 'PUT', '/api/v1/push/mutes', who, { muted_kinds });
      expect(res.statusCode, JSON.stringify(muted_kinds)).toBe(400);
    }
  });
});
