import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { verifyPassword } from '../../src/server/modules/auth/service.ts';
import { newId } from '../../src/shared/ids.ts';
import { insertSite, insertUser } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-15T09:00:00.000Z');
const TEMP = 'temporary-pass-1';

let t: TestApp;
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;
let siteA: { id: string };
let siteB: { id: string };

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db, { code: 'ALPHA' });
  siteB = await insertSite(t.db, { code: 'BRAVO' });
  admin = await signedIn(t.db, 'admin', [], { name: 'Ada Admin' });
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
});
afterAll(() => t.close());

type Method = 'GET' | 'POST' | 'PATCH';

function req(method: Method, url: string, who: SignedIn | null, payload?: Record<string, unknown>) {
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

async function sessionsOf(userId: string) {
  return t.db.selectFrom('sessions').select('id').where('user_id', '=', userId).execute();
}

function newUserBody(overrides: Record<string, unknown> = {}) {
  return {
    op_id: newId(),
    email: `new-${newId().slice(-8)}@example.test`,
    name: 'New Person',
    role: 'technician',
    site_ids: [siteA.id],
    temporary_password: TEMP,
    ...overrides,
  };
}

describe('every route is Admin only', () => {
  const someId = '019a8c7e-0000-7000-8000-0000000000ff';
  const routes: Array<[Method, string, Record<string, unknown> | undefined]> = [
    ['GET', '/api/v1/users', undefined],
    ['GET', `/api/v1/users/${someId}`, undefined],
    ['POST', '/api/v1/users', { op_id: newId() }],
    ['PATCH', `/api/v1/users/${someId}`, { version: 1, name: 'X' }],
    ['POST', `/api/v1/users/${someId}/disable`, undefined],
    ['POST', `/api/v1/users/${someId}/enable`, undefined],
    ['POST', `/api/v1/users/${someId}/temporary-password`, { password: TEMP }],
  ];

  test('managers, technicians and requesters get 403; signed out 401', async () => {
    for (const [method, url, body] of routes) {
      for (const who of [manager, technician, requester]) {
        const res = await req(method, url, who, body);
        expect(res.statusCode, `${who.user.role} ${method} ${url}`).toBe(403);
      }
      expect((await req(method, url, null, body)).statusCode, `${method} ${url}`).toBe(401);
    }
  });
});

describe('GET /api/v1/users', () => {
  test('lists active users by name with their sites; filters by text, role, status, site', async () => {
    const off = await insertUser(t.db, { name: 'Zed Disabled', disabled_at: NOW });
    const all = (await req('GET', '/api/v1/users', admin)).json();
    const names = all.items.map((u: { name: string }) => u.name);
    expect(names).toEqual([...names].sort());
    expect(names).not.toContain('Zed Disabled');
    expect(all.items.find((u: { id: string }) => u.id === manager.user.id).site_ids).toEqual([
      siteA.id,
    ]);
    expect(all.items[0]).not.toHaveProperty('password_hash');

    const disabled = (await req('GET', '/api/v1/users?status=disabled', admin)).json();
    expect(disabled.items.map((u: { id: string }) => u.id)).toEqual([off.id]);

    const byText = (await req('GET', '/api/v1/users?q=ada%20adm', admin)).json();
    expect(byText.items.map((u: { id: string }) => u.id)).toEqual([admin.user.id]);

    const byRole = (await req('GET', '/api/v1/users?role=requester', admin)).json();
    expect(byRole.items.map((u: { id: string }) => u.id)).toEqual([requester.user.id]);

    const bySite = (
      await req('GET', `/api/v1/users?site_id=${siteA.id}&role=manager`, admin)
    ).json();
    expect(bySite.items.map((u: { id: string }) => u.id)).toEqual([manager.user.id]);
    expect((await req('GET', `/api/v1/users?site_id=${siteB.id}`, admin)).json().total).toBe(0);
  });

  test('a search for % or _ matches literally', async () => {
    expect((await req('GET', '/api/v1/users?q=%25', admin)).json().total).toBe(0);
  });

  test('GET one user; 404 for an unknown id', async () => {
    const res = await req('GET', `/api/v1/users/${technician.user.id}`, admin);
    expect(res.json()).toMatchObject({ id: technician.user.id, role: 'technician' });
    expect((await req('GET', `/api/v1/users/${newId()}`, admin)).statusCode).toBe(404);
  });
});

describe('POST /api/v1/users', () => {
  test('creates a user with a temporary password and sites; audited; op_id retry is safe', async () => {
    const body = newUserBody({
      email: 'Tess@Example.test',
      site_ids: [siteA.id, siteB.id, siteA.id],
    });
    const res = await req('POST', '/api/v1/users', admin, body);
    expect(res.statusCode).toBe(201);
    const user = res.json();
    expect(user).toMatchObject({
      email: 'tess@example.test',
      role: 'technician',
      is_password_temporary: true,
      disabled_at: null,
      version: 1,
    });
    expect([...user.site_ids].sort()).toEqual([siteA.id, siteB.id].sort());
    const row = await t.db
      .selectFrom('users')
      .selectAll()
      .where('id', '=', user.id)
      .executeTakeFirstOrThrow();
    expect(await verifyPassword(TEMP, row.password_hash)).toBe(true);

    const events = await auditFor(user.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: 'user.create', actor_id: admin.user.id });
    expect(JSON.stringify(events[0]?.details)).not.toContain(TEMP);

    const retry = await req('POST', '/api/v1/users', admin, body);
    expect(retry.statusCode).toBe(201);
    expect(retry.json().id).toBe(user.id);
    expect(await auditFor(user.id)).toHaveLength(1);
  });

  test('admins get no sites, whatever is sent', async () => {
    const res = await req('POST', '/api/v1/users', admin, newUserBody({ role: 'admin' }));
    expect(res.json()).toMatchObject({ role: 'admin', site_ids: [] });
  });

  test('duplicate email 409; unknown or archived site 400; short password 400', async () => {
    const taken = await req(
      'POST',
      '/api/v1/users',
      admin,
      newUserBody({ email: manager.user.email }),
    );
    expect(taken.json().error.code).toBe('EMAIL_TAKEN');

    const archived = await insertSite(t.db, { archived_at: NOW });
    for (const siteId of [newId(), archived.id]) {
      const res = await req('POST', '/api/v1/users', admin, newUserBody({ site_ids: [siteId] }));
      expect(res.statusCode).toBe(400);
      expect(res.json().error.details.issues[0].path).toBe('site_ids');
    }

    const short = await req(
      'POST',
      '/api/v1/users',
      admin,
      newUserBody({ temporary_password: 'short' }),
    );
    expect(short.statusCode).toBe(400);
    expect(short.json().error.details.issues[0].path).toBe('temporary_password');
  });
});

