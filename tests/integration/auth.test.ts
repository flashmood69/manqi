import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { hashPassword } from '../../src/server/modules/auth/service.ts';
import { DEFAULT_PERMISSION_SETTINGS } from '../../src/shared/domain/permissions.ts';
import { insertSession, insertSite, insertUser, insertUserSite } from '../factories.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

type LogLine = Record<string, unknown> & { level: number; msg: string };

const PASSWORD = 'Test-password-1';
const START = new Date('2026-11-14T10:00:00.000Z');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const ORIGIN = 'http://localhost:3000';

let t: TestApp;
let clock = START;
const logLines: LogLine[] = [];
let passwordHash: string;

beforeAll(async () => {
  t = await createTestApp({
    now: () => clock,
    publicUrl: 'https://manqi.example.test',
    logLevel: 'info',
    logStream: { write: (line: string) => logLines.push(JSON.parse(line)) },
  });
  passwordHash = await hashPassword(PASSWORD);
});
afterAll(() => t.close());
beforeEach(() => {
  clock = START;
});

/** The test app is reached as http://localhost:3000 (inject's default Host is localhost:80). */
const HOST = { host: 'localhost:3000' };

async function newUser(overrides: Parameters<typeof insertUser>[1] = {}) {
  return insertUser(t.db, { password_hash: passwordHash, ...overrides });
}

async function login(email: string, password = PASSWORD, ip = '10.0.0.1') {
  return t.app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { ...HOST, origin: ORIGIN },
    remoteAddress: ip,
    payload: { email, password },
  });
}

function sessionCookie(res: { cookies: Array<{ name: string; value: string }> }): string {
  const cookie = res.cookies.find((c) => c.name === 'manqi_session');
  if (!cookie) throw new Error('no session cookie');
  return cookie.value;
}

async function me(token: string) {
  return t.app.inject({
    method: 'GET',
    url: '/api/v1/auth/me',
    headers: { ...HOST, cookie: `manqi_session=${token}` },
  });
}

describe('POST /api/v1/auth/login', () => {
  test('returns the user and sets a hardened session cookie; only the token hash is stored', async () => {
    const site = await insertSite(t.db);
    const user = await newUser({ email: 'tech@example.test', role: 'technician' });
    await insertUserSite(t.db, { user_id: user.id, site_id: site.id });

    const res = await login('Tech@Example.test');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      user: {
        id: user.id,
        email: 'tech@example.test',
        name: user.name,
        role: 'technician',
        site_ids: [site.id],
        is_password_temporary: false,
        permission_settings: DEFAULT_PERMISSION_SETTINGS,
        locale: null,
      },
    });

    const cookie = res.cookies.find((c) => c.name === 'manqi_session');
    expect(cookie).toMatchObject({
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
      secure: true, // public URL is https
      maxAge: 14 * 24 * 60 * 60,
    });
    const token = sessionCookie(res);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const sessions = await t.db
      .selectFrom('sessions')
      .selectAll()
      .where('user_id', '=', user.id)
      .execute();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      token_hash: createHash('sha256').update(token).digest('hex'),
      created_at: START,
      last_seen_at: START,
      expires_at: new Date(START.getTime() + 14 * DAY),
    });
  });

  test('wrong password, unknown email and disabled user get the same 401', async () => {
    await newUser({ email: 'known@example.test' });
    await newUser({ email: 'gone@example.test', disabled_at: START });
    const responses = [
      await login('known@example.test', 'wrong-password', '10.0.1.1'),
      await login('nobody@example.test', PASSWORD, '10.0.1.2'),
      await login('gone@example.test', PASSWORD, '10.0.1.3'),
    ];
    for (const res of responses) {
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({
        error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is wrong.', details: {} },
      });
      expect(res.cookies).toEqual([]);
    }
  });

  test('a failed login is logged with the email, never with the password', async () => {
    await login('nobody-log@example.test', 'secret-attempt-1', '10.0.1.9');
    const line = logLines.find(
      (l) => l.msg === 'Login failed' && l.email === 'nobody-log@example.test',
    );
    expect(line?.level).toBe(40);
    expect(JSON.stringify(logLines)).not.toContain('secret-attempt-1');
    expect(JSON.stringify(logLines)).not.toContain(PASSWORD);
  });

  test('validates the body', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { ...HOST, origin: ORIGIN },
      payload: { email: 'not-an-email', password: '' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
    expect(
      res
        .json()
        .error.details.issues.map((i: { path: string }) => i.path)
        .sort(),
    ).toEqual(['email', 'password']);
  });

  test('a temporary password still logs in and is reported by the user payload', async () => {
    await newUser({ email: 'temp@example.test', is_password_temporary: true });
    const res = await login('temp@example.test', PASSWORD, '10.0.2.1');
    expect(res.statusCode).toBe(200);
    expect(res.json().user.is_password_temporary).toBe(true);
  });

  test('is rate limited to 10 attempts per 15 minutes per IP and email', async () => {
    await newUser({ email: 'limited@example.test' });
    const ip = '10.0.3.1';
    for (let i = 0; i < 10; i += 1) {
      expect((await login('limited@example.test', 'wrong', ip)).statusCode).toBe(401);
    }
    const blocked = await login('limited@example.test', PASSWORD, ip);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.code).toBe('RATE_LIMITED');

    // Other emails from the same IP and the same email from another IP are not blocked.
    expect((await login('other-limit@example.test', 'wrong', ip)).statusCode).toBe(401);
    expect((await login('LIMITED@example.test', PASSWORD, '10.0.3.2')).statusCode).toBe(200);
  });
});

