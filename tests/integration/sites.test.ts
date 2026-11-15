import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import { insertSite } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-15T09:00:00.000Z');

let t: TestApp;
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;
let siteA: { id: string };
let siteB: { id: string };

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db, { code: 'ALPHA', name: 'Alpha plant' });
  siteB = await insertSite(t.db, { code: 'BRAVO', name: 'Bravo plant' });
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id, siteB.id]);
  requester = await signedIn(t.db, 'requester', []);
});
afterAll(() => t.close());

function req(
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  who: SignedIn | null,
  payload?: Record<string, unknown>,
) {
  return t.app.inject({
    method,
    url,
    headers: who ? who.headers : SAME_ORIGIN,
    ...(payload ? { payload } : {}),
  });
}

async function auditFor(entityId: string) {
  return t.db
    .selectFrom('audit_events')
    .selectAll()
    .where('entity_id', '=', entityId)
    .orderBy('occurred_at')
    .orderBy('id')
    .execute();
}

describe('GET /api/v1/sites', () => {
  test('admins see every site, ordered by code', async () => {
    const res = await req('GET', '/api/v1/sites', admin);
    expect(res.statusCode).toBe(200);
    const codes = res.json().items.map((s: { code: string }) => s.code);
    expect(codes).toEqual([...codes].sort());
    expect(codes).toEqual(expect.arrayContaining(['ALPHA', 'BRAVO']));
    expect(res.json().total).toBe(codes.length);
  });

  test('other roles see only their own sites (IAM-02)', async () => {
    const forManager = (await req('GET', '/api/v1/sites', manager)).json();
    expect(forManager.items.map((s: { id: string }) => s.id)).toEqual([siteA.id]);
    expect(forManager.total).toBe(1);
    const forTech = (await req('GET', '/api/v1/sites', technician)).json();
    expect(forTech.items.map((s: { code: string }) => s.code)).toEqual(['ALPHA', 'BRAVO']);
    expect((await req('GET', '/api/v1/sites', requester)).json()).toEqual({ items: [], total: 0 });
  });

  test('archived sites only with include_archived; paging is stable', async () => {
    const old = await insertSite(t.db, { code: 'ZULU-OLD', archived_at: NOW });
    const active = (await req('GET', '/api/v1/sites', admin)).json();
    expect(active.items.some((s: { id: string }) => s.id === old.id)).toBe(false);
    const all = (await req('GET', '/api/v1/sites?include_archived=true', admin)).json();
    expect(all.items.some((s: { id: string }) => s.id === old.id)).toBe(true);

    const page = (
      await req('GET', '/api/v1/sites?include_archived=true&limit=1&offset=1', admin)
    ).json();
    expect(page.items).toHaveLength(1);
    expect(page.items[0].id).toBe(all.items[1].id);
    expect(page.total).toBe(all.total);
  });

  test('401 when signed out; 400 for a bad query', async () => {
    expect((await req('GET', '/api/v1/sites', null)).statusCode).toBe(401);
    expect((await req('GET', '/api/v1/sites?limit=0', admin)).statusCode).toBe(400);
  });
});

