// GET /api/v1/events (ARCHITECTURE §13, DECISIONS A-10, B-66): the real-time invalidation
// stream on a listening server (inject() cannot read a stream that never ends). Changes are
// made through the API; events come from audit() via PostgreSQL NOTIFY.

import type { AddressInfo } from 'node:net';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { audit } from '../../src/server/audit.ts';
import { notify } from '../../src/server/modules/notifications/service.ts';
import { newId } from '../../src/shared/ids.ts';
import type { LiveEvent } from '../../src/shared/schemas/events.ts';
import { insertSite, insertUserSite } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-16T09:00:00.000Z');
const WAIT = { timeout: 5000, interval: 20 };

let t: TestApp;
let base: string;
let siteA: { id: string };
let siteB: { id: string };
let admin: SignedIn;
let managerA: SignedIn;
let technicianA: SignedIn;
let requesterA: SignedIn;
let managerB: SignedIn;
const streams: Stream[] = [];

type Stream = {
  status: number;
  headers: Headers;
  /** Everything received, raw. */
  text: () => string;
  events: LiveEvent[];
  ended: () => boolean;
  close: () => void;
};

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW, liveEvents: { sessionCheckMs: 50 } });
  await t.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(t.app.server.address() as AddressInfo).port}`;
  siteA = await insertSite(t.db);
  siteB = await insertSite(t.db);
  admin = await signedIn(t.db, 'admin');
  managerA = await signedIn(t.db, 'manager', [siteA.id]);
  technicianA = await signedIn(t.db, 'technician', [siteA.id]);
  requesterA = await signedIn(t.db, 'requester', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
});
afterAll(async () => {
  for (const stream of streams) stream.close();
  await t.close();
});

async function open(who: SignedIn): Promise<Stream> {
  const controller = new AbortController();
  const res = await fetch(`${base}/api/v1/events`, {
    headers: { cookie: who.headers.cookie as string },
    signal: controller.signal,
  });
  let raw = '';
  let ended = false;
  const events: LiveEvent[] = [];
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  void (async () => {
    let buffer = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        raw += chunk;
        buffer += chunk;
        for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
          for (const line of buffer.slice(0, end).split('\n')) {
            if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)));
          }
          buffer = buffer.slice(end + 2);
        }
      }
    } catch {
      // Aborted by the test.
    }
    ended = true;
  })();
  const stream: Stream = {
    status: res.status,
    headers: res.headers,
    text: () => raw,
    events,
    ended: () => ended,
    close: () => controller.abort(),
  };
  streams.push(stream);
  return stream;
}

async function createWo(who: SignedIn, siteId: string, opId: string = newId()) {
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/v1/work-orders',
    headers: who.headers,
    payload: { op_id: opId, site_id: siteId, title: 'Pump leaking' },
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string };
}

let sentinels = 0;

/** A global change every role can see: proves earlier events had their chance to arrive. */
async function sentinel(): Promise<string> {
  sentinels += 1;
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/v1/lookups',
    headers: admin.headers,
    payload: {
      op_id: newId(),
      category: 'work_category',
      code: `SENTINEL-${sentinels}`,
      label: `Sentinel ${sentinels}`,
    },
  });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { id: string }).id;
}

async function received(stream: Stream, id: string): Promise<void> {
  await vi.waitFor(() => expect(stream.events.map((e) => e.id)).toContain(id), WAIT);
}

describe('GET /api/v1/events', () => {
  test('signed out: 401', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/v1/events', headers: SAME_ORIGIN });
    expect(res.statusCode).toBe(401);
  });

  test('opens an event stream with the security headers and a retry delay', async () => {
    const stream = await open(technicianA);
    expect(stream.status).toBe(200);
    expect(stream.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(stream.headers.get('cache-control')).toBe('no-store');
    expect(stream.headers.get('x-accel-buffering')).toBe('no');
    expect(stream.headers.get('content-security-policy')).toContain("default-src 'self'");
    await vi.waitFor(() => expect(stream.text()).toContain('retry: 5000\n\n'), WAIT);
    stream.close();
  });

  test('changes reach the users of their site only; requesters get no work orders', async () => {
    const [ofAdmin, ofManagerA, ofTechnicianA, ofRequesterA, ofManagerB] = await Promise.all([
      open(admin),
      open(managerA),
      open(technicianA),
      open(requesterA),
      open(managerB),
    ]);
    const woA = await createWo(managerA, siteA.id);
    const woB = await createWo(managerB, siteB.id);
    const last = await sentinel();
    for (const stream of [ofAdmin, ofManagerA, ofTechnicianA, ofRequesterA, ofManagerB]) {
      await received(stream, last);
    }
    const changed = { type: 'work_order.changed', id: woA.id, site_id: siteA.id };
    expect(ofAdmin.events).toContainEqual(changed);
    expect(ofManagerA.events).toContainEqual(changed);
    expect(ofTechnicianA.events).toContainEqual(changed);
    expect(ofManagerB.events).toContainEqual({ ...changed, id: woB.id, site_id: siteB.id });
    expect(ofAdmin.events.map((e) => e.id)).toContain(woB.id);

    for (const stream of [ofManagerA, ofTechnicianA, ofRequesterA]) {
      expect(stream.events.map((e) => e.id)).not.toContain(woB.id);
    }
    expect(ofManagerB.events.map((e) => e.id)).not.toContain(woA.id);
    expect(ofRequesterA.events).toEqual([{ type: 'lookup.changed', id: last, site_id: null }]);
    for (const stream of [ofAdmin, ofManagerA, ofTechnicianA, ofRequesterA, ofManagerB]) {
      stream.close();
    }
  });

  test('a rolled-back change sends nothing; an op_id retry sends nothing new', async () => {
    const stream = await open(managerA);
    const rolledBack = newId();
    await expect(
      t.db.transaction().execute(async (trx) => {
        await audit(
          trx,
          { now: NOW, actor: { type: 'system' } },
          {
            action: 'work_order.update',
            entity_type: 'work_order',
            entity_id: rolledBack,
            site_id: siteA.id,
          },
        );
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');

    const opId = newId();
    const wo = await createWo(managerA, siteA.id, opId);
    const retried = await createWo(managerA, siteA.id, opId);
    expect(retried.id).toBe(wo.id);
    await received(stream, await sentinel());

    expect(stream.events.map((e) => e.id)).not.toContain(rolledBack);
    expect(stream.events.filter((e) => e.id === wo.id)).toHaveLength(1);
    stream.close();
  });

  test('the stream adopts new sites and ends at logout', async () => {
    const who = await signedIn(t.db, 'manager', []);
    const stream = await open(who);
    const before = await createWo(managerA, siteA.id);
    await received(stream, await sentinel());
    expect(stream.events.map((e) => e.id)).not.toContain(before.id);

    await insertUserSite(t.db, { user_id: who.user.id, site_id: siteA.id });
    // The re-check runs every 50 ms in this file.
    await new Promise((resolve) => setTimeout(resolve, 200));
    const after = await createWo(managerA, siteA.id);
    await received(stream, after.id);

    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: who.headers,
    });
    expect(res.statusCode).toBe(204);
    await vi.waitFor(() => expect(stream.ended()).toBe(true), WAIT);
  });

  test('a notification reaches only its recipient; reading it too', async () => {
    const [ofTechnician, ofAdmin, ofManager] = await Promise.all([
      open(technicianA),
      open(admin),
      open(managerA),
    ]);
    const woId = newId();
    await notify(t.db, NOW, {
      user_ids: [technicianA.user.id],
      kind: 'wo_assigned',
      site_id: siteA.id,
      entity_type: 'work_order',
      entity_id: woId,
      params: { number: 'WO-000001', title: 'Pump leaking' },
    });
    const [created] = await t.db
      .selectFrom('notifications')
      .select('id')
      .where('entity_id', '=', woId)
      .execute();
    const id = (created as { id: string }).id;
    await received(ofTechnician, id);
    const event = { type: 'notification.changed', id, site_id: null };
    expect(ofTechnician.events).toContainEqual(event);

    const read = await t.app.inject({
      method: 'POST',
      url: `/api/v1/notifications/${id}/read`,
      headers: technicianA.headers,
      payload: {},
    });
    expect(read.statusCode).toBe(200);
    await vi.waitFor(
      () => expect(ofTechnician.events.filter((e) => e.id === id)).toHaveLength(2),
      WAIT,
    );
    const readAll = await t.app.inject({
      method: 'POST',
      url: '/api/v1/notifications/read-all',
      headers: technicianA.headers,
      payload: {},
    });
    expect(readAll.json()).toEqual({ marked: 0 });

    const last = await sentinel();
    for (const stream of [ofAdmin, ofManager]) {
      await received(stream, last);
      expect(stream.events.map((e) => e.type)).not.toContain('notification.changed');
    }
    for (const stream of [ofTechnician, ofAdmin, ofManager]) stream.close();
  });

  test('after the database listener reconnects, every stream gets resync', async () => {
    const stream = await open(technicianA);
    await sql`
      select pg_terminate_backend(pid) from pg_stat_activity
      where application_name = 'manqi-events' and datname = current_database()
    `.execute(t.db);
    await vi.waitFor(
      () => expect(stream.events).toContainEqual({ type: 'resync', id: null, site_id: null }),
      WAIT,
    );
    // And it listens again.
    await received(stream, await sentinel());
    stream.close();
  });
});
