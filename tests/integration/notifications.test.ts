// /api/v1/notifications and notify() (ARCHITECTURE §13, DECISIONS B-11, B-67): own
// notifications only, of the user's current sites; mark read and read-all are repeatable and
// write no audit event. The live event per recipient is tested in live-events.test.ts.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { notify } from '../../src/server/modules/notifications/service.ts';
import { newId } from '../../src/shared/ids.ts';
import type { Notification, NotificationList } from '../../src/shared/schemas/notifications.ts';
import { insertNotification, insertSite, insertUserSite } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-16T09:00:00.000Z');
const EARLIER = new Date('2026-11-16T08:00:00.000Z');
const LATER = new Date('2026-11-16T10:00:00.000Z');

let t: TestApp;
let siteA: { id: string; time_zone: string };
let siteB: { id: string };
let manager: SignedIn;
let other: SignedIn;

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db, { time_zone: 'Europe/Rome' });
  siteB = await insertSite(t.db);
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  other = await signedIn(t.db, 'technician', [siteA.id]);
});
afterAll(() => t.close());

function req(method: 'GET' | 'POST', url: string, who: SignedIn | null) {
  return t.app.inject({
    method,
    url,
    headers: who ? who.headers : SAME_ORIGIN,
    ...(method === 'POST' ? { payload: {} } : {}),
  });
}

