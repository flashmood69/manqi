import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { hashPassword } from '../../src/server/modules/auth/service.ts';
import { parseCsv } from '../../src/shared/csv.ts';
import { newId } from '../../src/shared/ids.ts';
import { insertAuditEvent, insertSite, insertUser } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-15T09:00:00.000Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

let t: TestApp;
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;
let siteA: { id: string; code: string };
let siteB: { id: string; code: string };
const ids: Record<string, string> = {};

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db, { code: 'ALPHA' });
  siteB = await insertSite(t.db, { code: 'BRAVO' });
  admin = await signedIn(t.db, 'admin', [], { name: 'Ada Admin' });
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);

  // A small history: two sites, a site-less change and a system event.
  const events = [
    {
      key: 'a1',
      minutes: 1,
      site_id: siteA.id,
      action: 'site.update',
      entity_type: 'site',
      entity_id: siteA.id,
    },
    {
      key: 'b1',
      minutes: 2,
      site_id: siteB.id,
      action: 'site.update',
      entity_type: 'site',
      entity_id: siteB.id,
    },
    {
      key: 'l1',
      minutes: 3,
      site_id: null,
      action: 'lookup.create',
      entity_type: 'lookup',
      entity_id: newId(),
    },
    {
      key: 'a2',
      minutes: 4,
      site_id: siteA.id,
      action: 'site.archive',
      entity_type: 'site',
      entity_id: siteA.id,
    },
  ];
  for (const e of events) {
    const row = await insertAuditEvent(t.db, {
      occurred_at: at(e.minutes),
      actor_type: 'user',
      actor_id: admin.user.id,
      action: e.action,
      entity_type: e.entity_type,
      entity_id: e.entity_id,
      site_id: e.site_id,
      details: JSON.stringify({ changes: { name: { from: 'x', to: 'y' } } }),
    });
    ids[e.key] = row.id;
  }
  const sys = await insertAuditEvent(t.db, {
    occurred_at: at(5),
    action: 'job.run',
    entity_type: 'job',
  });
  ids.sys = sys.id;
});
afterAll(() => t.close());

function get(url: string, who: SignedIn | null) {
  return t.app.inject({ method: 'GET', url, headers: who ? who.headers : SAME_ORIGIN });
}

function idsOf(res: { json: () => { items: Array<{ id: string }> } }) {
  return res.json().items.map((e) => e.id);
}

describe('GET /api/v1/audit-events', () => {
  test('admins see every event, newest first, with actor name and site code', async () => {
    const res = await get('/api/v1/audit-events', admin);
    expect(res.statusCode).toBe(200);
    expect(idsOf(res)).toEqual([ids.sys, ids.a2, ids.l1, ids.b1, ids.a1]);
    expect(res.json().total).toBe(5);
    const [system, archive] = res.json().items;
    expect(system).toMatchObject({ actor_type: 'system', actor_name: null, site_code: null });
    expect(archive).toMatchObject({
      occurred_at: at(4).toISOString(),
      actor_type: 'user',
      actor_id: admin.user.id,
      actor_name: 'Ada Admin',
      action: 'site.archive',
      site_id: siteA.id,
      site_code: 'ALPHA',
      details: { changes: { name: { from: 'x', to: 'y' } } },
    });
  });

  test('managers see only events of their own sites (B-24)', async () => {
    const res = await get('/api/v1/audit-events', manager);
    expect(idsOf(res)).toEqual([ids.a2, ids.a1]);
    expect(res.json().total).toBe(2);
    // Asking for another site returns nothing rather than an error.
    expect(idsOf(await get(`/api/v1/audit-events?site_id=${siteB.id}`, manager))).toEqual([]);
    // A manager without sites sees nothing.
    const lonely = await signedIn(t.db, 'manager', []);
    expect((await get('/api/v1/audit-events', lonely)).json()).toEqual({ items: [], total: 0 });
  });

  test('technicians and requesters 403; signed out 401', async () => {
    for (const who of [technician, requester]) {
      expect((await get('/api/v1/audit-events', who)).statusCode).toBe(403);
    }
    expect((await get('/api/v1/audit-events', null)).statusCode).toBe(401);
  });

  test('filters: record, action, actor, site and a date range [from, to)', async () => {
    expect(
      idsOf(await get(`/api/v1/audit-events?entity_type=site&entity_id=${siteA.id}`, admin)),
    ).toEqual([ids.a2, ids.a1]);
    expect(idsOf(await get('/api/v1/audit-events?action=lookup.create', admin))).toEqual([ids.l1]);
    expect(
      idsOf(await get(`/api/v1/audit-events?actor_id=${admin.user.id}&site_id=${siteB.id}`, admin)),
    ).toEqual([ids.b1]);
    const from = encodeURIComponent(at(2).toISOString());
    const to = encodeURIComponent(at(4).toISOString());
    expect(idsOf(await get(`/api/v1/audit-events?from=${from}&to=${to}`, admin))).toEqual([
      ids.l1,
      ids.b1,
    ]);
  });

  test('paging keeps the order', async () => {
    const page = await get('/api/v1/audit-events?limit=2&offset=1', admin);
    expect(idsOf(page)).toEqual([ids.a2, ids.l1]);
    expect(page.json().total).toBe(5);
  });

  test('bad filters are 400', async () => {
    for (const query of [
      'actor_id=nope',
      'from=yesterday',
      `from=${encodeURIComponent(at(5).toISOString())}&to=${encodeURIComponent(at(1).toISOString())}`,
      'action=DROP%20TABLE',
      'limit=501',
      'format=xml',
    ]) {
      expect((await get(`/api/v1/audit-events?${query}`, admin)).statusCode, query).toBe(400);
    }
  });
});