describe('PATCH /api/v1/users/:id', () => {
  test('edits name, email, role and sites with the version; audits the changes', async () => {
    const user = (await req('POST', '/api/v1/users', admin, newUserBody())).json();
    const res = await req('PATCH', `/api/v1/users/${user.id}`, admin, {
      version: 1,
      name: 'Renamed',
      role: 'manager',
      site_ids: [siteB.id],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      name: 'Renamed',
      role: 'manager',
      site_ids: [siteB.id],
      version: 2,
    });
    const update = (await auditFor(user.id)).find((e) => e.action === 'user.update');
    expect(update?.details).toEqual({
      changes: {
        name: { from: 'New Person', to: 'Renamed' },
        role: { from: 'technician', to: 'manager' },
        site_ids: { from: [siteA.id], to: [siteB.id] },
      },
    });
  });

  test('making someone admin clears their sites; a stale version is 409', async () => {
    const user = (await req('POST', '/api/v1/users', admin, newUserBody())).json();
    const promoted = await req('PATCH', `/api/v1/users/${user.id}`, admin, {
      version: 1,
      role: 'admin',
    });
    expect(promoted.json()).toMatchObject({ role: 'admin', site_ids: [] });
    const stale = await req('PATCH', `/api/v1/users/${user.id}`, admin, { version: 1, name: 'X' });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { version: 2 } },
    });
  });

  test('email must stay unique; an unchanged edit writes nothing', async () => {
    const user = (await req('POST', '/api/v1/users', admin, newUserBody())).json();
    const taken = await req('PATCH', `/api/v1/users/${user.id}`, admin, {
      version: 1,
      email: requester.user.email,
    });
    expect(taken.json().error.code).toBe('EMAIL_TAKEN');
    const same = await req('PATCH', `/api/v1/users/${user.id}`, admin, {
      version: 1,
      name: user.name,
    });
    expect(same.json().version).toBe(1);
    expect((await auditFor(user.id)).map((e) => e.action)).toEqual(['user.create']);
  });

  test('an admin cannot change their own role (B-22), but can edit their own name', async () => {
    const self = await req('PATCH', `/api/v1/users/${admin.user.id}`, admin, {
      version: 1,
      role: 'manager',
    });
    expect(self.statusCode).toBe(409);
    expect(self.json().error.code).toBe('CANNOT_CHANGE_SELF');
    const rename = await req('PATCH', `/api/v1/users/${admin.user.id}`, admin, {
      version: 1,
      name: 'Ada A.',
    });
    expect(rename.statusCode).toBe(200);
  });

  test('404 unknown; 400 empty change or password field', async () => {
    expect(
      (await req('PATCH', `/api/v1/users/${newId()}`, admin, { version: 1, name: 'X' })).statusCode,
    ).toBe(404);
    expect(
      (await req('PATCH', `/api/v1/users/${technician.user.id}`, admin, { version: 1 })).statusCode,
    ).toBe(400);
    expect(
      (
        await req('PATCH', `/api/v1/users/${technician.user.id}`, admin, {
          version: 1,
          password: 'x',
        })
      ).statusCode,
    ).toBe(400);
  });
});

