import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import { insertLookup, insertSite } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-15T09:00:00.000Z');

let t: TestApp;
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  const site = await insertSite(t.db);
  admin = await signedIn(t.db, 'admin');
  // Lookups are global (A-24): a manager of any site manages them.
  manager = await signedIn(t.db, 'manager', [site.id]);
  technician = await signedIn(t.db, 'technician', [site.id]);
  requester = await signedIn(t.db, 'requester', [site.id]);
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

describe('GET /api/v1/lookups', () => {
  test('every signed-in role can read; filtered by category, ordered by sort_order then code', async () => {
    await insertLookup(t.db, { category: 'criticality', code: 'LOW', label: 'Low', sort_order: 3 });
    await insertLookup(t.db, {
      category: 'criticality',
      code: 'HIGH',
      label: 'High',
      sort_order: 1,
    });
    await insertLookup(t.db, {
      category: 'criticality',
      code: 'MED',
      label: 'Medium',
      sort_order: 2,
    });
    await insertLookup(t.db, { category: 'unit', code: 'PCS', label: 'Pieces' });
    await insertLookup(t.db, {
      category: 'criticality',
      code: 'OLD',
      label: 'Old',
      archived_at: NOW,
    });

    for (const who of [admin, manager, technician, requester]) {
      const res = await req('GET', '/api/v1/lookups?category=criticality', who);
      expect(res.statusCode, who.user.role).toBe(200);
      expect(res.json().items.map((l: { code: string }) => l.code)).toEqual(['HIGH', 'MED', 'LOW']);
      expect(res.json().total).toBe(3);
    }
    const withArchived = await req(
      'GET',
      '/api/v1/lookups?category=criticality&include_archived=true',
      technician,
    );
    expect(withArchived.json().items.map((l: { code: string }) => l.code)).toContain('OLD');
    const all = (await req('GET', '/api/v1/lookups', technician)).json();
    expect(all.items.map((l: { category: string }) => l.category)).toContain('unit');
  });

  test('401 signed out; 400 for an unknown category', async () => {
    expect((await req('GET', '/api/v1/lookups', null)).statusCode).toBe(401);
    expect((await req('GET', '/api/v1/lookups?category=priority', admin)).statusCode).toBe(400);
  });
});