describe('GET /api/v1/auth/me', () => {
  test('returns the signed-in user; admins have no site list', async () => {
    const admin = await newUser({ email: 'admin@example.test', role: 'admin' });
    const token = sessionCookie(await login('admin@example.test', PASSWORD, '10.0.4.1'));
    const res = await me(token);
    expect(res.statusCode).toBe(200);
    expect(res.json().user).toMatchObject({ id: admin.id, role: 'admin', site_ids: [] });
  });

  test('401 without a cookie or with an unknown token', async () => {
    for (const headers of [HOST, { ...HOST, cookie: 'manqi_session=not-a-real-token' }]) {
      const res = await t.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe('UNAUTHENTICATED');
    }
  });

  test('an expired session is rejected', async () => {
    await newUser({ email: 'expired@example.test' });
    const token = sessionCookie(await login('expired@example.test', PASSWORD, '10.0.5.1'));
    clock = new Date(START.getTime() + 14 * DAY);
    expect((await me(token)).statusCode).toBe(401);
  });

  test('a session of a disabled user is rejected', async () => {
    const user = await newUser({ email: 'disabled-later@example.test' });
    const token = sessionCookie(await login('disabled-later@example.test', PASSWORD, '10.0.5.2'));
    await t.db.updateTable('users').set({ disabled_at: START }).where('id', '=', user.id).execute();
    expect((await me(token)).statusCode).toBe(401);
  });

  test('a deleted (revoked) session is rejected', async () => {
    const user = await newUser();
    const token = 'revoked-token-value';
    await insertSession(t.db, {
      user_id: user.id,
      token_hash: createHash('sha256').update(token).digest('hex'),
      created_at: START,
      expires_at: new Date(START.getTime() + DAY),
    });
    expect((await me(token)).statusCode).toBe(200);
    await t.db.deleteFrom('sessions').where('user_id', '=', user.id).execute();
    expect((await me(token)).statusCode).toBe(401);
  });

  test('sliding expiry: refreshed after 5 minutes of use, not on every request', async () => {
    const user = await newUser({ email: 'slide@example.test' });
    const token = sessionCookie(await login('slide@example.test', PASSWORD, '10.0.6.1'));
    const read = () =>
      t.db
        .selectFrom('sessions')
        .select(['last_seen_at', 'expires_at'])
        .where('user_id', '=', user.id)
        .executeTakeFirstOrThrow();

    clock = new Date(START.getTime() + 4 * MINUTE);
    const early = await me(token);
    expect(early.cookies).toEqual([]);
    expect(await read()).toEqual({
      last_seen_at: START,
      expires_at: new Date(START.getTime() + 14 * DAY),
    });

    clock = new Date(START.getTime() + 10 * DAY);
    const later = await me(token);
    expect(later.statusCode).toBe(200);
    expect(sessionCookie(later)).toBe(token);
    expect(await read()).toEqual({
      last_seen_at: clock,
      expires_at: new Date(clock.getTime() + 14 * DAY),
    });

    // Past the original expiry, still signed in thanks to the refresh.
    clock = new Date(START.getTime() + 20 * DAY);
    expect((await me(token)).statusCode).toBe(200);
  });
});

describe('POST /api/v1/auth/logout', () => {
  test('deletes the session and clears the cookie', async () => {
    const user = await newUser({ email: 'bye@example.test' });
    const token = sessionCookie(await login('bye@example.test', PASSWORD, '10.0.7.1'));
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { ...HOST, origin: ORIGIN, cookie: `manqi_session=${token}` },
    });
    expect(res.statusCode).toBe(204);
    const cleared = res.cookies.find((c) => c.name === 'manqi_session');
    expect(cleared?.value).toBe('');
    expect(cleared?.maxAge).toBe(0);
    expect(
      await t.db.selectFrom('sessions').select('id').where('user_id', '=', user.id).execute(),
    ).toEqual([]);
    expect((await me(token)).statusCode).toBe(401);
  });

  test('without a session it still answers 204', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { ...HOST, origin: ORIGIN },
    });
    expect(res.statusCode).toBe(204);
  });
});

