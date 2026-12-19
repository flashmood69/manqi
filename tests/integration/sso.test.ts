// OIDC single sign-on (PRD IAM-05, DECISIONS A-12, B-103) against the mock provider in
// ./oidc-provider.ts: the authorization code flow with PKCE, state and nonce; ID token checks;
// matching, binding and auto-provisioning; the admin settings; unlinking.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { hashPassword } from '../../src/server/modules/auth/service.ts';
import { insertSite, insertUser } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';
import {
  CLIENT_ID,
  CLIENT_SECRET,
  type MockProvider,
  startMockProvider,
} from './oidc-provider.ts';

type LogLine = Record<string, unknown> & { msg: string };

const PUBLIC_URL = 'http://localhost:3000';
const REDIRECT_URI = `${PUBLIC_URL}/api/v1/auth/oidc/callback`;
const PASSWORD = 'Test-password-1';

let t: TestApp;
let idp: MockProvider;
let admin: SignedIn;
const logLines: string[] = [];

/** Each flow from its own address, so the per-IP SSO rate limit never interferes. */
let ipCounter = 0;
function nextIp(): string {
  ipCounter += 1;
  return `10.1.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

beforeAll(async () => {
  idp = await startMockProvider();
  t = await createTestApp({
    publicUrl: PUBLIC_URL,
    logLevel: 'info',
    logStream: { write: (line: string) => logLines.push(line) },
  });
  admin = await signedIn(t.db, 'admin');
});
afterAll(async () => {
  await t.close();
  await idp.close();
});

const ENABLED = {
  enabled: true,
  display_name: 'Test IdP',
  issuer: '',
  client_id: CLIENT_ID,
  client_secret: CLIENT_SECRET,
  trust_unverified_email: false,
  prompt_login: false,
  auto_provision: false,
  default_role: 'requester',
  allowed_domains: [] as string[],
};

/** Writes the `oidc` setting directly (the admin API has its own tests below). */
async function configure(overrides: Partial<typeof ENABLED> = {}) {
  const value = JSON.stringify({ ...ENABLED, issuer: idp.issuer, ...overrides });
  await t.db
    .insertInto('settings')
    .values({ setting_key: 'oidc', setting_value: value, updated_at: new Date() })
    .onConflict((oc) => oc.column('setting_key').doUpdateSet({ setting_value: value }))
    .execute();
}

beforeEach(async () => {
  idp.tamper = {};
  idp.clientSecret = CLIENT_SECRET;
  await configure();
});

type Cookie = {
  name: string;
  value: string;
  httpOnly?: boolean;
  sameSite?: string;
  path?: string;
  maxAge?: number;
};

function cookieOf(res: { cookies: Cookie[] }, name: string): Cookie | undefined {
  return res.cookies.find((c) => c.name === name);
}

type Flow = {
  start: Awaited<ReturnType<TestApp['app']['inject']>>;
  callback: Awaited<ReturnType<TestApp['app']['inject']>> | null;
  /** The callback URL the provider redirected to. */
  callbackUrl: URL | null;
  pendingCookie: string | null;
};

/**
 * Runs the browser's part: start → provider → callback. `alter` may change the callback URL
 * (e.g. its state) or the pending cookie before the callback is sent.
 */
async function ssoFlow(
  options: {
    next?: string;
    ip?: string;
    cookie?: string;
    alter?: (url: URL) => void;
    pendingCookie?: string | null;
  } = {},
): Promise<Flow> {
  const ip = options.ip ?? nextIp();
  const query = options.next === undefined ? '' : `?next=${encodeURIComponent(options.next)}`;
  const start = await t.app.inject({
    method: 'GET',
    url: `/api/v1/auth/oidc/start${query}`,
    headers: { host: 'localhost:3000' },
    remoteAddress: ip,
  });
  const location = start.headers.location as string | undefined;
  if (start.statusCode !== 302 || !location?.startsWith(idp.issuer)) {
    return { start, callback: null, callbackUrl: null, pendingCookie: null };
  }
  const pending = cookieOf(start, 'manqi_oidc')?.value ?? null;
  const fromIdp = await fetch(location, { redirect: 'manual' });
  const callbackUrl = new URL(fromIdp.headers.get('location') as string);
  options.alter?.(callbackUrl);
  const pendingCookie = options.pendingCookie === undefined ? pending : options.pendingCookie;
  const cookies = [
    ...(pendingCookie ? [`manqi_oidc=${pendingCookie}`] : []),
    ...(options.cookie ? [options.cookie] : []),
  ];
  const callback = await t.app.inject({
    method: 'GET',
    url: `${callbackUrl.pathname}${callbackUrl.search}`,
    headers: { host: 'localhost:3000', ...(cookies.length ? { cookie: cookies.join('; ') } : {}) },
    remoteAddress: ip,
  });
  return { start, callback, callbackUrl, pendingCookie: pending };
}

async function me(sessionToken: string) {
  return t.app.inject({
    method: 'GET',
    url: '/api/v1/auth/me',
    headers: { ...SAME_ORIGIN, cookie: `manqi_session=${sessionToken}` },
  });
}

function sessionOf(flow: Flow): string {
  const c = flow.callback && cookieOf(flow.callback, 'manqi_session');
  if (!c?.value) throw new Error('no session cookie');
  return c.value;
}

async function auditOf(action: string, entityId?: string | null) {
  let q = t.db.selectFrom('audit_events').selectAll().where('action', '=', action);
  if (entityId !== undefined) {
    q = entityId === null ? q.where('entity_id', 'is', null) : q.where('entity_id', '=', entityId);
  }
  return q.orderBy('occurred_at').orderBy('id').execute();
}

let subCounter = 0;
function newSub(): string {
  subCounter += 1;
  return `sub-${subCounter}-${Math.random().toString(36).slice(2)}`;
}

async function userRow(id: string) {
  return t.db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
}

describe('login page info and SSO off', () => {
  test('GET /auth/oidc tells the login page whether to show the button', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/v1/auth/oidc' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ enabled: true, display_name: 'Test IdP' });
    await configure({ enabled: false });
    expect((await t.app.inject({ method: 'GET', url: '/api/v1/auth/oidc' })).json()).toEqual({
      enabled: false,
      display_name: '',
    });
  });

  test('with no setting at all, SSO is off and start goes back to the login page', async () => {
    await t.db.deleteFrom('settings').where('setting_key', '=', 'oidc').execute();
    const info = await t.app.inject({ method: 'GET', url: '/api/v1/auth/oidc' });
    expect(info.json()).toEqual({ enabled: false, display_name: '' });
    const flow = await ssoFlow();
    expect(flow.start.statusCode).toBe(302);
    expect(flow.start.headers.location).toBe('/login?sso_error=unavailable');
    const callback = await t.app.inject({
      method: 'GET',
      url: '/api/v1/auth/oidc/callback?code=x&state=y',
      remoteAddress: nextIp(),
    });
    expect(callback.headers.location).toBe('/login?sso_error=unavailable');
  });

  test('password login keeps working with SSO on', async () => {
    const user = await insertUser(t.db, { password_hash: await hashPassword(PASSWORD) });
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: SAME_ORIGIN,
      remoteAddress: nextIp(),
      payload: { email: user.email, password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
  });
});

describe('happy path', () => {
  test('first sign-in matches the email case-insensitively, binds the identity, opens a session', async () => {
    const user = await insertUser(t.db, { email: 'ana.happy@example.test', role: 'manager' });
    const old = await signedIn(t.db, 'technician');
    const sub = newSub();
    idp.user = { sub, email: ' Ana.Happy@Example.TEST ', email_verified: true, name: 'Ana' };

    const oldCookie = old.headers.cookie as string;
    const flow = await ssoFlow({ next: '/work-orders?status=open', cookie: oldCookie });

    // Authorization request: code flow, PKCE S256, state, nonce, our redirect URI.
    const p = idp.lastAuthorize as URLSearchParams;
    expect(p.get('response_type')).toBe('code');
    expect(p.get('client_id')).toBe(CLIENT_ID);
    expect(p.get('redirect_uri')).toBe(REDIRECT_URI);
    expect(p.get('scope')).toBe('openid email profile');
    expect(p.get('code_challenge_method')).toBe('S256');
    expect(p.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(p.get('state')).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    expect(p.get('nonce')).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    expect(p.get('prompt')).toBeNull();
    const pendingSet = cookieOf(flow.start, 'manqi_oidc');
    expect(pendingSet?.httpOnly).toBe(true);
    expect(pendingSet?.sameSite).toBe('Lax');
    expect(pendingSet?.path).toBe('/api/v1/auth/oidc');

    const callback = flow.callback as NonNullable<Flow['callback']>;
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe('/work-orders?status=open');
    // The pending cookie is cleared; a fresh session id is issued (session fixation).
    expect(cookieOf(callback, 'manqi_oidc')?.maxAge).toBe(0);
    const token = sessionOf(flow);
    expect(oldCookie).not.toContain(token);
    const session = await me(token);
    expect(session.statusCode).toBe(200);
    expect(session.json().user).toMatchObject({ id: user.id, email: 'ana.happy@example.test' });
    // The session the browser had before is gone.
    expect((await me(oldCookie.replace('manqi_session=', ''))).statusCode).toBe(401);

    const row = await userRow(user.id);
    expect(row.oidc_issuer).toBe(idp.issuer);
    expect(row.oidc_subject).toBe(sub);
    // ManQI keeps its own name and email (B-103 point 2).
    expect(row.name).not.toBe('Ana');

    const sessionRow = await t.db
      .selectFrom('sessions')
      .select('auth_method')
      .where('user_id', '=', user.id)
      .executeTakeFirstOrThrow();
    expect(sessionRow.auth_method).toBe('oidc');

    const link = await auditOf('user.sso_link', user.id);
    expect(link).toHaveLength(1);
    expect(link[0]?.details).toEqual({ issuer: idp.issuer, email: 'ana.happy@example.test' });
    const login = await auditOf('auth.login', user.id);
    expect(login.at(-1)?.details).toEqual({ method: 'oidc' });
    expect(login.at(-1)?.actor_id).toBe(user.id);
  });

  test('a public client (no secret) works with PKCE only', async () => {
    idp.clientSecret = null;
    await configure({ client_secret: '' });
    const user = await insertUser(t.db, { email: 'pub@example.test' });
    idp.user = { sub: newSub(), email: 'pub@example.test', email_verified: true };
    const flow = await ssoFlow();
    expect(flow.callback?.headers.location).toBe('/');
    expect((await me(sessionOf(flow))).json().user.id).toBe(user.id);
  });

  test('prompt=login is sent when the setting is on (B-103 point 8)', async () => {
    await configure({ prompt_login: true });
    await insertUser(t.db, { email: 'prompt@example.test' });
    idp.user = { sub: newSub(), email: 'prompt@example.test', email_verified: true };
    await ssoFlow();
    expect(idp.lastAuthorize?.get('prompt')).toBe('login');
  });

  test('a linked user signs in by issuer + subject after the email changed at the provider', async () => {
    const ana = await insertUser(t.db, { email: 'ana.moves@example.test' });
    const bob = await insertUser(t.db, { email: 'bob.target@example.test' });
    const sub = newSub();
    idp.user = { sub, email: 'ana.moves@example.test', email_verified: true };
    await ssoFlow();
    // At the provider, Ana's email becomes Bob's: she still signs in as Ana, never as Bob.
    idp.user = { sub, email: 'bob.target@example.test', email_verified: false };
    const flow = await ssoFlow();
    expect((await me(sessionOf(flow))).json().user.id).toBe(ana.id);
    expect((await userRow(bob.id)).oidc_subject).toBeNull();
  });

  test('an SSO session is not stopped by a temporary password (B-103 point 7)', async () => {
    const user = await insertUser(t.db, {
      email: 'temp.sso@example.test',
      is_password_temporary: true,
    });
    idp.user = { sub: newSub(), email: 'temp.sso@example.test', email_verified: true };
    const token = sessionOf(await ssoFlow());
    expect((await me(token)).json().user.is_password_temporary).toBe(false);
    const sites = await t.app.inject({
      method: 'GET',
      url: '/api/v1/sites',
      headers: { ...SAME_ORIGIN, cookie: `manqi_session=${token}` },
    });
    expect(sites.statusCode).toBe(200);
    // The flag stays for the next password sign-in.
    expect((await userRow(user.id)).is_password_temporary).toBe(true);
  });
});

describe('return path (no open redirect)', () => {
  test.each([
    ['//evil.example', '/'],
    ['https://evil.example/x', '/'],
    ['/\\evil.example', '/'],
    ['/login?next=/x', '/'],
    ['javascript:alert(1)', '/'],
    ['/assets/a/PUMP-01#top', '/assets/a/PUMP-01#top'],
  ])('next=%s → %s', async (next, expected) => {
    const email = `next-${newSub()}@example.test`;
    await insertUser(t.db, { email });
    idp.user = { sub: newSub(), email, email_verified: true };
    const flow = await ssoFlow({ next });
    expect(flow.callback?.statusCode).toBe(302);
    expect(flow.callback?.headers.location).toBe(expected);
  });
});

describe('token and flow checks', () => {
  async function expectFailed(flow: Flow, code = 'failed') {
    expect(flow.callback?.statusCode).toBe(302);
    expect(flow.callback?.headers.location).toBe(`/login?sso_error=${code}`);
    expect(flow.callback && cookieOf(flow.callback, 'manqi_session')).toBeUndefined();
  }

  async function knownUser() {
    const email = `chk-${newSub()}@example.test`;
    const user = await insertUser(t.db, { email });
    idp.user = { sub: newSub(), email, email_verified: true };
    return user;
  }

  test.each([
    ['a bad signature', { badSignature: true }],
    ['a wrong issuer', { issuer: 'http://127.0.0.1:1/other' }],
    ['a wrong audience', { audience: 'someone-else' }],
    ['an expired token', { expired: true }],
    ['a nonce mismatch', { nonce: 'not-the-nonce' }],
  ])('%s is refused and nothing is bound or audited', async (_label, tamper) => {
    const user = await knownUser();
    idp.tamper = tamper;
    const failedBefore = (await auditOf('auth.sso_failed')).length;
    await expectFailed(await ssoFlow());
    expect((await userRow(user.id)).oidc_subject).toBeNull();
    expect(await auditOf('auth.login', user.id)).toHaveLength(0);
    // Failures before a valid ID token only go to the log (B-103 point 12).
    expect(await auditOf('auth.sso_failed')).toHaveLength(failedBefore);
  });

  test('a state mismatch is refused before the code is used', async () => {
    await knownUser();
    const tokenHits = idp.hits.get('/token') ?? 0;
    await expectFailed(await ssoFlow({ alter: (u) => u.searchParams.set('state', 'forged') }));
    expect(idp.hits.get('/token') ?? 0).toBe(tokenHits);
  });

  test('a callback without the pending cookie (another browser) is refused', async () => {
    await knownUser();
    await expectFailed(await ssoFlow({ pendingCookie: null }));
    await expectFailed(await ssoFlow({ pendingCookie: 'unknown-value' }));
  });

  test('a callback cannot be replayed', async () => {
    await knownUser();
    const flow = await ssoFlow();
    expect(flow.callback?.headers.location).toBe('/');
    const url = flow.callbackUrl as URL;
    const again = await t.app.inject({
      method: 'GET',
      url: `${url.pathname}${url.search}`,
      headers: { host: 'localhost:3000', cookie: `manqi_oidc=${flow.pendingCookie}` },
      remoteAddress: nextIp(),
    });
    expect(again.headers.location).toBe('/login?sso_error=failed');
  });

  test('an error answer from the provider (user cancelled) goes back to the login page', async () => {
    await knownUser();
    await expectFailed(
      await ssoFlow({
        alter: (u) => {
          u.searchParams.delete('code');
          u.searchParams.set('error', 'access_denied');
        },
      }),
    );
  });

  test('a wrong client secret fails at the token endpoint', async () => {
    await knownUser();
    await configure({ client_secret: 'wrong-secret' });
    await expectFailed(await ssoFlow());
  });

  test('a provider that cannot be reached: back to the login page, password still offered', async () => {
    const down = await startMockProvider();
    const issuer = down.issuer;
    await down.close();
    await configure({ issuer });
    const flow = await ssoFlow();
    expect(flow.start.statusCode).toBe(302);
    expect(flow.start.headers.location).toBe('/login?sso_error=unavailable');
    // The login page info does not contact the provider.
    expect((await t.app.inject({ method: 'GET', url: '/api/v1/auth/oidc' })).json().enabled).toBe(
      true,
    );
  });

  test('starts and callbacks are rate limited per address', async () => {
    const ip = nextIp();
    for (let i = 0; i < 30; i++) {
      const res = await t.app.inject({
        method: 'GET',
        url: '/api/v1/auth/oidc/callback?code=x&state=y',
        remoteAddress: ip,
      });
      expect(res.headers.location).toBe('/login?sso_error=failed');
    }
    const limited = await t.app.inject({
      method: 'GET',
      url: '/api/v1/auth/oidc/callback?code=x&state=y',
      remoteAddress: ip,
    });
    expect(limited.statusCode).toBe(302);
    expect(limited.headers.location).toBe('/login?sso_error=rate_limited');
  });

  test('codes, states, tokens and the client secret never reach the log', async () => {
    await knownUser();
    const flow = await ssoFlow();
    const url = flow.callbackUrl as URL;
    const code = url.searchParams.get('code') as string;
    const state = url.searchParams.get('state') as string;
    const session = sessionOf(flow);
    const all = logLines.join('\n');
    for (const secret of [code, state, session, flow.pendingCookie as string, CLIENT_SECRET]) {
      expect(all).not.toContain(secret);
    }
    expect(all).toContain('/api/v1/auth/oidc/callback');
  });
});

describe('matching rules (B-103 points 1–5)', () => {
  async function refusedWith(reason: string) {
    const flow = await ssoFlow();
    expect(flow.callback?.headers.location).toBe(`/login?sso_error=${reason}`);
    expect(flow.callback && cookieOf(flow.callback, 'manqi_session')).toBeUndefined();
  }

  test('an unverified email is refused and audited; a trusted provider accepts it', async () => {
    const user = await insertUser(t.db, { email: 'unverified@example.test' });
    idp.user = { sub: newSub(), email: 'unverified@example.test', email_verified: false };
    await refusedWith('email_unverified');
    const failed = await auditOf('auth.sso_failed');
    expect(failed.at(-1)?.details).toEqual({
      reason: 'email_unverified',
      email: 'unverified@example.test',
      issuer: idp.issuer,
    });
    expect(failed.at(-1)?.actor_type).toBe('system');

    // Microsoft Entra ID sends no email_verified at all.
    idp.user = { sub: newSub(), email: 'unverified@example.test' };
    await refusedWith('email_unverified');
    await configure({ trust_unverified_email: true });
    const flow = await ssoFlow();
    expect((await me(sessionOf(flow))).json().user.id).toBe(user.id);
  });

  test('no email claim at all', async () => {
    idp.user = { sub: newSub() };
    await refusedWith('email_missing');
  });

  test('another provider account with the email of a linked user cannot take it over', async () => {
    const user = await insertUser(t.db, { email: 'owned@example.test' });
    idp.user = { sub: newSub(), email: 'owned@example.test', email_verified: true };
    await ssoFlow();
    const first = (await userRow(user.id)).oidc_subject;
    idp.user = { sub: newSub(), email: 'owned@example.test', email_verified: true };
    await refusedWith('linked_elsewhere');
    expect((await userRow(user.id)).oidc_subject).toBe(first);
    expect((await auditOf('auth.sso_failed', user.id)).at(-1)?.details).toMatchObject({
      reason: 'linked_elsewhere',
    });
  });

  test('disabled users are refused, linked or not, and never provisioned again', async () => {
    await configure({ auto_provision: true, allowed_domains: ['example.test'] });
    const byEmail = await insertUser(t.db, {
      email: 'off@example.test',
      disabled_at: new Date('2026-01-01T00:00:00Z'),
    });
    idp.user = { sub: newSub(), email: 'off@example.test', email_verified: true };
    await refusedWith('disabled');
    expect((await userRow(byEmail.id)).oidc_subject).toBeNull();

    const linkedSub = newSub();
    const linked = await insertUser(t.db, {
      email: 'off.linked@example.test',
      oidc_issuer: idp.issuer,
      oidc_subject: linkedSub,
      disabled_at: new Date('2026-01-01T00:00:00Z'),
    });
    idp.user = { sub: linkedSub, email: 'off.linked@example.test', email_verified: true };
    await refusedWith('disabled');
    expect((await auditOf('auth.sso_failed', linked.id)).at(-1)?.details).toMatchObject({
      reason: 'disabled',
    });
  });

  test('an unknown email without auto-provisioning has no account', async () => {
    idp.user = { sub: newSub(), email: 'stranger@example.test', email_verified: true };
    await refusedWith('no_account');
    const user = await t.db
      .selectFrom('users')
      .select('id')
      .where('email', '=', 'stranger@example.test')
      .executeTakeFirst();
    expect(user).toBeUndefined();
  });

  test('auto-provisioning creates a bound user with the default role, no sites, no password', async () => {
    await configure({
      auto_provision: true,
      default_role: 'technician',
      allowed_domains: ['plant.example.test'],
    });
    await insertSite(t.db);
    const sub = newSub();
    idp.user = {
      sub,
      email: 'New.Person@Plant.Example.TEST',
      email_verified: true,
      name: 'New Person',
    };
    const flow = await ssoFlow({ next: '/' });
    const session = (await me(sessionOf(flow))).json().user;
    expect(session).toMatchObject({
      email: 'new.person@plant.example.test',
      name: 'New Person',
      role: 'technician',
      site_ids: [],
      is_password_temporary: false,
    });
    const row = await userRow(session.id);
    expect(row.password_hash).toBeNull();
    expect(row.oidc_subject).toBe(sub);
    const created = await auditOf('user.create', session.id);
    expect(created[0]?.details).toMatchObject({ via: 'sso', role: 'technician', site_ids: [] });
    expect(created[0]?.actor_type).toBe('system');

    // Without a password, a password sign-in fails like a wrong password.
    const pw = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: SAME_ORIGIN,
      remoteAddress: nextIp(),
      payload: { email: 'new.person@plant.example.test', password: 'anything-at-all' },
    });
    expect(pw.statusCode).toBe(401);

    // The next sign-in reuses the same user.
    await ssoFlow();
    expect(
      await t.db
        .selectFrom('users')
        .select('id')
        .where('email', '=', 'new.person@plant.example.test')
        .execute(),
    ).toHaveLength(1);
  });

  test('auto-provisioning refuses a domain that is not allowed', async () => {
    await configure({ auto_provision: true, allowed_domains: ['plant.example.test'] });
    idp.user = { sub: newSub(), email: 'eve@elsewhere.test', email_verified: true };
    await refusedWith('domain_not_allowed');
  });
});

describe('admin settings (settings.manage)', () => {
  const body = () => ({
    enabled: true,
    display_name: 'Keycloak',
    issuer: `${idp.issuer}/`,
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    trust_unverified_email: false,
    prompt_login: true,
    auto_provision: true,
    default_role: 'technician',
    allowed_domains: ['@Plant.Example.test', 'plant.example.test'],
  });

  async function put(payload: unknown, who: SignedIn = admin) {
    return t.app.inject({
      method: 'PUT',
      url: '/api/v1/sso/settings',
      headers: who.headers,
      payload: payload as Record<string, unknown>,
    });
  }

  test('save, read back without the secret, audit without the secret', async () => {
    // A first save: no setting yet.
    await t.db.deleteFrom('settings').where('setting_key', '=', 'oidc').execute();
    const before = (await auditOf('settings.update', 'oidc')).length;
    const res = await put(body());
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      settings: {
        enabled: true,
        display_name: 'Keycloak',
        issuer: idp.issuer,
        client_id: CLIENT_ID,
        trust_unverified_email: false,
        prompt_login: true,
        auto_provision: true,
        default_role: 'technician',
        allowed_domains: ['plant.example.test'],
      },
      has_client_secret: true,
      redirect_uri: REDIRECT_URI,
    });
    const get = await t.app.inject({
      method: 'GET',
      url: '/api/v1/sso/settings',
      headers: admin.headers,
    });
    expect(get.json()).toEqual(res.json());
    expect(get.body).not.toContain(CLIENT_SECRET);

    const events = await auditOf('settings.update', 'oidc');
    expect(events).toHaveLength(before + 1);
    expect(JSON.stringify(events.at(-1)?.details)).not.toContain(CLIENT_SECRET);
    expect(events.at(-1)?.details).toMatchObject({
      client_secret_changed: true,
      after: { issuer: idp.issuer, has_client_secret: true },
    });

    // Saving the same values again (secret omitted = kept) changes nothing (no op_id needed).
    const { client_secret: _omit, ...same } = body();
    expect((await put(same)).json().has_client_secret).toBe(true);
    expect(await auditOf('settings.update', 'oidc')).toHaveLength(before + 1);

    // null removes the secret (a public client).
    expect((await put({ ...same, client_secret: null })).json().has_client_secret).toBe(false);
    const removed = (await auditOf('settings.update', 'oidc')).at(-1);
    expect(removed?.details).toMatchObject({ client_secret_changed: true });
  });

  test('validation', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ ...body(), issuer: '' }, 'issuer'],
      [{ ...body(), issuer: 'http://idp.example.com' }, 'issuer'],
      [{ ...body(), issuer: 'not a url' }, 'issuer'],
      [{ ...body(), client_id: '' }, 'client_id'],
      [{ ...body(), display_name: '' }, 'display_name'],
      [{ ...body(), allowed_domains: [] }, 'allowed_domains'],
      [{ ...body(), allowed_domains: ['not a domain'] }, 'allowed_domains.0'],
      [{ ...body(), default_role: 'admin' }, 'default_role'],
      [{ ...body(), extra: 1 }, ''],
    ];
    for (const [payload, path] of cases) {
      const res = await put(payload);
      expect(res.statusCode, path).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_FAILED');
      if (path) {
        expect(res.json().error.details.issues.map((i: { path: string }) => i.path)).toContain(
          path,
        );
      }
    }
    // Disabled settings may be incomplete.
    expect((await put({ ...body(), enabled: false, issuer: '', client_id: '' })).statusCode).toBe(
      200,
    );
  });

  test('non-admins are refused; signed-out callers get 401', async () => {
    const site = await insertSite(t.db);
    for (const role of ['manager', 'technician', 'requester'] as const) {
      const who = await signedIn(t.db, role, [site.id]);
      expect((await put(body(), who)).statusCode).toBe(403);
      const get = await t.app.inject({
        method: 'GET',
        url: '/api/v1/sso/settings',
        headers: who.headers,
      });
      expect(get.statusCode).toBe(403);
      const test = await t.app.inject({
        method: 'POST',
        url: '/api/v1/sso/test',
        headers: who.headers,
        payload: { issuer: idp.issuer },
      });
      expect(test.statusCode).toBe(403);
    }
    const anon = await t.app.inject({ method: 'GET', url: '/api/v1/sso/settings' });
    expect(anon.statusCode).toBe(401);
  });

  test('test discovery: ok for a working provider, a message for one that is down', async () => {
    const ok = await t.app.inject({
      method: 'POST',
      url: '/api/v1/sso/test',
      headers: admin.headers,
      payload: { issuer: idp.issuer },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({
      ok: true,
      issuer: idp.issuer,
      authorization_endpoint: `${idp.issuer}/authorize`,
      token_endpoint: `${idp.issuer}/token`,
      pkce_s256: true,
    });
    const down = await startMockProvider();
    await down.close();
    const failed = await t.app.inject({
      method: 'POST',
      url: '/api/v1/sso/test',
      headers: admin.headers,
      payload: { issuer: down.issuer },
    });
    expect(failed.statusCode).toBe(200);
    expect(failed.json().ok).toBe(false);
    expect(typeof failed.json().message).toBe('string');
    const invalid = await t.app.inject({
      method: 'POST',
      url: '/api/v1/sso/test',
      headers: admin.headers,
      payload: { issuer: 'http://idp.example.com' },
    });
    expect(invalid.statusCode).toBe(400);
  });
});

describe('unlinking (users.manage, B-103 point 6)', () => {
  test('an admin unlinks; repeating changes nothing; the next sign-in matches by email again', async () => {
    const user = await insertUser(t.db, { email: 'unlink.me@example.test' });
    const sub = newSub();
    idp.user = { sub, email: 'unlink.me@example.test', email_verified: true };
    await ssoFlow();
    const list = await t.app.inject({
      method: 'GET',
      url: `/api/v1/users/${user.id}`,
      headers: admin.headers,
    });
    expect(list.json().sso_linked).toBe(true);

    const unlink = () =>
      t.app.inject({
        method: 'POST',
        url: `/api/v1/users/${user.id}/sso-unlink`,
        headers: admin.headers,
      });
    const res = await unlink();
    expect(res.statusCode).toBe(200);
    expect(res.json().sso_linked).toBe(false);
    expect((await userRow(user.id)).oidc_subject).toBeNull();
    const events = await auditOf('user.sso_unlink', user.id);
    expect(events).toHaveLength(1);
    expect(events[0]?.details).toEqual({ issuer: idp.issuer });
    expect((await unlink()).statusCode).toBe(200);
    expect(await auditOf('user.sso_unlink', user.id)).toHaveLength(1);

    // A new provider account with the same verified email can now link.
    const other = newSub();
    idp.user = { sub: other, email: 'unlink.me@example.test', email_verified: true };
    await ssoFlow();
    expect((await userRow(user.id)).oidc_subject).toBe(other);
  });

  test('non-admins are refused; unknown users are 404', async () => {
    const user = await insertUser(t.db);
    const site = await insertSite(t.db);
    const manager = await signedIn(t.db, 'manager', [site.id]);
    const denied = await t.app.inject({
      method: 'POST',
      url: `/api/v1/users/${user.id}/sso-unlink`,
      headers: manager.headers,
    });
    expect(denied.statusCode).toBe(403);
    const missing = await t.app.inject({
      method: 'POST',
      url: '/api/v1/users/0190f2a4-0000-7000-8000-000000000000/sso-unlink',
      headers: admin.headers,
    });
    expect(missing.statusCode).toBe(404);
  });
});