describe('POST /api/v1/lookups', () => {
  test('admins and managers create entries; audited; op_id retry returns the same entry', async () => {
    for (const who of [admin, manager]) {
      const opId = newId();
      const body = {
        op_id: opId,
        category: 'failure_problem',
        code: `leak-${who.user.role}`,
        label: 'Leak',
        sort_order: 5,
      };
      const res = await req('POST', '/api/v1/lookups', who, body);
      expect(res.statusCode, who.user.role).toBe(201);
      const lookup = res.json();
      expect(lookup).toMatchObject({
        category: 'failure_problem',
        code: `LEAK-${who.user.role.toUpperCase()}`,
        label: 'Leak',
        sort_order: 5,
        version: 1,
        archived_at: null,
      });
      expect(await auditFor(lookup.id)).toEqual([
        expect.objectContaining({
          action: 'lookup.create',
          entity_type: 'lookup',
          actor_id: who.user.id,
          site_id: null,
          details: { category: 'failure_problem', code: lookup.code, label: 'Leak', sort_order: 5 },
        }),
      ]);
      const retry = await req('POST', '/api/v1/lookups', who, body);
      expect(retry.json().id).toBe(lookup.id);
      expect(await auditFor(lookup.id)).toHaveLength(1);
    }
  });

  test('sort_order defaults to 0; the same code may exist in another category', async () => {
    const res = await req('POST', '/api/v1/lookups', admin, {
      op_id: newId(),
      category: 'failure_cause',
      code: 'LEAK-ADMIN',
      label: 'Leak (cause)',
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().sort_order).toBe(0);
  });

  test('work categories are a lookup list (DECISIONS B-30)', async () => {
    const res = await req('POST', '/api/v1/lookups', manager, {
      op_id: newId(),
      category: 'work_category',
      code: 'plumbing',
      label: 'Plumbing',
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ category: 'work_category', code: 'PLUMBING' });
    const list = await req('GET', '/api/v1/lookups?category=work_category', requester);
    expect(list.statusCode).toBe(200);
    expect(list.json().items.map((l: { code: string }) => l.code)).toEqual(['PLUMBING']);
  });

  test('a duplicate code in the same category is 409 CODE_TAKEN, archived codes included', async () => {
    await insertLookup(t.db, { category: 'labor_category', code: 'WELD', archived_at: NOW });
    const res = await req('POST', '/api/v1/lookups', admin, {
      op_id: newId(),
      category: 'labor_category',
      code: 'weld',
      label: 'Welding',
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('CODE_TAKEN');
  });

  test('validates the body', async () => {
    const res = await req('POST', '/api/v1/lookups', admin, {
      category: 'priority',
      code: 'has space',
      label: '',
      sort_order: -1,
    });
    expect(res.statusCode).toBe(400);
    const paths = res
      .json()
      .error.details.issues.map((i: { path: string }) => i.path)
      .sort();
    expect(paths).toEqual(['category', 'code', 'label', 'op_id', 'sort_order']);
  });

  test('technicians and requesters cannot create; signed out is 401', async () => {
    const body = { op_id: newId(), category: 'unit', code: 'KG', label: 'Kilogram' };
    for (const who of [technician, requester]) {
      expect((await req('POST', '/api/v1/lookups', who, body)).statusCode, who.user.role).toBe(403);
    }
    expect((await req('POST', '/api/v1/lookups', null, body)).statusCode).toBe(401);
  });
});

describe('PATCH, archive and restore /api/v1/lookups/:id', () => {
  test('label and sort order change with the current version; audited', async () => {
    const lookup = await insertLookup(t.db, { category: 'unit', code: 'LTR', label: 'Litre' });
    const res = await req('PATCH', `/api/v1/lookups/${lookup.id}`, manager, {
      version: 1,
      label: 'Litre (l)',
      sort_order: 2,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ label: 'Litre (l)', sort_order: 2, version: 2 });
    expect((await auditFor(lookup.id))[0]).toMatchObject({
      action: 'lookup.update',
      actor_id: manager.user.id,
      details: {
        changes: { label: { from: 'Litre', to: 'Litre (l)' }, sort_order: { from: 0, to: 2 } },
      },
    });
  });

  test('the code cannot be changed (B-23)', async () => {
    const lookup = await insertLookup(t.db, { category: 'unit', code: 'MTR' });
    const res = await req('PATCH', `/api/v1/lookups/${lookup.id}`, admin, {
      version: 1,
      code: 'METRE',
    });
    expect(res.statusCode).toBe(400);
  });

  test('stale version 409, unknown 404, technician 403', async () => {
    const lookup = await insertLookup(t.db, { category: 'unit', code: 'BOX', version: 2 });
    const stale = await req('PATCH', `/api/v1/lookups/${lookup.id}`, admin, {
      version: 1,
      label: 'Box',
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.details.current.version).toBe(2);
    expect(
      (await req('PATCH', `/api/v1/lookups/${newId()}`, admin, { version: 1, label: 'X' }))
        .statusCode,
    ).toBe(404);
    expect(
      (await req('PATCH', `/api/v1/lookups/${lookup.id}`, technician, { version: 2, label: 'X' }))
        .statusCode,
    ).toBe(403);
  });

  test('archive and restore are idempotent and audited once per change', async () => {
    const lookup = await insertLookup(t.db, { category: 'criticality', code: 'TEMP' });
    expect(
      (await req('POST', `/api/v1/lookups/${lookup.id}/archive`, manager)).json(),
    ).toMatchObject({ archived_at: NOW.toISOString(), version: 2 });
    expect(
      (await req('POST', `/api/v1/lookups/${lookup.id}/archive`, manager)).json().version,
    ).toBe(2);
    expect((await req('POST', `/api/v1/lookups/${lookup.id}/restore`, admin)).json()).toMatchObject(
      {
        archived_at: null,
        version: 3,
      },
    );
    expect((await auditFor(lookup.id)).map((e) => e.action)).toEqual([
      'lookup.archive',
      'lookup.restore',
    ]);
    for (const who of [technician, requester]) {
      expect((await req('POST', `/api/v1/lookups/${lookup.id}/archive`, who)).statusCode).toBe(403);
    }
    expect((await req('POST', `/api/v1/lookups/${newId()}/restore`, admin)).statusCode).toBe(404);
  });
});