describe('CSRF protection for mutating API requests', () => {
  async function logout(headers: Record<string, string>) {
    return t.app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers });
  }

  test('a foreign Origin is rejected', async () => {
    const res = await logout({
      ...HOST,
      origin: 'https://evil.example',
      cookie: 'manqi_session=x',
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('FORBIDDEN');
    expect((await logout({ ...HOST, origin: 'null' })).statusCode).toBe(403);
    // Same host name, other scheme or port, is another origin.
    expect((await logout({ ...HOST, origin: 'http://localhost:3001' })).statusCode).toBe(403);
  });

  test('the Origin may match the Host header or the public URL', async () => {
    expect((await logout({ ...HOST, origin: ORIGIN })).statusCode).toBe(204);
    expect((await logout({ ...HOST, origin: 'https://manqi.example.test' })).statusCode).toBe(204);
    // The Vite dev proxy keeps Host as localhost:5173.
    expect(
      (await logout({ host: 'localhost:5173', origin: 'http://localhost:5173' })).statusCode,
    ).toBe(204);
  });

  test('without an Origin, requests carrying a session cookie are rejected', async () => {
    expect((await logout({ ...HOST, cookie: 'manqi_session=x' })).statusCode).toBe(403);
    // Non-browser clients without a session cookie (devices, scripts) are not affected.
    expect((await logout(HOST)).statusCode).toBe(204);
  });

  test('GET requests are not checked', async () => {
    const res = await t.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { ...HOST, origin: 'https://evil.example' },
    });
    expect(res.statusCode).toBe(401);
  });

  test('text/plain bodies (sendable by cross-site forms) are refused with 415', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { ...HOST, 'content-type': 'text/plain' },
      payload: '{"email":"a@example.test","password":"x"}',
    });
    expect(res.statusCode).toBe(415);
    expect(res.json().error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });
});

test('without an https public URL the cookie is not Secure (plain-http localhost)', async () => {
  const local = await createTestApp({ now: () => START, publicUrl: 'http://localhost:3000' });
  try {
    await insertUser(local.db, { email: 'local@example.test', password_hash: passwordHash });
    const res = await local.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { ...HOST, origin: ORIGIN },
      payload: { email: 'local@example.test', password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    expect(res.cookies.find((c) => c.name === 'manqi_session')?.secure).toBeUndefined();
  } finally {
    await local.close();
  }
});

describe('PUT /api/v1/auth/locale', () => {
  async function change(token: string, payload: unknown) {
    return t.app.inject({
      method: 'PUT',
      url: '/api/v1/auth/locale',
      headers: { ...HOST, origin: ORIGIN, cookie: `manqi_session=${token}` },
      payload: payload as object,
    });
  }
  function events(userId: string) {
    return t.db
      .selectFrom('audit_events')
      .select(['action', 'actor_id', 'details'])
      .where('entity_id', '=', userId)
      .where('action', '=', 'user.locale_change')
      .orderBy('id')
      .execute();
  }

  test('saves the language of the own account only; repeating it changes nothing', async () => {
    const user = await newUser({ email: 'lingua@example.test', role: 'requester' });
    const other = await newUser({ email: 'other-language@example.test' });
    const token = sessionCookie(await login('lingua@example.test'));
    expect((await me(token)).json().user.locale).toBeNull();

    for (let i = 0; i < 2; i++) {
      const res = await change(token, { locale: 'it' });
      expect(res.statusCode).toBe(200);
      expect(res.json().user).toMatchObject({ id: user.id, locale: 'it' });
    }
    expect((await me(token)).json().user.locale).toBe('it');
    expect(await events(user.id)).toEqual([
      { action: 'user.locale_change', actor_id: user.id, details: { before: null, after: 'it' } },
    ]);
    const row = await t.db
      .selectFrom('users')
      .select('locale')
      .where('id', '=', other.id)
      .executeTakeFirstOrThrow();
    expect(row.locale).toBeNull();

    // Back to the browser's language.
    expect((await change(token, { locale: null })).json().user.locale).toBeNull();
    expect(await events(user.id)).toHaveLength(2);
  });

  test('refuses unknown languages, other fields and signed-out callers', async () => {
    await newUser({ email: 'lingua2@example.test' });
    const token = sessionCookie(await login('lingua2@example.test'));
    for (const payload of [{ locale: 'xx' }, {}, { locale: 'it', user_id: 'x' }]) {
      const res = await change(token, payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_FAILED');
    }
    expect((await change('unknown', { locale: 'it' })).statusCode).toBe(401);
  });
});
