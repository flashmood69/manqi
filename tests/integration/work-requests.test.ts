import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import {
  insertAsset,
  insertAssetType,
  insertLookup,
  insertSite,
  insertWorkRequest,
} from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-15T09:00:00.000Z');

let t: TestApp;
let siteA: { id: string };
let siteB: { id: string };
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;
let otherRequester: SignedIn;
let managerB: SignedIn;
let requesterB: SignedIn;
let plumbing: { id: string };
let electrical: { id: string };
let pump: { id: string };

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db);
  siteB = await insertSite(t.db);
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id], { name: 'Rita Requester' });
  otherRequester = await signedIn(t.db, 'requester', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
  requesterB = await signedIn(t.db, 'requester', [siteB.id]);
  plumbing = await insertLookup(t.db, { category: 'work_category', label: 'Plumbing' });
  electrical = await insertLookup(t.db, { category: 'work_category', label: 'Electrical' });
  const pumpType = await insertAssetType(t.db, { default_work_category_id: plumbing.id });
  pump = await insertAsset(t.db, { site_id: siteA.id, type_id: pumpType.id, name: 'Feed pump' });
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

/** Submits a request in-app as `who` (default: the site A requester). */
function submit(body: Record<string, unknown> = {}, who: SignedIn = requester) {
  return req('POST', '/api/v1/work-requests', who, {
    op_id: newId(),
    site_id: siteA.id,
    category_id: plumbing.id,
    description: 'Water on the floor',
    ...body,
  });
}

async function auditActions(entityId: string): Promise<string[]> {
  const rows = await t.db
    .selectFrom('audit_events')
    .select('action')
    .where('entity_id', '=', entityId)
    .orderBy('occurred_at')
    .orderBy('id')
    .execute();
  return rows.map((r) => r.action);
}

function issuePaths(body: { error: { details: { issues: { path: string }[] } } }): string[] {
  return body.error.details.issues.map((i) => i.path).sort();
}

describe('POST /api/v1/work-requests', () => {
  test('a requester submits a request for an asset; numbered; audited; op_id retry', async () => {
    const opId = newId();
    const body = {
      op_id: opId,
      site_id: siteA.id,
      asset_id: pump.id,
      category_id: plumbing.id,
      description: '  Pump leaking at the shaft  ',
    };
    const res = await req('POST', '/api/v1/work-requests', requester, body);
    expect(res.statusCode).toBe(201);
    const request = res.json();
    expect(request).toEqual({
      id: expect.any(String),
      number: expect.any(Number),
      site_id: siteA.id,
      asset_id: pump.id,
      asset_code: expect.any(String),
      asset_name: 'Feed pump',
      category_id: plumbing.id,
      description: 'Pump leaking at the shaft',
      source: 'app',
      requested_by: requester.user.id,
      requester_name: 'Rita Requester',
      reporter_contact: null,
      status: 'new',
      decided_by: null,
      decided_at: null,
      reject_reason: null,
      work_order_id: null,
      work_order_number: null,
      version: 1,
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    });
    expect(await auditActions(request.id)).toEqual(['work_request.create']);

    const retry = await req('POST', '/api/v1/work-requests', requester, body);
    expect(retry.statusCode).toBe(201);
    expect(retry.json()).toEqual(request);
    expect(await auditActions(request.id)).toEqual(['work_request.create']);
  });

  test('every role of the site may submit; other sites may not', async () => {
    for (const who of [admin, manager, technician, requester]) {
      expect((await submit({}, who)).statusCode).toBe(201);
    }
    const foreign = await submit({}, requesterB);
    expect(foreign.statusCode).toBe(403);
    expect(foreign.json().error.details).toEqual({ action: 'requests.submit' });
    expect((await req('POST', '/api/v1/work-requests', null, {})).statusCode).toBe(401);
  });

  test('a category is required while active categories exist; it must be one', async () => {
    const missing = await submit({ category_id: null });
    expect(missing.statusCode).toBe(400);
    expect(issuePaths(missing.json())).toEqual(['category_id']);
    const criticality = await insertLookup(t.db, { category: 'criticality' });
    const archived = await insertLookup(t.db, { category: 'work_category', archived_at: NOW });
    for (const category_id of [criticality.id, archived.id, newId()]) {
      const res = await submit({ category_id });
      expect(res.statusCode).toBe(400);
      expect(issuePaths(res.json())).toEqual(['category_id']);
    }
  });

  test('the asset must be an active asset of the site; text limits', async () => {
    const assetB = await insertAsset(t.db, { site_id: siteB.id });
    const archived = await insertAsset(t.db, { site_id: siteA.id, archived_at: NOW });
    for (const asset_id of [assetB.id, archived.id, newId()]) {
      const res = await submit({ asset_id });
      expect(res.statusCode).toBe(400);
      expect(issuePaths(res.json())).toEqual(['asset_id']);
    }
    expect((await submit({ description: ' ' })).statusCode).toBe(400);
    expect((await submit({ description: 'x'.repeat(2001) })).statusCode).toBe(400);
    expect((await submit({ site_id: siteB.id }, admin)).statusCode).toBe(201);
  });
});

describe('GET /api/v1/work-requests/defaults', () => {
  test('the category of the asset type is preselected', async () => {
    const res = await req('GET', `/api/v1/work-requests/defaults?asset_id=${pump.id}`, requester);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ category_id: plumbing.id });

    const plain = await insertAsset(t.db, { site_id: siteA.id });
    const none = await req('GET', `/api/v1/work-requests/defaults?asset_id=${plain.id}`, requester);
    expect(none.json()).toEqual({ category_id: null });
  });

  test('an archived default category is not preselected; other sites are not found', async () => {
    const old = await insertLookup(t.db, { category: 'work_category', archived_at: NOW });
    const type = await insertAssetType(t.db, { default_work_category_id: old.id });
    const asset = await insertAsset(t.db, { site_id: siteA.id, type_id: type.id });
    const res = await req('GET', `/api/v1/work-requests/defaults?asset_id=${asset.id}`, manager);
    expect(res.json()).toEqual({ category_id: null });
    const foreign = await req(
      'GET',
      `/api/v1/work-requests/defaults?asset_id=${pump.id}`,
      managerB,
    );
    expect(foreign.statusCode).toBe(404);
  });
});

