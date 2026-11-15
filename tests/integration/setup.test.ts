import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { verifyPassword } from '../../src/server/modules/auth/service.ts';
import { newId } from '../../src/shared/ids.ts';
import { insertUser } from '../factories.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-15T09:00:00.000Z');
const TOKEN = 'test-setup-token-0123456789';
const HEADERS = { host: 'localhost:3000', origin: 'http://localhost:3000' };
const PASSWORD = 'first-admin-password';

function body(overrides: Record<string, unknown> = {}) {
  return {
    op_id: newId(),
    setup_token: TOKEN,
    name: 'Ada Admin',
    email: 'Ada@Example.test',
    password: PASSWORD,
    ...overrides,
  };
}

async function post(t: TestApp, payload: Record<string, unknown>) {
  return t.app.inject({ method: 'POST', url: '/api/v1/setup', headers: HEADERS, payload });
}

async function status(t: TestApp) {
  return (await t.app.inject({ method: 'GET', url: '/api/v1/setup', headers: HEADERS })).json();
}

describe('first-run setup on an empty database', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ now: () => NOW, setupToken: TOKEN });
  });
  afterAll(() => t.close());

  test('GET reports that setup is needed', async () => {
    expect(await status(t)).toEqual({ needed: true });
  });

  test('a wrong token is refused with 403 and creates nothing', async () => {
    const res = await post(t, body({ setup_token: 'wrong-token' }));
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('FORBIDDEN');
    expect(await t.db.selectFrom('users').select('id').execute()).toEqual([]);
  });

  test('validates the body (short password, bad email, missing name and op_id)', async () => {
    const res = await post(t, { setup_token: TOKEN, email: 'nope', password: 'short', name: ' ' });
    expect(res.statusCode).toBe(400);
    const paths = res.json().error.details.issues.map((i: { path: string }) => i.path);
    expect(paths.sort()).toEqual(['email', 'name', 'op_id', 'password']);
  });

  test('creates the admin, audits it, signs them in, and closes setup', async () => {
    const payload = body();
    const res = await post(t, payload);
    expect(res.statusCode).toBe(201);
    const user = res.json().user;
    expect(user).toMatchObject({
      email: 'ada@example.test',
      name: 'Ada Admin',
      role: 'admin',
      site_ids: [],
      is_password_temporary: false,
    });

    const row = await t.db
      .selectFrom('users')
      .selectAll()
      .where('id', '=', user.id)
      .executeTakeFirstOrThrow();
    expect(row.created_at).toEqual(NOW);
    expect(await verifyPassword(PASSWORD, row.password_hash)).toBe(true);

    const audit = await t.db.selectFrom('audit_events').selectAll().execute();
    expect(audit).toEqual([
      expect.objectContaining({
        occurred_at: NOW,
        actor_type: 'system',
        actor_id: null,
        action: 'user.create',
        entity_type: 'user',
        entity_id: user.id,
        site_id: null,
        details: { role: 'admin', email: 'ada@example.test', site_ids: [], via: 'setup' },
      }),
    ]);

    // Signed in: the cookie works for /auth/me.
    const cookie = res.cookies.find((c) => c.name === 'manqi_session');
    const me = await t.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { ...HEADERS, cookie: `manqi_session=${cookie?.value}` },
    });
    expect(me.json().user.id).toBe(user.id);

    expect(await status(t)).toEqual({ needed: false });

    // A retry of the same operation returns the same user and does not create another one.
    const retry = await post(t, payload);
    expect(retry.statusCode).toBe(201);
    expect(retry.json().user.id).toBe(user.id);
    expect(await t.db.selectFrom('users').select('id').execute()).toHaveLength(1);
    expect(await t.db.selectFrom('audit_events').select('id').execute()).toHaveLength(1);
  });

  test('afterwards, any new attempt gets 409 SETUP_COMPLETE, even with the old token', async () => {
    const res = await post(t, body({ email: 'eve@example.test' }));
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('SETUP_COMPLETE');
    // A replayed op_id needs the original token as well.
    expect(await t.db.selectFrom('users').select('id').execute()).toHaveLength(1);
  });
});

describe('setup races and late users', () => {
  test('two simultaneous requests create exactly one admin', async () => {
    const t = await createTestApp({ now: () => NOW, setupToken: TOKEN });
    try {
      const results = await Promise.all([
        post(t, body({ email: 'one@example.test' })),
        post(t, body({ email: 'two@example.test' })),
      ]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
      expect(await t.db.selectFrom('users').select('id').execute()).toHaveLength(1);
    } finally {
      await t.close();
    }
  });

  test('a user created elsewhere (CLI) after start-up closes setup', async () => {
    const t = await createTestApp({ now: () => NOW, setupToken: TOKEN });
    try {
      await insertUser(t.db, { role: 'admin' });
      // The status already reflects the database, before any setup attempt.
      expect(await status(t)).toEqual({ needed: false });
      const res = await post(t, body());
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('SETUP_COMPLETE');
      expect(await status(t)).toEqual({ needed: false });
    } finally {
      await t.close();
    }
  });

  test('without a setup token (users existed at start-up) setup is not available', async () => {
    const t = await createTestApp({ now: () => NOW });
    try {
      expect(await status(t)).toEqual({ needed: false });
      const res = await post(t, body());
      expect(res.statusCode).toBe(409);
    } finally {
      await t.close();
    }
  });
});