describe('disable and enable', () => {
  test('disabling ends every session at once; enabling lets the user in again', async () => {
    const victim = await signedIn(t.db, 'technician', [siteA.id]);
    expect((await req('GET', '/api/v1/auth/me', victim)).statusCode).toBe(200);

    const res = await req('POST', `/api/v1/users/${victim.user.id}/disable`, admin);
    expect(res.json()).toMatchObject({ disabled_at: NOW.toISOString(), version: 2 });
    expect(await sessionsOf(victim.user.id)).toEqual([]);
    expect((await req('GET', '/api/v1/auth/me', victim)).statusCode).toBe(401);

    // Repeating changes nothing.
    expect(
      (await req('POST', `/api/v1/users/${victim.user.id}/disable`, admin)).json().version,
    ).toBe(2);

    const enabled = await req('POST', `/api/v1/users/${victim.user.id}/enable`, admin);
    expect(enabled.json()).toMatchObject({ disabled_at: null, version: 3 });
    expect((await auditFor(victim.user.id)).map((e) => e.action)).toEqual([
      'user.disable',
      'user.enable',
    ]);
  });

  test('an admin cannot disable themselves (B-22)', async () => {
    const self = await req('POST', `/api/v1/users/${admin.user.id}/disable`, admin);
    expect(self.statusCode).toBe(409);
    expect(self.json().error.code).toBe('CANNOT_CHANGE_SELF');
  });

  test('two admins disabling each other at once: one wins, one enabled admin remains', async () => {
    // Through the API the acting admin is always enabled, so LAST_ADMIN can only happen in this
    // race; the enabled admins are locked, so the second change sees the first one.
    const t2 = await createTestApp({ now: () => NOW });
    try {
      const a = await signedIn(t2.db, 'admin');
      const b = await signedIn(t2.db, 'admin');
      const results = await Promise.all([
        t2.app.inject({
          method: 'POST',
          url: `/api/v1/users/${b.user.id}/disable`,
          headers: a.headers,
        }),
        t2.app.inject({
          method: 'POST',
          url: `/api/v1/users/${a.user.id}/disable`,
          headers: b.headers,
        }),
      ]);
      const outcomes = results
        .map((r) => (r.statusCode === 200 ? 'ok' : r.json().error.code))
        .sort();
      // The loser is refused by the rule, or (if it started after the winner committed) is
      // already signed out because it was disabled.
      expect(outcomes[0]).toMatch(/^(LAST_ADMIN|UNAUTHENTICATED)$/);
      expect(outcomes[1]).toBe('ok');
      const enabled = await t2.db
        .selectFrom('users')
        .select('id')
        .where('role', '=', 'admin')
        .where('disabled_at', 'is', null)
        .execute();
      expect(enabled).toHaveLength(1);
    } finally {
      await t2.close();
    }
  });
});

