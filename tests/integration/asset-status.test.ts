// Asset status command and criticality (PRD AST-03, AST-06, DECISIONS B-34).

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import { insertAsset, insertLookup, insertSite } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-15T09:00:00.000Z');

let t: TestApp;
let siteA: { id: string };
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;
let managerB: SignedIn;
let high: { id: string };
let medium: { id: string };
let low: { id: string };

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db);
  const siteB = await insertSite(t.db);
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
  // Sort order, not code, decides the criticality order.
  high = await insertLookup(t.db, { category: 'criticality', code: 'A-HIGH', sort_order: 1 });
  medium = await insertLookup(t.db, { category: 'criticality', code: 'B-MED', sort_order: 2 });
  low = await insertLookup(t.db, { category: 'criticality', code: 'C-LOW', sort_order: 3 });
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

function issuePaths(body: { error: { details: { issues: { path: string }[] } } }): string[] {
  return body.error.details.issues.map((i) => i.path).sort();
}

describe('POST /api/v1/assets/:id/status', () => {
  test('managers change the status with a note; audited with from, to and note', async () => {
    const pump = await insertAsset(t.db, { site_id: siteA.id });
    const res = await req('POST', `/api/v1/assets/${pump.id}/status`, manager, {
      version: 1,
      status: 'down',
      note: ' Seal leaking ',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'down', version: 2, updated_at: NOW.toISOString() });
    expect(await auditFor(pump.id)).toEqual([
      expect.objectContaining({
        action: 'asset.status',
        entity_type: 'asset',
        actor_id: manager.user.id,
        site_id: siteA.id,
        details: { code: pump.code, from: 'operational', to: 'down', note: 'Seal leaking' },
      }),
    ]);
    for (const [status, version] of [
      ['degraded', 2],
      ['decommissioned', 3],
      ['operational', 4],
    ] as const) {
      const next = await req('POST', `/api/v1/assets/${pump.id}/status`, admin, {
        version,
        status,
      });
      expect(next.json()).toMatchObject({ status, version: version + 1 });
    }
    const [, , , last] = await auditFor(pump.id);
    expect(last?.details).toEqual({
      code: pump.code,
      from: 'decommissioned',
      to: 'operational',
      note: null,
    });
  });

  test('a retry of the same status changes nothing, even with the old version', async () => {
    const pump = await insertAsset(t.db, { site_id: siteA.id });
    const body = { version: 1, status: 'down', note: 'Tripped' };
    expect(
      (await req('POST', `/api/v1/assets/${pump.id}/status`, manager, body)).json().version,
    ).toBe(2);
    const retry = await req('POST', `/api/v1/assets/${pump.id}/status`, manager, body);
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toMatchObject({ status: 'down', version: 2 });
    expect(await auditFor(pump.id)).toHaveLength(1);
  });

  test('a different status with an old version is 409 VERSION_CONFLICT', async () => {
    const pump = await insertAsset(t.db, { site_id: siteA.id });
    await req('POST', `/api/v1/assets/${pump.id}/status`, manager, { version: 1, status: 'down' });
    const stale = await req('POST', `/api/v1/assets/${pump.id}/status`, admin, {
      version: 1,
      status: 'degraded',
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { status: 'down', version: 2 } },
    });
  });

  test('validates the body', async () => {
    const pump = await insertAsset(t.db, { site_id: siteA.id });
    const res = await req('POST', `/api/v1/assets/${pump.id}/status`, manager, {
      status: 'broken',
      note: 'x'.repeat(501),
    });
    expect(res.statusCode).toBe(400);
    expect(issuePaths(res.json())).toEqual(['note', 'status', 'version']);
  });

  test('technicians and requesters 403; another site and unknown 404; signed out 401', async () => {
    const pump = await insertAsset(t.db, { site_id: siteA.id });
    const body = { version: 1, status: 'down' };
    for (const who of [technician, requester]) {
      expect((await req('POST', `/api/v1/assets/${pump.id}/status`, who, body)).statusCode).toBe(
        403,
      );
    }
    expect((await req('POST', `/api/v1/assets/${pump.id}/status`, managerB, body)).statusCode).toBe(
      404,
    );
    expect((await req('POST', `/api/v1/assets/${newId()}/status`, admin, body)).statusCode).toBe(
      404,
    );
    expect((await req('POST', `/api/v1/assets/${pump.id}/status`, null, body)).statusCode).toBe(
      401,
    );
    expect(await auditFor(pump.id)).toHaveLength(0);
  });
});

