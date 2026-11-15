import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  authenticateApiKey,
  LAST_USED_RESOLUTION_MS,
} from '../../src/server/modules/api-keys/service.ts';
import { newId } from '../../src/shared/ids.ts';
import { insertSite } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-15T09:00:00.000Z');
let clock = NOW;

let t: TestApp;
const logLines: string[] = [];
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;
let siteA: { id: string };
let siteB: { id: string };

beforeAll(async () => {
  t = await createTestApp({
    now: () => clock,
    logLevel: 'info',
    logStream: { write: (line: string) => logLines.push(line) },
  });
  siteA = await insertSite(t.db, { code: 'ALPHA' });
  siteB = await insertSite(t.db, { code: 'BRAVO' });
  admin = await signedIn(t.db, 'admin', [], { name: 'Ada Admin' });
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
});
afterAll(() => t.close());

function req(
  method: 'GET' | 'POST',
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

async function create(name: string, siteIds: string[], opId = newId()) {
  const res = await req('POST', '/api/v1/api-keys', admin, {
    op_id: opId,
    name,
    site_ids: siteIds,
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { api_key: { id: string; prefix: string }; secret: string | null };
}

describe('only admins manage API keys', () => {
  test('managers, technicians and requesters 403; signed out 401', async () => {
    const someId = newId();
    const routes: Array<['GET' | 'POST', string, Record<string, unknown> | undefined]> = [
      ['GET', '/api/v1/api-keys', undefined],
      ['POST', '/api/v1/api-keys', { op_id: newId(), name: 'X', site_ids: [siteA.id] }],
      ['POST', `/api/v1/api-keys/${someId}/revoke`, undefined],
    ];
    for (const [method, url, body] of routes) {
      for (const who of [manager, technician, requester]) {
        expect((await req(method, url, who, body)).statusCode, `${who.user.role} ${url}`).toBe(403);
      }
      expect((await req(method, url, null, body)).statusCode).toBe(401);
    }
    expect(await t.db.selectFrom('api_keys').select('id').execute()).toEqual([]);
  });
});

describe('POST /api/v1/api-keys', () => {
  test('returns the whole key once; only its SHA-256 is stored; audited without the secret', async () => {
    const res = await req('POST', '/api/v1/api-keys', admin, {
      op_id: newId(),
      name: '  Line 1 gateway ',
      site_ids: [siteB.id, siteA.id, siteA.id],
    });
    expect(res.statusCode).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const { api_key, secret } = res.json();
    expect(secret).toMatch(/^mq_[a-z0-9]{8}_[A-Za-z0-9_-]{43}$/);
    expect(secret.split('_')[1]).toBe(api_key.prefix);
    expect(api_key).toMatchObject({
      name: 'Line 1 gateway',
      created_by: admin.user.id,
      created_by_name: 'Ada Admin',
      created_at: NOW.toISOString(),
      last_used_at: null,
      revoked_at: null,
    });
    expect([...api_key.site_ids].sort()).toEqual([siteA.id, siteB.id].sort());

    const row = await t.db
      .selectFrom('api_keys')
      .selectAll()
      .where('id', '=', api_key.id)
      .executeTakeFirstOrThrow();
    expect(row.key_hash).toBe(createHash('sha256').update(secret).digest('hex'));
    expect(JSON.stringify(row)).not.toContain(secret.split('_').slice(2).join('_'));

    const events = await t.db
      .selectFrom('audit_events')
      .selectAll()
      .where('entity_id', '=', api_key.id)
      .execute();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'api_key.create',
      actor_id: admin.user.id,
      details: { name: 'Line 1 gateway', prefix: api_key.prefix },
    });
    expect(JSON.stringify(events)).not.toContain(secret);

    // The listing never contains the secret or the hash.
    const list = await req('GET', '/api/v1/api-keys', admin);
    expect(list.body).not.toContain(secret);
    expect(list.body).not.toContain(row.key_hash);
    expect(list.body).not.toContain('key_hash');
  });

  test('a retry with the same op_id returns the same key without its secret', async () => {
    const opId = newId();
    const first = await create('Retry gateway', [siteA.id], opId);
    expect(first.secret).not.toBeNull();
    const again = await create('Retry gateway', [siteA.id], opId);
    expect(again.api_key.id).toBe(first.api_key.id);
    expect(again.secret).toBeNull();
    const rows = await t.db
      .selectFrom('api_keys')
      .select('id')
      .where('name', '=', 'Retry gateway')
      .execute();
    expect(rows).toHaveLength(1);
  });

  test('needs a name and at least one existing, active site (A-23)', async () => {
    const archived = await insertSite(t.db, { archived_at: NOW });
    for (const [body, path] of [
      [{ name: 'X', site_ids: [] }, 'site_ids'],
      [{ name: ' ', site_ids: [siteA.id] }, 'name'],
      [{ name: 'X', site_ids: [newId()] }, 'site_ids'],
      [{ name: 'X', site_ids: [archived.id] }, 'site_ids'],
    ] as const) {
      const res = await req('POST', '/api/v1/api-keys', admin, { op_id: newId(), ...body });
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(res.json().error.details.issues[0].path).toBe(path);
    }
  });

  test('the secret never reaches the server log', async () => {
    const { secret } = await create('Log check', [siteA.id]);
    expect(logLines.join('\n')).not.toContain(secret);
  });
});

describe('GET and revoke', () => {
  test('listed by name; revoked keys only on request; revoke is final and idempotent', async () => {
    const { api_key } = await create('Zulu revoke me', [siteA.id]);
    const res = await req('POST', `/api/v1/api-keys/${api_key.id}/revoke`, admin);
    expect(res.json().revoked_at).toBe(NOW.toISOString());
    expect(
      (await req('POST', `/api/v1/api-keys/${api_key.id}/revoke`, admin)).json().revoked_at,
    ).toBe(NOW.toISOString());
    const events = await t.db
      .selectFrom('audit_events')
      .select('action')
      .where('entity_id', '=', api_key.id)
      .execute();
    expect(events.map((e) => e.action).sort()).toEqual(['api_key.create', 'api_key.revoke']);

    const active = (await req('GET', '/api/v1/api-keys', admin)).json();
    expect(active.items.some((k: { id: string }) => k.id === api_key.id)).toBe(false);
    const names = active.items.map((k: { name: string }) => k.name);
    expect(names).toEqual([...names].sort());
    const all = (await req('GET', '/api/v1/api-keys?include_revoked=true', admin)).json();
    expect(all.items.find((k: { id: string }) => k.id === api_key.id).revoked_at).toBe(
      NOW.toISOString(),
    );

    // There is no restore.
    expect((await req('POST', `/api/v1/api-keys/${api_key.id}/restore`, admin)).statusCode).toBe(
      404,
    );
    expect((await req('POST', `/api/v1/api-keys/${newId()}/revoke`, admin)).statusCode).toBe(404);
  });
});

describe('authenticateApiKey (used by ingest and MQTT later)', () => {
  test('accepts the right key with its sites; refuses wrong, unknown, malformed and revoked keys', async () => {
    const { api_key, secret } = await create('Auth gateway', [siteA.id, siteB.id]);
    const key = secret as string;
    const ctx = { db: t.db, now: NOW };
    const ok = await authenticateApiKey(ctx, key);
    expect(ok).toMatchObject({ id: api_key.id, name: 'Auth gateway', prefix: api_key.prefix });
    expect(ok?.site_ids.sort()).toEqual([siteA.id, siteB.id].sort());

    const wrongSecret = `${key.slice(0, -1)}${key.endsWith('A') ? 'B' : 'A'}`;
    expect(await authenticateApiKey(ctx, wrongSecret)).toBeNull();
    expect(
      await authenticateApiKey(ctx, `mq_zzzzzzzz_${key.split('_').slice(2).join('_')}`),
    ).toBeNull();
    for (const bad of [
      '',
      'mq_',
      key.slice(0, -1),
      `${key}x`,
      key.toUpperCase(),
      `Bearer ${key}`,
    ]) {
      expect(await authenticateApiKey(ctx, bad), bad).toBeNull();
    }

    await req('POST', `/api/v1/api-keys/${api_key.id}/revoke`, admin);
    expect(await authenticateApiKey(ctx, key)).toBeNull();
  });

  test('a key whose sites are all archived acts on nothing', async () => {
    const site = await insertSite(t.db);
    const { secret } = await create('Archived-site gateway', [site.id]);
    await t.db.updateTable('sites').set({ archived_at: NOW }).where('id', '=', site.id).execute();
    expect(await authenticateApiKey({ db: t.db, now: NOW }, secret as string)).toBeNull();
  });

  test('last_used_at is recorded at most once a minute', async () => {
    const { api_key, secret } = await create('Busy gateway', [siteA.id]);
    const lastUsed = async () =>
      (
        await t.db
          .selectFrom('api_keys')
          .select('last_used_at')
          .where('id', '=', api_key.id)
          .executeTakeFirstOrThrow()
      ).last_used_at;
    const use = (ms: number) =>
      authenticateApiKey({ db: t.db, now: new Date(NOW.getTime() + ms) }, secret as string);

    await use(0);
    expect(await lastUsed()).toEqual(NOW);
    await use(LAST_USED_RESOLUTION_MS - 1);
    expect(await lastUsed()).toEqual(NOW);
    await use(LAST_USED_RESOLUTION_MS);
    expect(await lastUsed()).toEqual(new Date(NOW.getTime() + LAST_USED_RESOLUTION_MS));

    clock = NOW;
    const listed = (await req('GET', '/api/v1/api-keys', admin)).json();
    expect(listed.items.find((k: { id: string }) => k.id === api_key.id).last_used_at).toBe(
      new Date(NOW.getTime() + LAST_USED_RESOLUTION_MS).toISOString(),
    );
  });
});