describe('CSV export', () => {
  test('same filters and scope, as a CSV download', async () => {
    const res = await get('/api/v1/audit-events?format=csv&action=site.update', manager);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="audit-events-20261115T090000Z.csv"',
    );
    const rows = parseCsv(res.body);
    expect(rows[0]).toEqual([
      'occurred_at',
      'actor_type',
      'actor_id',
      'actor_name',
      'action',
      'entity_type',
      'entity_id',
      'site_id',
      'site_code',
      'details',
    ]);
    // Manager scope: only site A's update. Details are JSON (jsonb may reorder keys).
    expect(rows).toHaveLength(2);
    const [row] = rows.slice(1) as [string[]];
    expect(row.slice(0, 9)).toEqual([
      at(1).toISOString(),
      'user',
      admin.user.id,
      'Ada Admin',
      'site.update',
      'site',
      siteA.id,
      siteA.id,
      'ALPHA',
    ]);
    expect(JSON.parse(row[9] as string)).toEqual({ changes: { name: { from: 'x', to: 'y' } } });
  });

  test('technicians cannot export', async () => {
    expect((await get('/api/v1/audit-events?format=csv', technician)).statusCode).toBe(403);
  });
});

describe('sign-in and sign-out are audited (failed attempts are not)', () => {
  test('auth.login and auth.logout with the user as actor and record', async () => {
    const t2 = await createTestApp({ now: () => NOW });
    try {
      const user = await insertUser(t2.db, {
        email: 'sam@example.test',
        password_hash: await hashPassword('sams-password-1'),
      });
      const login = (password: string) =>
        t2.app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          headers: SAME_ORIGIN,
          payload: { email: 'sam@example.test', password },
        });
      expect((await login('wrong-password')).statusCode).toBe(401);
      const ok = await login('sams-password-1');
      const cookie = `manqi_session=${ok.cookies.find((c) => c.name === 'manqi_session')?.value}`;
      await t2.app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: { ...SAME_ORIGIN, cookie },
      });
      // Logging out again (no session left) adds nothing.
      await t2.app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: { ...SAME_ORIGIN, cookie },
      });

      const events = await t2.db.selectFrom('audit_events').selectAll().orderBy('id').execute();
      expect(events.map((e) => e.action)).toEqual(['auth.login', 'auth.logout']);
      for (const e of events) {
        expect(e).toMatchObject({
          actor_type: 'user',
          actor_id: user.id,
          entity_type: 'user',
          entity_id: user.id,
          site_id: null,
          details: {},
        });
      }
    } finally {
      await t2.close();
    }
  });
});