describe('POST /api/v1/sites', () => {
  test('an admin creates a site; code is upper-cased; audited in the same transaction', async () => {
    const opId = newId();
    const res = await req('POST', '/api/v1/sites', admin, {
      op_id: opId,
      code: 'charlie-1',
      name: '  Charlie plant ',
      time_zone: 'Europe/Rome',
    });
    expect(res.statusCode).toBe(201);
    const site = res.json();
    expect(site).toMatchObject({
      code: 'CHARLIE-1',
      name: 'Charlie plant',
      time_zone: 'Europe/Rome',
      version: 1,
      archived_at: null,
      created_at: NOW.toISOString(),
    });
    expect(await auditFor(site.id)).toEqual([
      expect.objectContaining({
        actor_type: 'user',
        actor_id: admin.user.id,
        action: 'site.create',
        entity_type: 'site',
        site_id: site.id,
        details: { code: 'CHARLIE-1', name: 'Charlie plant', time_zone: 'Europe/Rome' },
      }),
    ]);

    // Retry with the same op_id: same site, nothing duplicated.
    const retry = await req('POST', '/api/v1/sites', admin, {
      op_id: opId,
      code: 'CHARLIE-1',
      name: 'Charlie plant',
      time_zone: 'Europe/Rome',
    });
    expect(retry.statusCode).toBe(201);
    expect(retry.json().id).toBe(site.id);
    expect(await auditFor(site.id)).toHaveLength(1);
  });

  test('a duplicate code is 409 CODE_TAKEN', async () => {
    const res = await req('POST', '/api/v1/sites', admin, {
      op_id: newId(),
      code: 'alpha',
      name: 'Another',
      time_zone: 'UTC',
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('CODE_TAKEN');
  });

  test('validates code, name, time zone and op_id', async () => {
    const res = await req('POST', '/api/v1/sites', admin, {
      code: '-bad code',
      name: ' ',
      time_zone: 'Mars/Olympus',
    });
    expect(res.statusCode).toBe(400);
    const paths = res
      .json()
      .error.details.issues.map((i: { path: string }) => i.path)
      .sort();
    expect(paths).toEqual(['code', 'name', 'op_id', 'time_zone']);
  });

  test('only admins may create sites', async () => {
    const body = { op_id: newId(), code: 'DELTA', name: 'Delta', time_zone: 'UTC' };
    for (const who of [manager, technician, requester]) {
      const res = await req('POST', '/api/v1/sites', who, body);
      expect(res.statusCode, who.user.role).toBe(403);
      expect(res.json().error.code).toBe('FORBIDDEN');
    }
    expect((await req('POST', '/api/v1/sites', null, body)).statusCode).toBe(401);
    const delta = await t.db.selectFrom('sites').select('id').where('code', '=', 'DELTA').execute();
    expect(delta).toEqual([]);
  });
});

describe('PATCH /api/v1/sites/:id', () => {
  test('updates with the current version and audits only the changed fields', async () => {
    const site = await insertSite(t.db, { code: 'ECHO', name: 'Echo', time_zone: 'UTC' });
    const res = await req('PATCH', `/api/v1/sites/${site.id}`, admin, {
      version: 1,
      name: 'Echo plant',
      time_zone: 'UTC',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      name: 'Echo plant',
      version: 2,
      updated_at: NOW.toISOString(),
    });
    expect(await auditFor(site.id)).toEqual([
      expect.objectContaining({
        action: 'site.update',
        actor_id: admin.user.id,
        details: { changes: { name: { from: 'Echo', to: 'Echo plant' } } },
      }),
    ]);
  });

  test('a stale version is 409 VERSION_CONFLICT with the current site', async () => {
    const site = await insertSite(t.db, { code: 'FOXTROT', version: 3 });
    const res = await req('PATCH', `/api/v1/sites/${site.id}`, admin, { version: 2, name: 'X' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { id: site.id, version: 3 } },
    });
  });

  test('the code may change but must stay unique', async () => {
    const site = await insertSite(t.db, { code: 'GOLF' });
    const taken = await req('PATCH', `/api/v1/sites/${site.id}`, admin, {
      version: 1,
      code: 'ALPHA',
    });
    expect(taken.json().error.code).toBe('CODE_TAKEN');
    const ok = await req('PATCH', `/api/v1/sites/${site.id}`, admin, {
      version: 1,
      code: 'golf-2',
    });
    expect(ok.json().code).toBe('GOLF-2');
  });

  test('unknown id 404, empty change 400, non-admins 403', async () => {
    expect(
      (await req('PATCH', `/api/v1/sites/${newId()}`, admin, { version: 1, name: 'X' })).statusCode,
    ).toBe(404);
    expect(
      (await req('PATCH', `/api/v1/sites/${siteA.id}`, admin, { version: 1 })).statusCode,
    ).toBe(400);
    expect(
      (await req('PATCH', '/api/v1/sites/not-a-uuid', admin, { version: 1, name: 'X' })).statusCode,
    ).toBe(400);
    for (const who of [manager, technician, requester]) {
      const res = await req('PATCH', `/api/v1/sites/${siteA.id}`, who, { version: 1, name: 'X' });
      expect(res.statusCode, who.user.role).toBe(403);
    }
  });
});

describe('request portal settings (B-45)', () => {
  test('an admin switches the portal and sets a PIN; the PIN is never returned or audited', async () => {
    const site = await insertSite(t.db, { code: 'PORTAL-1' });
    const fresh = (await req('GET', '/api/v1/sites?limit=500', admin))
      .json()
      .items.find((s: { id: string }) => s.id === site.id);
    expect(fresh).toMatchObject({
      is_portal_enabled: false,
      is_portal_without_qr: false,
      has_portal_pin: false,
    });

    const res = await req('PATCH', `/api/v1/sites/${site.id}`, admin, {
      version: 1,
      is_portal_enabled: true,
      is_portal_without_qr: true,
      portal_pin: ' 4711 ',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      is_portal_enabled: true,
      is_portal_without_qr: true,
      has_portal_pin: true,
      version: 2,
    });
    expect(res.body).not.toContain('4711');
    const row = await t.db
      .selectFrom('sites')
      .select('portal_pin_hash')
      .where('id', '=', site.id)
      .executeTakeFirstOrThrow();
    expect(row.portal_pin_hash).toMatch(/^scrypt\$/);
    const events = await auditFor(site.id);
    expect(events.at(-1)?.details).toEqual({
      changes: {
        is_portal_enabled: { from: false, to: true },
        is_portal_without_qr: { from: false, to: true },
        portal_pin: { from: false, to: true },
      },
    });
    expect(JSON.stringify(events)).not.toContain('4711');

    // A new PIN is always a change; removing it too; removing none changes nothing.
    const replaced = await req('PATCH', `/api/v1/sites/${site.id}`, admin, {
      version: 2,
      portal_pin: '123456',
    });
    expect(replaced.json().version).toBe(3);
    const removed = await req('PATCH', `/api/v1/sites/${site.id}`, admin, {
      version: 3,
      portal_pin: null,
    });
    expect(removed.json()).toMatchObject({ has_portal_pin: false, version: 4 });
    const nothing = await req('PATCH', `/api/v1/sites/${site.id}`, admin, {
      version: 4,
      portal_pin: null,
    });
    expect(nothing.json().version).toBe(4);
  });

  test('the PIN is 4 to 8 digits; managers may not change portal settings', async () => {
    for (const portal_pin of ['123', '123456789', '12a4', '']) {
      const res = await req('PATCH', `/api/v1/sites/${siteA.id}`, admin, {
        version: 1,
        portal_pin,
      });
      expect(res.statusCode, portal_pin).toBe(400);
    }
    const res = await req('PATCH', `/api/v1/sites/${siteA.id}`, manager, {
      version: 1,
      is_portal_enabled: true,
    });
    expect(res.statusCode).toBe(403);
  });
});

describe('archive and restore', () => {
  test('archive hides the site; restore brings it back; each change audited once', async () => {
    const site = await insertSite(t.db, { code: 'HOTEL' });
    const archived = await req('POST', `/api/v1/sites/${site.id}/archive`, admin);
    expect(archived.statusCode).toBe(200);
    expect(archived.json()).toMatchObject({ archived_at: NOW.toISOString(), version: 2 });

    // Archiving again changes nothing (idempotent) and writes no second event.
    const again = await req('POST', `/api/v1/sites/${site.id}/archive`, admin);
    expect(again.json().version).toBe(2);

    const restored = await req('POST', `/api/v1/sites/${site.id}/restore`, admin);
    expect(restored.json()).toMatchObject({ archived_at: null, version: 3 });

    const actions = (await auditFor(site.id)).map((e) => e.action);
    expect(actions).toEqual(['site.archive', 'site.restore']);
  });

  test('non-admins 403, unknown id 404', async () => {
    for (const who of [manager, technician, requester]) {
      expect((await req('POST', `/api/v1/sites/${siteA.id}/archive`, who)).statusCode).toBe(403);
      expect((await req('POST', `/api/v1/sites/${siteA.id}/restore`, who)).statusCode).toBe(403);
    }
    expect((await req('POST', `/api/v1/sites/${newId()}/archive`, admin)).statusCode).toBe(404);
  });
});
