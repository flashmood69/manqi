import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import { insertLookup, insertRequestRoute, insertSite, insertWorkRequest } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-15T09:00:00.000Z');

let t: TestApp;
let siteA: { id: string };
let siteB: { id: string };
let admin: SignedIn;
let facility: SignedIn;
let maintenance: SignedIn;
let technician: SignedIn;
let requester: SignedIn;
let managerB: SignedIn;
let water: { id: string };
let power: { id: string };

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db);
  siteB = await insertSite(t.db);
  admin = await signedIn(t.db, 'admin', [], { name: 'Ada Admin' });
  facility = await signedIn(t.db, 'manager', [siteA.id], { name: 'Fay Facility' });
  maintenance = await signedIn(t.db, 'manager', [siteA.id], { name: 'Max Maintenance' });
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
  water = await insertLookup(t.db, { category: 'work_category', label: 'Plumbing' });
  power = await insertLookup(t.db, { category: 'work_category', label: 'Electrical' });
});
afterAll(() => t.close());

function req(
  method: 'GET' | 'PUT',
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

function put(siteId: string, categoryId: string, userIds: string[], who: SignedIn = facility) {
  return req('PUT', `/api/v1/sites/${siteId}/request-routes/${categoryId}`, who, {
    user_ids: userIds,
  });
}

describe('routing per site and category', () => {
  test('a manager routes a category; audited; the site routing lists users and candidates', async () => {
    const res = await put(siteA.id, water.id, [facility.user.id, admin.user.id]);
    expect(res.statusCode).toBe(200);
    const routing = res.json();
    expect(routing.routes).toEqual([
      { category_id: water.id, user_ids: [admin.user.id, facility.user.id].sort() },
    ]);
    // Enabled admins and managers of the site; not other sites, not technicians.
    const names = routing.candidates.map((c: { name: string }) => c.name);
    expect(names).toEqual(expect.arrayContaining(['Ada Admin', 'Fay Facility', 'Max Maintenance']));
    expect(routing.candidates.map((c: { id: string }) => c.id)).not.toContain(managerB.user.id);
    expect(routing.candidates.map((c: { id: string }) => c.id)).not.toContain(technician.user.id);
    expect(routing.candidates.every((c: { routable: boolean }) => c.routable)).toBe(true);

    const audit = await t.db
      .selectFrom('audit_events')
      .selectAll()
      .where('action', '=', 'request_route.update')
      .where('entity_id', '=', siteA.id)
      .execute();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_id: facility.user.id, site_id: siteA.id });
    expect(audit[0]?.details).toEqual({
      category_id: water.id,
      from: [],
      to: [admin.user.id, facility.user.id].sort(),
    });

    // Same list again: nothing written. Then change and clear.
    await put(siteA.id, water.id, [admin.user.id, facility.user.id]);
    const changed = await put(siteA.id, water.id, [maintenance.user.id]);
    expect(changed.json().routes).toEqual([
      { category_id: water.id, user_ids: [maintenance.user.id] },
    ]);
    const cleared = await put(siteA.id, water.id, []);
    expect(cleared.json().routes).toEqual([]);
    const actions = await t.db
      .selectFrom('audit_events')
      .select('details')
      .where('action', '=', 'request_route.update')
      .where('entity_id', '=', siteA.id)
      .orderBy('occurred_at')
      .orderBy('id')
      .execute();
    expect(actions.map((a) => (a.details as { to: string[] }).to)).toEqual([
      [admin.user.id, facility.user.id].sort(),
      [maintenance.user.id],
      [],
    ]);
    const get = await req('GET', `/api/v1/sites/${siteA.id}/request-routes`, admin);
    expect(get.json().routes).toEqual([]);
  });

  test('only enabled managers of the site and admins can be routed', async () => {
    const disabled = await signedIn(t.db, 'manager', [siteA.id], { disabled_at: NOW });
    for (const [userId, index] of [
      [technician.user.id, 0],
      [requester.user.id, 0],
      [managerB.user.id, 0],
      [disabled.user.id, 0],
      [newId(), 0],
    ] as const) {
      const res = await put(siteA.id, power.id, [userId]);
      expect(res.statusCode).toBe(400);
      expect(res.json().error.details.issues[0].path).toBe(`user_ids.${index}`);
    }
    const twice = await put(siteA.id, power.id, [facility.user.id, facility.user.id]);
    expect(twice.statusCode).toBe(400);
  });

  test('the category must be a work category; an archived one can only be cleared', async () => {
    const criticality = await insertLookup(t.db, { category: 'criticality' });
    expect((await put(siteA.id, criticality.id, [])).statusCode).toBe(400);
    expect((await put(siteA.id, newId(), [])).statusCode).toBe(400);
    const old = await insertLookup(t.db, { category: 'work_category', archived_at: NOW });
    expect((await put(siteA.id, old.id, [facility.user.id])).statusCode).toBe(400);
    await insertRequestRoute(t.db, {
      site_id: siteA.id,
      category_id: old.id,
      user_id: facility.user.id,
    });
    expect((await put(siteA.id, old.id, [])).statusCode).toBe(200);
  });

  test('a routed user who can no longer be routed is listed as not routable', async () => {
    const leaving = await signedIn(t.db, 'manager', [siteA.id], { name: 'Lea Leaving' });
    await put(siteA.id, power.id, [leaving.user.id]);
    await t.db
      .updateTable('users')
      .set({ disabled_at: NOW })
      .where('id', '=', leaving.user.id)
      .execute();
    const routing = (await req('GET', `/api/v1/sites/${siteA.id}/request-routes`, facility)).json();
    expect(routing.candidates).toContainEqual({
      id: leaving.user.id,
      name: 'Lea Leaving',
      role: 'manager',
      routable: false,
    });
    await put(siteA.id, power.id, []);
  });

  test('admins and managers of the site only; other sites not found', async () => {
    for (const who of [technician, requester]) {
      expect((await req('GET', `/api/v1/sites/${siteA.id}/request-routes`, who)).statusCode).toBe(
        403,
      );
      expect((await put(siteA.id, water.id, [], who)).statusCode).toBe(403);
    }
    expect(
      (await req('GET', `/api/v1/sites/${siteA.id}/request-routes`, managerB)).statusCode,
    ).toBe(404);
    expect((await put(siteA.id, water.id, [], managerB)).statusCode).toBe(404);
    expect((await req('GET', `/api/v1/sites/${newId()}/request-routes`, admin)).statusCode).toBe(
      404,
    );
    expect((await req('GET', `/api/v1/sites/${siteB.id}/request-routes`, admin)).statusCode).toBe(
      200,
    );
  });
});