describe('temporary password and forced change (B-21)', () => {
  test('an admin sets a temporary password: sessions end, the old password stops working', async () => {
    const user = await signedIn(t.db, 'technician', [siteA.id]);
    const res = await req('POST', `/api/v1/users/${user.user.id}/temporary-password`, admin, {
      password: TEMP,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().is_password_temporary).toBe(true);
    expect(await sessionsOf(user.user.id)).toEqual([]);
    const events = await auditFor(user.user.id);
    expect(events.map((e) => e.action)).toEqual(['user.password_reset']);
    expect(JSON.stringify(events)).not.toContain(TEMP);
    expect(
      (
        await req('POST', `/api/v1/users/${user.user.id}/temporary-password`, admin, {
          password: 'short',
        })
      ).statusCode,
    ).toBe(400);
  });

  test('until changed, only me, logout and password work; then everything does', async () => {
    const created = (await req('POST', '/api/v1/users', admin, newUserBody())).json();
    const login = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: SAME_ORIGIN,
      payload: { email: created.email, password: TEMP },
    });
    expect(login.statusCode).toBe(200);
    const cookie = `manqi_session=${login.cookies.find((c) => c.name === 'manqi_session')?.value}`;
    const headers = { ...SAME_ORIGIN, cookie };

    expect(
      (await t.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers })).json().user
        .is_password_temporary,
    ).toBe(true);
    const blocked = await t.app.inject({ method: 'GET', url: '/api/v1/sites', headers });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe('PASSWORD_CHANGE_REQUIRED');

    const wrong = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/password',
      headers,
      payload: { current_password: 'not-it-at-all', new_password: 'my-own-password-1' },
    });
    expect(wrong.json().error.code).toBe('WRONG_PASSWORD');
    const same = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/password',
      headers,
      payload: { current_password: TEMP, new_password: TEMP },
    });
    expect(same.statusCode).toBe(400);

    const changed = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/password',
      headers,
      payload: { current_password: TEMP, new_password: 'my-own-password-1' },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().user.is_password_temporary).toBe(false);
    expect((await t.app.inject({ method: 'GET', url: '/api/v1/sites', headers })).statusCode).toBe(
      200,
    );
    const events = await auditFor(created.id);
    expect(events.at(-1)).toMatchObject({ action: 'user.password_change', actor_id: created.id });
    expect(JSON.stringify(events)).not.toContain('my-own-password-1');
  });

  test("changing one's password ends the other sessions only", async () => {
    const created = (await req('POST', '/api/v1/users', admin, newUserBody())).json();
    async function signIn(password: string) {
      const res = await t.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: SAME_ORIGIN,
        payload: { email: created.email, password },
      });
      expect(res.statusCode).toBe(200);
      return {
        ...SAME_ORIGIN,
        cookie: `manqi_session=${res.cookies.find((c) => c.name === 'manqi_session')?.value}`,
      };
    }
    const phone = await signIn(TEMP);
    const desktop = await signIn(TEMP);
    expect(await sessionsOf(created.id)).toHaveLength(2);

    const changed = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/password',
      headers: desktop,
      payload: { current_password: TEMP, new_password: 'my-new-password-2' },
    });
    expect(changed.statusCode).toBe(200);
    expect(await sessionsOf(created.id)).toHaveLength(1);
    expect(
      (await t.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: desktop })).statusCode,
    ).toBe(200);
    expect(
      (await t.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: phone })).statusCode,
    ).toBe(401);
  });

  test('the password route needs a session; signed out it is 401', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/password',
      headers: SAME_ORIGIN,
      payload: { current_password: 'x', new_password: 'long-enough-pass' },
    });
    expect(res.statusCode).toBe(401);
  });
});