async function list(who: SignedIn, query = ''): Promise<NotificationList> {
  const res = await req('GET', `/api/v1/notifications${query}`, who);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

async function auditCount(): Promise<number> {
  const row = await t.db
    .selectFrom('audit_events')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .executeTakeFirstOrThrow();
  return row.n;
}

describe('notify()', () => {
  test('one row per distinct recipient, in the caller’s transaction', async () => {
    const a = await signedIn(t.db, 'manager', [siteA.id]);
    const b = await signedIn(t.db, 'manager', [siteA.id]);
    const woId = newId();
    await t.db.transaction().execute((trx) =>
      notify(trx, NOW, {
        user_ids: [a.user.id, b.user.id, a.user.id],
        kind: 'wo_critical',
        site_id: siteA.id,
        entity_type: 'work_order',
        entity_id: woId,
        params: { number: 'WO-000042', title: 'Boiler trip' },
      }),
    );
    for (const who of [a, b]) {
      const { items, unread } = await list(who);
      expect(unread).toBe(1);
      expect(items).toEqual([
        {
          id: expect.any(String),
          kind: 'wo_critical',
          site_id: siteA.id,
          site_time_zone: 'Europe/Rome',
          entity_type: 'work_order',
          entity_id: woId,
          params: { number: 'WO-000042', title: 'Boiler trip' },
          created_at: NOW.toISOString(),
          read_at: null,
        },
      ]);
    }

    // Rolled back with the change: nobody is notified.
    const c = await signedIn(t.db, 'manager', [siteA.id]);
    await expect(
      t.db.transaction().execute(async (trx) => {
        await notify(trx, NOW, {
          user_ids: [c.user.id],
          kind: 'wo_assigned',
          site_id: siteA.id,
          entity_type: 'work_order',
          entity_id: woId,
          params: {},
        });
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    expect((await list(c)).total).toBe(0);

    // No recipients: nothing to do.
    await notify(t.db, NOW, {
      user_ids: [],
      kind: 'low_stock',
      site_id: siteA.id,
      entity_type: 'part',
      entity_id: newId(),
      params: {},
    });
  });
});

describe('GET /api/v1/notifications', () => {
  test('own notifications, newest first, with the unread count; the unread filter; paging', async () => {
    const who = await signedIn(t.db, 'requester', [siteA.id]);
    const old = await insertNotification(t.db, {
      user_id: who.user.id,
      created_at: EARLIER,
      read_at: NOW,
    });
    const recent = await insertNotification(t.db, {
      user_id: who.user.id,
      site_id: siteA.id,
      kind: 'request_submitted',
      entity_type: 'work_request',
      created_at: NOW,
    });
    await insertNotification(t.db, { user_id: other.user.id });

    const all = await list(who);
    expect(all.items.map((n) => n.id)).toEqual([recent.id, old.id]);
    expect(all).toMatchObject({ total: 2, unread: 1 });
    expect(all.items[1]).toMatchObject({
      site_id: null,
      site_time_zone: null,
      read_at: NOW.toISOString(),
    });

    const unread = await list(who, '?unread=true');
    expect(unread.items.map((n) => n.id)).toEqual([recent.id]);
    expect(unread).toMatchObject({ total: 1, unread: 1 });

    const page = await list(who, '?limit=1&offset=1');
    expect(page.items.map((n) => n.id)).toEqual([old.id]);
    expect(page.total).toBe(2);
  });

  test('notifications of sites the user no longer has are hidden; admins see all', async () => {
    const who = await signedIn(t.db, 'manager', [siteA.id]);
    await insertNotification(t.db, { user_id: who.user.id, site_id: siteB.id });
    const mine = await insertNotification(t.db, { user_id: who.user.id, site_id: siteA.id });
    expect((await list(who)).items.map((n) => n.id)).toEqual([mine.id]);
    expect((await list(who)).unread).toBe(1);

    const noSites = await signedIn(t.db, 'manager', []);
    await insertNotification(t.db, { user_id: noSites.user.id, site_id: siteA.id });
    const global = await insertNotification(t.db, { user_id: noSites.user.id });
    expect((await list(noSites)).items.map((n) => n.id)).toEqual([global.id]);

    const admin = await signedIn(t.db, 'admin');
    await insertNotification(t.db, { user_id: admin.user.id, site_id: siteB.id });
    expect((await list(admin)).total).toBe(1);
  });

  test('validation error; signed out', async () => {
    const res = await req('GET', '/api/v1/notifications?limit=0&unread=maybe', manager);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
    expect((await req('GET', '/api/v1/notifications', null)).statusCode).toBe(401);
  });
});

describe('POST /api/v1/notifications/:id/read', () => {
  test('marks one read; repeating changes nothing; no audit event', async () => {
    const who = await signedIn(t.db, 'technician', [siteA.id]);
    const n = await insertNotification(t.db, { user_id: who.user.id, site_id: siteA.id });
    const before = await auditCount();

    const res = await req('POST', `/api/v1/notifications/${n.id}/read`, who);
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as Notification).read_at).toBe(NOW.toISOString());
    expect((await list(who)).unread).toBe(0);

    const again = await req('POST', `/api/v1/notifications/${n.id}/read`, who);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(res.json());
    expect(await auditCount()).toBe(before);
  });

  test('another user’s, a hidden site’s or an unknown notification is not found', async () => {
    const theirs = await insertNotification(t.db, { user_id: other.user.id });
    const hidden = await insertNotification(t.db, { user_id: manager.user.id, site_id: siteB.id });
    for (const id of [theirs.id, hidden.id, newId()]) {
      const res = await req('POST', `/api/v1/notifications/${id}/read`, manager);
      expect(res.statusCode).toBe(404);
      expect(res.json().error.code).toBe('NOT_FOUND');
    }
    const row = await t.db
      .selectFrom('notifications')
      .select('read_at')
      .where('id', '=', theirs.id)
      .executeTakeFirstOrThrow();
    expect(row.read_at).toBeNull();
  });

  test('validation error', async () => {
    const res = await req('POST', '/api/v1/notifications/nope/read', manager);
    expect(res.statusCode).toBe(400);
  });
});

describe('POST /api/v1/notifications/read-all', () => {
  test('marks the visible unread ones up to now; later and others’ stay unread', async () => {
    const who = await signedIn(t.db, 'manager', [siteA.id]);
    const a = await insertNotification(t.db, { user_id: who.user.id, site_id: siteA.id });
    const b = await insertNotification(t.db, { user_id: who.user.id, created_at: EARLIER });
    const arriving = await insertNotification(t.db, { user_id: who.user.id, created_at: LATER });
    const hidden = await insertNotification(t.db, { user_id: who.user.id, site_id: siteB.id });
    const theirs = await insertNotification(t.db, { user_id: other.user.id });
    const before = await auditCount();

    const res = await req('POST', '/api/v1/notifications/read-all', who);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ marked: 2 });
    const again = await req('POST', '/api/v1/notifications/read-all', who);
    expect(again.json()).toEqual({ marked: 0 });
    expect(await auditCount()).toBe(before);

    const rows = await t.db
      .selectFrom('notifications')
      .select(['id', 'read_at'])
      .where('id', 'in', [a.id, b.id, arriving.id, hidden.id, theirs.id])
      .execute();
    const readAt = Object.fromEntries(rows.map((r) => [r.id, r.read_at?.toISOString() ?? null]));
    expect(readAt).toEqual({
      [a.id]: NOW.toISOString(),
      [b.id]: NOW.toISOString(),
      [arriving.id]: null,
      [hidden.id]: null,
      [theirs.id]: null,
    });
  });

  test('a user without notifications marks none; signed out is 401', async () => {
    const who = await signedIn(t.db, 'requester', [siteA.id]);
    await insertUserSite(t.db, { user_id: who.user.id, site_id: siteB.id });
    const res = await req('POST', '/api/v1/notifications/read-all', who);
    expect(res.json()).toEqual({ marked: 0 });
    expect((await req('POST', '/api/v1/notifications/read-all', null)).statusCode).toBe(401);
  });
});