describe('the review queue: routed to me', () => {
  test('routed users see their categories; site managers see the rest (fallback)', async () => {
    const site = await insertSite(t.db);
    const fay = await signedIn(t.db, 'manager', [site.id]);
    const max = await signedIn(t.db, 'manager', [site.id]);
    await put(site.id, water.id, [fay.user.id], admin);
    await put(site.id, power.id, [admin.user.id], admin);

    const leak = await insertWorkRequest(t.db, { site_id: site.id, category_id: water.id });
    const sparks = await insertWorkRequest(t.db, { site_id: site.id, category_id: power.id });
    const none = await insertWorkRequest(t.db, { site_id: site.id, category_id: null });
    const other = await insertLookup(t.db, { category: 'work_category' });
    const unrouted = await insertWorkRequest(t.db, { site_id: site.id, category_id: other.id });

    async function routedTo(who: SignedIn): Promise<string[]> {
      const res = await req('GET', `/api/v1/work-requests?routed=me&site_id=${site.id}`, who);
      expect(res.statusCode).toBe(200);
      return res
        .json()
        .items.map((r: { id: string }) => r.id)
        .sort();
    }
    expect(await routedTo(fay)).toEqual([leak.id, none.id, unrouted.id].sort());
    expect(await routedTo(max)).toEqual([none.id, unrouted.id].sort());
    expect(await routedTo(admin)).toEqual([sparks.id]);

    // Routing never restricts access: every manager of the site sees all of them.
    const all = await req('GET', `/api/v1/work-requests?site_id=${site.id}`, max);
    expect(all.json().total).toBe(4);

    // When Fay is disabled, plumbing falls back to the site's managers.
    await t.db
      .updateTable('users')
      .set({ disabled_at: NOW })
      .where('id', '=', fay.user.id)
      .execute();
    expect(await routedTo(max)).toEqual([leak.id, none.id, unrouted.id].sort());
  });

  test('technicians, requesters and users without routes get an empty queue', async () => {
    for (const who of [technician, requester]) {
      const res = await req('GET', '/api/v1/work-requests?routed=me', who);
      expect(res.json()).toEqual({ items: [], total: 0 });
    }
    const lonely = await signedIn(t.db, 'manager', []);
    expect((await req('GET', '/api/v1/work-requests?routed=me', lonely)).json()).toEqual({
      items: [],
      total: 0,
    });
  });
});
