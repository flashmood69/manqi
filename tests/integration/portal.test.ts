import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { hashPassword } from '../../src/server/modules/auth/service.ts';
import { qrSecret } from '../../src/server/qr/secret.ts';
import { labelToken } from '../../src/server/qr/token.ts';
import { newId } from '../../src/shared/ids.ts';
import {
  insertAsset,
  insertLookup,
  insertSite,
  insertWorkOrder,
  insertWorkRequest,
} from '../factories.ts';
import { type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-15T09:00:00.000Z');
const PUBLIC_URL = 'https://manqi.intranet.test';
const PORTAL_URL = 'https://report.example.test';

let t: TestApp;
let secret: Buffer;
let labelSite: { id: string };
let openSite: { id: string };
let pinSite: { id: string };
let closedSite: { id: string };
let pump: { id: string; code: string };
let closedPump: { id: string; code: string };
let plumbing: { id: string };
let manager: SignedIn;
let lastAddress = 0;

/** A fresh client address per call, so the per-address limits do not mix tests. */
function nextAddress(): string {
  lastAddress += 1;
  return `10.1.${Math.floor(lastAddress / 250)}.${(lastAddress % 250) + 1}`;
}

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW, publicUrl: PUBLIC_URL, portalUrl: PORTAL_URL });
  secret = await qrSecret(t.db, NOW);
  labelSite = await insertSite(t.db, { name: 'Label plant', is_portal_enabled: true });
  openSite = await insertSite(t.db, {
    name: 'Open plant',
    is_portal_enabled: true,
    is_portal_without_qr: true,
  });
  pinSite = await insertSite(t.db, {
    name: 'PIN plant',
    is_portal_enabled: true,
    is_portal_without_qr: true,
    portal_pin_hash: await hashPassword('4711'),
  });
  closedSite = await insertSite(t.db, { name: 'Closed plant' });
  pump = await insertAsset(t.db, { site_id: labelSite.id, code: 'P-101', name: 'Feed pump' });
  closedPump = await insertAsset(t.db, { site_id: closedSite.id, code: 'P-900' });
  await insertAsset(t.db, { site_id: openSite.id, code: 'HALL-1', name: 'Hall one' });
  await insertAsset(t.db, { site_id: pinSite.id, code: 'BOILER', name: 'Boiler house' });
  plumbing = await insertLookup(t.db, { category: 'work_category', label: 'Plumbing' });
  manager = await signedIn(t.db, 'manager', [labelSite.id, openSite.id]);
});
afterAll(() => t.close());

function anon(
  method: 'GET' | 'POST',
  url: string,
  payload?: Record<string, unknown>,
  headers: Record<string, string> = {},
  remoteAddress = nextAddress(),
) {
  return t.app.inject({
    method,
    url,
    remoteAddress,
    headers: { host: 'manqi.intranet.test', ...headers },
    ...(payload ? { payload } : {}),
  });
}

function report(body: Record<string, unknown>, remoteAddress?: string) {
  return anon(
    'POST',
    '/api/v1/public/requests',
    {
      op_id: newId(),
      category_id: plumbing.id,
      reporter_name: 'Pat Visitor',
      description: 'Water on the floor',
      ...body,
    },
    {},
    remoteAddress,
  );
}

function label(asset: { id: string }) {
  return { asset_id: asset.id, k: labelToken(secret, asset.id) };
}