describe('GET /api/v1/work-requests', () => {
  test('requesters see their own; staff see their sites; filters and paging', async () => {
    const own = (await submit({ description: 'Mine' }, otherRequester)).json();
    const ofB = (await submit({ site_id: siteB.id, description: 'Of site B' }, requesterB)).json();

    const mine = (await req('GET', '/api/v1/work-requests?limit=500', otherRequester)).json();
    expect(mine.items.map((r: { id: string }) => r.id)).toEqual([own.id]);
    expect(mine.total).toBe(1);

    for (const who of [manager, technician]) {
      const list = (await req('GET', '/api/v1/work-requests?limit=500', who)).json();
      const ids = list.items.map((r: { id: string }) => r.id);
      expect(ids).toContain(own.id);
      expect(ids).not.toContain(ofB.id);
      expect(list.items.every((r: { site_id: string }) => r.site_id === siteA.id)).toBe(true);
    }
    const all = (await req('GET', '/api/v1/work-requests?limit=500', admin)).json();
    expect(all.items.map((r: { id: string }) => r.id)).toEqual(
      expect.arrayContaining([own.id, ofB.id]),
    );

    // Newest first; filters.
    const electric = (await submit({ category_id: electrical.id })).json();
    const filtered = (
      await req('GET', `/api/v1/work-requests?category_id=${electrical.id}&status=new`, manager)
    ).json();
    expect(filtered.items.map((r: { id: string }) => r.id)).toEqual([electric.id]);
    const page = (await req('GET', '/api/v1/work-requests?limit=1&offset=0', manager)).json();
    expect(page.items).toHaveLength(1);
    expect(page.total).toBeGreaterThan(1);
    const bySite = (await req('GET', `/api/v1/work-requests?site_id=${siteB.id}`, manager)).json();
    expect(bySite).toEqual({ items: [], total: 0 });
  });

  test('one request: own or of the site; others not found', async () => {
    const own = (await submit()).json();
    expect((await req('GET', `/api/v1/work-requests/${own.id}`, requester)).json()).toEqual(own);
    expect((await req('GET', `/api/v1/work-requests/${own.id}`, technician)).statusCode).toBe(200);
    expect((await req('GET', `/api/v1/work-requests/${own.id}`, otherRequester)).statusCode).toBe(
      404,
    );
    expect((await req('GET', `/api/v1/work-requests/${own.id}`, managerB)).statusCode).toBe(404);
  });
});