describe('criticality (AST-06)', () => {
  test('set on create and changed on edit; audited as part of the update', async () => {
    const created = await req('POST', '/api/v1/assets', manager, {
      op_id: newId(),
      site_id: siteA.id,
      kind: 'equipment',
      code: 'CRIT-1',
      name: 'Critical pump',
      criticality_id: high.id,
    });
    expect(created.statusCode).toBe(201);
    const asset = created.json();
    expect(asset.criticality_id).toBe(high.id);
    expect((await auditFor(asset.id))[0]?.details).toMatchObject({ criticality_id: high.id });

    const edited = await req('PATCH', `/api/v1/assets/${asset.id}`, manager, {
      version: 1,
      criticality_id: null,
    });
    expect(edited.json()).toMatchObject({ criticality_id: null, version: 2 });
    expect((await auditFor(asset.id))[1]?.details).toEqual({
      changes: { criticality_id: { from: high.id, to: null } },
    });
  });

  test('must be an active criticality lookup; an archived one may stay', async () => {
    const unit = await insertLookup(t.db, { category: 'unit' });
    const retired = await insertLookup(t.db, { category: 'criticality', archived_at: NOW });
    for (const id of [unit.id, retired.id, newId()]) {
      const res = await req('POST', '/api/v1/assets', admin, {
        op_id: newId(),
        site_id: siteA.id,
        kind: 'equipment',
        code: `CRIT-${id.slice(-6)}`,
        name: 'X',
        criticality_id: id,
      });
      expect(res.statusCode).toBe(400);
      expect(issuePaths(res.json())).toEqual(['criticality_id']);
    }

    const pump = await insertAsset(t.db, { site_id: siteA.id, criticality_id: low.id });
    await t.db.updateTable('lookups').set({ archived_at: NOW }).where('id', '=', low.id).execute();
    const rename = await req('PATCH', `/api/v1/assets/${pump.id}`, admin, {
      version: 1,
      name: 'Renamed',
      criticality_id: low.id,
    });
    expect(rename.statusCode).toBe(200);
    const other = await insertAsset(t.db, { site_id: siteA.id });
    const res = await req('PATCH', `/api/v1/assets/${other.id}`, admin, {
      version: 1,
      criticality_id: low.id,
    });
    expect(issuePaths(res.json())).toEqual(['criticality_id']);
    await t.db.updateTable('lookups').set({ archived_at: null }).where('id', '=', low.id).execute();
  });
});

describe('asset list: status and criticality', () => {
  beforeAll(async () => {
    const at = (code: string, values: Record<string, unknown>) =>
      insertAsset(t.db, {
        site_id: siteA.id,
        code,
        name: code,
        search_text: code.toLowerCase(),
        ...values,
      });
    await at('S-PUMP', { criticality_id: low.id, status: 'down' });
    await at('S-FAN', { criticality_id: high.id });
    await at('S-BELT', {});
    await at('S-MOTOR', { criticality_id: medium.id, status: 'down' });
  });

  function codes(res: { json: () => { items: { code: string }[] } }) {
    return res.json().items.map((a) => a.code);
  }

  test('sort by criticality order, assets without one last; reversed with -', async () => {
    expect(codes(await req('GET', '/api/v1/assets?q=s-&sort=criticality', technician))).toEqual([
      'S-FAN',
      'S-MOTOR',
      'S-PUMP',
      'S-BELT',
    ]);
    expect(codes(await req('GET', '/api/v1/assets?q=s-&sort=-criticality', technician))).toEqual([
      'S-PUMP',
      'S-MOTOR',
      'S-FAN',
      'S-BELT',
    ]);
    expect(codes(await req('GET', '/api/v1/assets?q=s-&sort=-code', manager))).toEqual([
      'S-PUMP',
      'S-MOTOR',
      'S-FAN',
      'S-BELT',
    ]);
    expect(codes(await req('GET', '/api/v1/assets?q=s-&sort=name', manager))).toEqual([
      'S-BELT',
      'S-FAN',
      'S-MOTOR',
      'S-PUMP',
    ]);
  });

  test('filter by status and by criticality', async () => {
    expect(codes(await req('GET', '/api/v1/assets?q=s-&status=down', manager))).toEqual([
      'S-MOTOR',
      'S-PUMP',
    ]);
    expect(
      codes(await req('GET', `/api/v1/assets?q=s-&criticality_id=${high.id}`, manager)),
    ).toEqual(['S-FAN']);
  });
});