describe('scanned labels', () => {
  test('a valid label of an open site opens the form with the asset', async () => {
    const res = await anon('GET', `/api/v1/public/labels/p-101?k=${labelToken(secret, pump.id)}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      result: 'form',
      site: { id: labelSite.id, name: 'Label plant' },
      asset: { id: pump.id, code: 'P-101', name: 'Feed pump' },
      categories: expect.arrayContaining([{ id: plumbing.id, label: 'Plumbing' }]),
      staff_url: `${PUBLIC_URL}/login?next=%2Fa%2FP-101`,
    });
  });

  test('no, wrong or unknown label: the form without a label; closed site: closed', async () => {
    for (const url of [
      '/api/v1/public/labels/P-101',
      '/api/v1/public/labels/P-101?k=AAAAAAAAAAAAAAAA',
      `/api/v1/public/labels/NOPE?k=${labelToken(secret, pump.id)}`,
    ]) {
      expect((await anon('GET', url)).json().result, url).toBe('unsigned');
    }
    const closed = await anon(
      'GET',
      `/api/v1/public/labels/P-900?k=${labelToken(secret, closedPump.id)}`,
    );
    expect(closed.json()).toEqual({
      result: 'closed',
      staff_url: `${PUBLIC_URL}/login?next=%2Fa%2FP-900`,
    });
  });

  test('a report with a valid label: no PIN, asset and site from the label', async () => {
    const res = await report({ label: label(pump) });
    expect(res.statusCode).toBe(201);
    const { number, status_url } = res.json();
    expect(status_url).toMatch(new RegExp(`^${PORTAL_URL}/r/[A-Za-z0-9_-]{22}$`));
    const row = await t.db
      .selectFrom('work_requests')
      .selectAll()
      .where('number', '=', number)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({
      site_id: labelSite.id,
      asset_id: pump.id,
      source: 'portal',
      requested_by: null,
      reporter_name: 'Pat Visitor',
      status: 'new',
    });
    // Only the hash of the status token is stored.
    expect(row.status_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(status_url).not.toContain(row.status_token_hash);
    const audit = await t.db
      .selectFrom('audit_events')
      .selectAll()
      .where('entity_id', '=', row.id)
      .executeTakeFirstOrThrow();
    expect(audit).toMatchObject({ actor_type: 'system', action: 'work_request.create' });
    expect(audit.details).toMatchObject({ source: 'portal', via: 'label' });
  });

  test('a forged label, or one of a closed site, is refused', async () => {
    const forged = await report({ label: { asset_id: pump.id, k: 'AAAAAAAAAAAAAAAA' } });
    expect(forged.statusCode).toBe(404);
    const closed = await report({ label: label(closedPump) });
    expect(closed.statusCode).toBe(404);
    // A label site that does not take reports without a label refuses those.
    const unsigned = await report({ site_id: labelSite.id });
    expect(unsigned.statusCode).toBe(404);
  });
});

describe('reports without a label', () => {
  test('the form lists only sites that take them, with their PIN need, and the categories', async () => {
    const form = (await anon('GET', '/api/v1/public/form')).json();
    expect(form.sites).toEqual([
      { id: openSite.id, name: 'Open plant', needs_pin: false },
      { id: pinSite.id, name: 'PIN plant', needs_pin: true },
    ]);
    expect(form.categories).toContainEqual({ id: plumbing.id, label: 'Plumbing' });
  });

  test('accepted for an open site; refused for sites that do not take them', async () => {
    expect((await report({ site_id: openSite.id })).statusCode).toBe(201);
    expect((await report({ site_id: closedSite.id })).statusCode).toBe(404);
    expect((await report({ site_id: newId() })).statusCode).toBe(404);
  });

  test('the site PIN is required and checked', async () => {
    for (const pin of [undefined, '', '1234']) {
      const res = await report({ site_id: pinSite.id, ...(pin === undefined ? {} : { pin }) });
      expect(res.statusCode, String(pin)).toBe(403);
      expect(res.json().error.code).toBe('PORTAL_PIN_WRONG');
    }
    expect((await report({ site_id: pinSite.id, pin: ' 4711 ' })).statusCode).toBe(201);
  });

  test('asset search: code and name only, after the site and its PIN', async () => {
    const found = await anon('POST', '/api/v1/public/assets/search', {
      site_id: openSite.id,
      q: 'hall',
    });
    expect(found.json()).toEqual([{ id: expect.any(String), code: 'HALL-1', name: 'Hall one' }]);
    const noPin = await anon('POST', '/api/v1/public/assets/search', {
      site_id: pinSite.id,
      q: 'boil',
    });
    expect(noPin.statusCode).toBe(403);
    const withPin = await anon('POST', '/api/v1/public/assets/search', {
      site_id: pinSite.id,
      pin: '4711',
      q: 'boil',
    });
    expect(withPin.json().map((a: { code: string }) => a.code)).toEqual(['BOILER']);
    const labelOnly = await anon('POST', '/api/v1/public/assets/search', {
      site_id: labelSite.id,
      q: 'pump',
    });
    expect(labelOnly.statusCode).toBe(404);
  });

  test('an asset from the search must belong to the site', async () => {
    const res = await report({ site_id: openSite.id, asset_id: pump.id });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.details.issues[0].path).toBe('asset_id');
  });
});

describe('validation and abuse controls', () => {
  test('name, description and category are required; a label or a site, not both', async () => {
    for (const body of [
      { label: label(pump), reporter_name: ' ' },
      { label: label(pump), description: '' },
      { label: label(pump), description: 'x'.repeat(2001) },
      { label: label(pump), category_id: null },
      { label: label(pump), site_id: openSite.id },
      {},
    ]) {
      expect((await report(body)).statusCode, JSON.stringify(body)).toBe(400);
    }
  });

  test('a filled honeypot gets a believable answer and stores nothing', async () => {
    const before = await t.db.selectFrom('work_requests').select('id').execute();
    const res = await report({ label: label(pump), website: 'https://spam.example' });
    expect(res.statusCode).toBe(201);
    expect(res.json().status_url).toMatch(new RegExp(`^${PORTAL_URL}/r/`));
    const after = await t.db.selectFrom('work_requests').select('id').execute();
    expect(after).toHaveLength(before.length);
  });

  test('an op_id retry returns the same reference and link, and stores one request', async () => {
    const opId = newId();
    const first = await report({ op_id: opId, label: label(pump) });
    const retry = await report({ op_id: opId, label: label(pump) });
    expect(retry.statusCode).toBe(201);
    expect(retry.json()).toEqual(first.json());
    const rows = await t.db
      .selectFrom('work_requests')
      .select('id')
      .where('op_id', '=', opId)
      .execute();
    expect(rows).toHaveLength(1);
  });

  test('five reports per hour per address; the sixth is refused', async () => {
    const address = nextAddress();
    for (let i = 0; i < 5; i += 1) {
      expect((await report({ label: label(pump) }, address)).statusCode).toBe(201);
    }
    const sixth = await report({ label: label(pump) }, address);
    expect(sixth.statusCode).toBe(429);
    expect(sixth.json().error.code).toBe('RATE_LIMITED');
    expect((await report({ label: label(pump) }, nextAddress())).statusCode).toBe(201);
  });

  test('the portal origin is accepted for the portal API only', async () => {
    const origin = { origin: PORTAL_URL };
    expect(
      (
        await anon(
          'POST',
          '/api/v1/public/assets/search',
          { site_id: openSite.id, q: 'hall' },
          origin,
        )
      ).statusCode,
    ).toBe(200);
    const login = await anon(
      'POST',
      '/api/v1/auth/login',
      { email: 'a@b.test', password: 'x' },
      origin,
    );
    expect(login.statusCode).toBe(403);
    const evil = await anon(
      'POST',
      '/api/v1/public/assets/search',
      { site_id: openSite.id, q: 'hall' },
      { origin: 'https://evil.example' },
    );
    expect(evil.statusCode).toBe(403);
  });
});

describe('behind a trusted proxy (MANQI_TRUST_PROXY)', () => {
  test('the limit counts the reporter, not the proxy; untrusted forwarders are ignored', async () => {
    const proxied = await createTestApp({
      now: () => NOW,
      portalUrl: PORTAL_URL,
      trustProxy: ['10.9.9.9'],
    });
    try {
      const site = await insertSite(proxied.db, {
        is_portal_enabled: true,
        is_portal_without_qr: true,
      });
      const send = (forwardedFor: string, remoteAddress = '10.9.9.9') =>
        proxied.app.inject({
          method: 'POST',
          url: '/api/v1/public/requests',
          remoteAddress,
          headers: { 'x-forwarded-for': forwardedFor },
          payload: {
            op_id: newId(),
            site_id: site.id,
            reporter_name: 'Pat',
            description: 'Leak',
          },
        });
      for (let i = 0; i < 5; i += 1) expect((await send('203.0.113.7')).statusCode).toBe(201);
      expect((await send('203.0.113.7')).statusCode).toBe(429);
      // Another reporter behind the same proxy is not blocked.
      expect((await send('203.0.113.8')).statusCode).toBe(201);
      // A client that is not the proxy cannot pick its address with the header.
      for (let i = 0; i < 5; i += 1) {
        expect((await send(`198.51.100.${i}`, '192.0.2.50')).statusCode).toBe(201);
      }
      expect((await send('198.51.100.99', '192.0.2.50')).statusCode).toBe(429);
    } finally {
      await proxied.close();
    }
  }, 30_000);
});

describe('the status page', () => {
  async function statusOf(url: string) {
    const token = url.split('/r/')[1];
    return anon('GET', `/api/v1/public/requests/${token}`);
  }

  test('new, accepted, done and rejected; never internal detail', async () => {
    const created = (await report({ label: label(pump), description: 'Secret detail' })).json();
    const res = await statusOf(created.status_url);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      number: created.number,
      status: 'new',
      site_name: 'Label plant',
      time_zone: 'Europe/Rome',
      created_at: NOW.toISOString(),
    });
    expect(res.body).not.toContain('Secret detail');

    const request = await t.db
      .selectFrom('work_requests')
      .select('id')
      .where('number', '=', created.number)
      .executeTakeFirstOrThrow();
    await t.db
      .updateTable('work_requests')
      .set({ status: 'converted', decided_by: manager.user.id, decided_at: NOW })
      .where('id', '=', request.id)
      .execute();
    const wo = await insertWorkOrder(t.db, { site_id: labelSite.id, request_id: request.id });
    expect((await statusOf(created.status_url)).json().status).toBe('accepted');
    for (const status of ['completed', 'cancelled'] as const) {
      await t.db.updateTable('work_orders').set({ status }).where('id', '=', wo.id).execute();
      expect((await statusOf(created.status_url)).json().status, status).toBe('done');
    }

    const rejected = await insertWorkRequest(t.db, {
      site_id: labelSite.id,
      status: 'rejected',
      reject_reason: 'Internal reason',
      decided_by: manager.user.id,
      decided_at: NOW,
      status_token_hash: createHash('sha256').update('R'.repeat(22)).digest('hex'),
    });
    const res2 = await anon('GET', `/api/v1/public/requests/${'R'.repeat(22)}`);
    expect(res2.json()).toMatchObject({ number: rejected.number, status: 'rejected' });
    expect(res2.body).not.toContain('Internal reason');
  });

  test('an unknown or malformed link is not found or invalid', async () => {
    expect((await anon('GET', `/api/v1/public/requests/${'A'.repeat(22)}`)).statusCode).toBe(404);
    expect((await anon('GET', '/api/v1/public/requests/short')).statusCode).toBe(400);
  });

  test('staff see portal reports in the review queue with the reporter', async () => {
    await report({ label: label(pump), reporter_contact: 'ext. 42' });
    const list = await t.app.inject({
      method: 'GET',
      url: `/api/v1/work-requests?site_id=${labelSite.id}&limit=500`,
      headers: manager.headers,
    });
    expect(list.json().items).toContainEqual(
      expect.objectContaining({
        source: 'portal',
        requester_name: 'Pat Visitor',
        reporter_contact: 'ext. 42',
        requested_by: null,
      }),
    );
  });
});