describe('recategorize', () => {
  test('a manager changes the category of a new request; versioned; audited', async () => {
    const request = (await submit()).json();
    const res = await req('PATCH', `/api/v1/work-requests/${request.id}`, manager, {
      version: 1,
      category_id: electrical.id,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ category_id: electrical.id, version: 2 });
    const audit = await t.db
      .selectFrom('audit_events')
      .select(['action', 'details'])
      .where('entity_id', '=', request.id)
      .where('action', '=', 'work_request.recategorize')
      .executeTakeFirstOrThrow();
    expect(audit.details).toEqual({
      changes: { category_id: { from: plumbing.id, to: electrical.id } },
    });

    const stale = await req('PATCH', `/api/v1/work-requests/${request.id}`, manager, {
      version: 1,
      category_id: plumbing.id,
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('VERSION_CONFLICT');
    const same = await req('PATCH', `/api/v1/work-requests/${request.id}`, manager, {
      version: 2,
      category_id: electrical.id,
    });
    expect(same.json().version).toBe(2);
    const cleared = await req('PATCH', `/api/v1/work-requests/${request.id}`, manager, {
      version: 2,
      category_id: null,
    });
    expect(cleared.statusCode).toBe(400);
  });

  test('only managers and admins of the site; only new requests', async () => {
    const request = (await submit()).json();
    for (const who of [technician, requester]) {
      const res = await req('PATCH', `/api/v1/work-requests/${request.id}`, who, {
        version: 1,
        category_id: electrical.id,
      });
      expect(res.statusCode).toBe(403);
    }
    const foreign = await req('PATCH', `/api/v1/work-requests/${request.id}`, managerB, {
      version: 1,
      category_id: electrical.id,
    });
    expect(foreign.statusCode).toBe(404);

    const rejected = await insertWorkRequest(t.db, {
      site_id: siteA.id,
      status: 'rejected',
      reject_reason: 'No',
      decided_by: manager.user.id,
      decided_at: NOW,
    });
    const res = await req('PATCH', `/api/v1/work-requests/${rejected.id}`, manager, {
      version: 1,
      category_id: electrical.id,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('REQUEST_DECIDED');
  });
});

describe('convert', () => {
  test('a manager converts: the WO inherits site, asset, category and text; both linked', async () => {
    const request = (
      await submit({ asset_id: pump.id, description: 'Pump leaking\nat the shaft, since Monday' })
    ).json();
    const opId = newId();
    const res = await req('POST', `/api/v1/work-requests/${request.id}/convert`, manager, {
      op_id: opId,
      priority: 'high',
    });
    expect(res.statusCode).toBe(201);
    const { request: converted, work_order: wo } = res.json();
    expect(wo).toMatchObject({
      site_id: siteA.id,
      asset_id: pump.id,
      category_id: plumbing.id,
      request_id: request.id,
      kind: 'corrective',
      title: 'Pump leaking',
      description: 'Pump leaking\nat the shaft, since Monday',
      priority: 'high',
      status: 'open',
      assignee_id: null,
      created_by: manager.user.id,
    });
    expect(converted).toMatchObject({
      status: 'converted',
      decided_by: manager.user.id,
      decided_at: NOW.toISOString(),
      work_order_id: wo.id,
      work_order_number: wo.number,
      version: 2,
    });
    expect(await auditActions(request.id)).toEqual(['work_request.create', 'work_request.convert']);
    expect(await auditActions(wo.id)).toEqual(['work_order.create']);

    // A retry returns the same pair and creates nothing.
    const retry = await req('POST', `/api/v1/work-requests/${request.id}/convert`, manager, {
      op_id: opId,
      priority: 'high',
    });
    expect(retry.statusCode).toBe(201);
    expect(retry.json()).toEqual(res.json());
    const wos = await t.db
      .selectFrom('work_orders')
      .select('id')
      .where('request_id', '=', request.id)
      .execute();
    expect(wos).toHaveLength(1);

    // Converting again with a new op_id: already decided.
    const again = await req('POST', `/api/v1/work-requests/${request.id}/convert`, admin, {
      op_id: newId(),
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('REQUEST_DECIDED');
  });

  test('the title can be given; asset and category archived since are kept', async () => {
    const old = await insertLookup(t.db, { category: 'work_category' });
    const asset = await insertAsset(t.db, { site_id: siteA.id });
    const request = (await submit({ asset_id: asset.id, category_id: old.id })).json();
    await t.db.updateTable('lookups').set({ archived_at: NOW }).where('id', '=', old.id).execute();
    await t.db.updateTable('assets').set({ archived_at: NOW }).where('id', '=', asset.id).execute();
    const res = await req('POST', `/api/v1/work-requests/${request.id}/convert`, admin, {
      op_id: newId(),
      title: 'Leak in hall 2',
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().work_order).toMatchObject({
      title: 'Leak in hall 2',
      asset_id: asset.id,
      category_id: old.id,
      priority: 'medium',
    });
  });

  test('only managers and admins of the site', async () => {
    const request = (await submit()).json();
    for (const who of [technician, requester]) {
      const res = await req('POST', `/api/v1/work-requests/${request.id}/convert`, who, {
        op_id: newId(),
      });
      expect(res.statusCode).toBe(403);
    }
    const foreign = await req('POST', `/api/v1/work-requests/${request.id}/convert`, managerB, {
      op_id: newId(),
    });
    expect(foreign.statusCode).toBe(404);
  });

  test('an op_id already used for another work order is refused', async () => {
    const first = (await submit()).json();
    const second = (await submit()).json();
    const opId = newId();
    await req('POST', `/api/v1/work-requests/${first.id}/convert`, manager, { op_id: opId });
    const res = await req('POST', `/api/v1/work-requests/${second.id}/convert`, manager, {
      op_id: opId,
    });
    expect(res.statusCode).toBe(400);
    expect(issuePaths(res.json())).toEqual(['op_id']);
  });
});

describe('reject', () => {
  test('a manager rejects with a reason; repeating changes nothing; audited', async () => {
    const request = (await submit()).json();
    const missing = await req('POST', `/api/v1/work-requests/${request.id}/reject`, manager, {
      reason: ' ',
    });
    expect(missing.statusCode).toBe(400);
    const res = await req('POST', `/api/v1/work-requests/${request.id}/reject`, manager, {
      reason: 'Not a maintenance issue',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: 'rejected',
      reject_reason: 'Not a maintenance issue',
      decided_by: manager.user.id,
      decided_at: NOW.toISOString(),
      version: 2,
    });
    const again = await req('POST', `/api/v1/work-requests/${request.id}/reject`, admin, {
      reason: 'Other words',
    });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(res.json());
    expect(await auditActions(request.id)).toEqual(['work_request.create', 'work_request.reject']);
  });

  test('a converted request cannot be rejected; roles and sites', async () => {
    const request = (await submit()).json();
    await req('POST', `/api/v1/work-requests/${request.id}/convert`, manager, { op_id: newId() });
    const res = await req('POST', `/api/v1/work-requests/${request.id}/reject`, manager, {
      reason: 'Late',
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('REQUEST_DECIDED');

    const open = (await submit()).json();
    for (const who of [technician, requester]) {
      const denied = await req('POST', `/api/v1/work-requests/${open.id}/reject`, who, {
        reason: 'x',
      });
      expect(denied.statusCode).toBe(403);
    }
    const foreign = await req('POST', `/api/v1/work-requests/${open.id}/reject`, managerB, {
      reason: 'x',
    });
    expect(foreign.statusCode).toBe(404);
  });
});

describe('an installation without work categories', () => {
  test('requests need no category, and a recategorization may clear it', async () => {
    const bare = await createTestApp({ now: () => NOW });
    try {
      const site = await insertSite(bare.db);
      const user = await signedIn(bare.db, 'requester', [site.id]);
      const boss = await signedIn(bare.db, 'manager', [site.id]);
      const res = await bare.app.inject({
        method: 'POST',
        url: '/api/v1/work-requests',
        headers: user.headers,
        payload: { op_id: newId(), site_id: site.id, description: 'Door stuck' },
      });
      expect(res.statusCode).toBe(201);
      expect(res.json().category_id).toBeNull();

      const old = await insertLookup(bare.db, { category: 'work_category', archived_at: NOW });
      const withOld = await insertWorkRequest(bare.db, { site_id: site.id, category_id: old.id });
      const cleared = await bare.app.inject({
        method: 'PATCH',
        url: `/api/v1/work-requests/${withOld.id}`,
        headers: boss.headers,
        payload: { version: 1, category_id: null },
      });
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json().category_id).toBeNull();
    } finally {
      await bare.close();
    }
    // Creates and drops a database of its own: slower than the others under load.
  }, 30_000);
});
