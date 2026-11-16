import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import {
  insertAsset,
  insertLookup,
  insertSite,
  insertUser,
  insertUserSite,
  insertWorkOrder,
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
let managerB: SignedIn;
let pump: { id: string };
let mechanical: { id: string };

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db);
  siteB = await insertSite(t.db);
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
  pump = await insertAsset(t.db, { site_id: siteA.id });
  mechanical = await insertLookup(t.db, { category: 'work_category' });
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

/** Creates a work order through the API as `who` (default: the site A manager). */
async function create(body: Record<string, unknown> = {}, who: SignedIn | null = manager) {
  return req('POST', '/api/v1/work-orders', who, {
    op_id: newId(),
    site_id: siteA.id,
    title: 'Pump leaking',
    ...body,
  });
}

describe('POST /api/v1/work-orders', () => {
  test('a manager creates a planned WO; numbered; audited; an op_id retry returns it', async () => {
    const opId = newId();
    const body = {
      op_id: opId,
      site_id: siteA.id,
      asset_id: pump.id,
      category_id: mechanical.id,
      title: '  Replace seal  ',
      description: 'Drips at the shaft',
      priority: 'high',
      assignee_id: technician.user.id,
      planned_start_on: '2026-11-16',
      due_on: '2026-11-20',
      estimated_minutes: 90,
    };
    const res = await req('POST', '/api/v1/work-orders', manager, body);
    expect(res.statusCode).toBe(201);
    const wo = res.json();
    expect(wo).toMatchObject({
      site_id: siteA.id,
      asset_id: pump.id,
      category_id: mechanical.id,
      request_id: null,
      kind: 'corrective',
      title: 'Replace seal',
      description: 'Drips at the shaft',
      priority: 'high',
      status: 'open',
      hold_reason: null,
      assignee_id: technician.user.id,
      planned_start_on: '2026-11-16',
      due_on: '2026-11-20',
      estimated_minutes: 90,
      created_by: manager.user.id,
      version: 1,
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    });
    expect(wo.number).toBeGreaterThan(0);

    const events = await auditFor(wo.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'work_order.create',
      entity_type: 'work_order',
      actor_id: manager.user.id,
      site_id: siteA.id,
    });
    expect(events[0]?.details).toMatchObject({
      number: wo.number,
      title: 'Replace seal',
      priority: 'high',
      assignee_id: technician.user.id,
    });

    const retry = await req('POST', '/api/v1/work-orders', manager, body);
    expect(retry.statusCode).toBe(201);
    expect(retry.json()).toEqual(wo);
    expect(await auditFor(wo.id)).toHaveLength(1);

    const next = (await create()).json();
    expect(next.number).toBeGreaterThan(wo.number);
  });

  test('defaults: corrective, medium priority, unassigned, unplanned', async () => {
    const wo = (await create()).json();
    expect(wo).toMatchObject({
      kind: 'corrective',
      priority: 'medium',
      description: '',
      asset_id: null,
      category_id: null,
      assignee_id: null,
      planned_start_on: null,
      due_on: null,
      estimated_minutes: null,
    });
  });

  test('admins create in any site; managers create preventive work', async () => {
    expect((await create({ site_id: siteB.id }, admin)).statusCode).toBe(201);
    const pm = (await create({ kind: 'preventive' })).json();
    expect(pm.kind).toBe('preventive');
  });

  test('a technician creates a corrective WO without planning fields', async () => {
    const res = await create({ asset_id: pump.id, category_id: mechanical.id }, technician);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      kind: 'corrective',
      priority: 'medium',
      assignee_id: null,
      created_by: technician.user.id,
    });
  });

  test('a technician may not create preventive work or set planning fields', async () => {
    const preventive = await create({ kind: 'preventive' }, technician);
    expect(preventive.statusCode).toBe(403);
    expect(preventive.json().error.details).toEqual({ action: 'work_orders.create' });
    for (const field of [
      { priority: 'low' },
      { assignee_id: technician.user.id },
      { assignee_id: null },
      { planned_start_on: '2026-11-16' },
      { due_on: '2026-11-16' },
      { estimated_minutes: 30 },
    ]) {
      const res = await create(field, technician);
      expect(res.statusCode, JSON.stringify(field)).toBe(403);
      expect(res.json().error.details).toEqual({ action: 'work_orders.plan' });
    }
  });

  test('requesters and users of other sites are refused', async () => {
    expect((await create({}, requester)).statusCode).toBe(403);
    const foreign = await create({}, managerB);
    expect(foreign.statusCode).toBe(403);
    expect(foreign.json().error.details).toEqual({ action: 'work_orders.create' });
    expect((await create({}, null)).statusCode).toBe(401);
  });

  test('validation: shape of the body', async () => {
    const res = await req('POST', '/api/v1/work-orders', manager, {
      op_id: 'x',
      site_id: siteA.id,
      title: ' ',
      priority: 'urgent',
      planned_start_on: '16.11.2026',
      estimated_minutes: -5,
      status: 'completed',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
    expect(issuePaths(res.json())).toEqual([
      '',
      'estimated_minutes',
      'op_id',
      'planned_start_on',
      'priority',
      'title',
    ]);
  });

  test('validation: site, asset, category and assignee must be usable', async () => {
    const archivedSite = await insertSite(t.db, { archived_at: NOW });
    const assetB = await insertAsset(t.db, { site_id: siteB.id });
    const archivedAsset = await insertAsset(t.db, { site_id: siteA.id, archived_at: NOW });
    const criticality = await insertLookup(t.db, { category: 'criticality' });
    const archivedCategory = await insertLookup(t.db, {
      category: 'work_category',
      archived_at: NOW,
    });
    const techB = await signedIn(t.db, 'technician', [siteB.id]);
    const disabledTech = await signedIn(t.db, 'technician', [siteA.id], { disabled_at: NOW });

    const cases: [Record<string, unknown>, string][] = [
      [{ site_id: archivedSite.id }, 'site_id'],
      [{ asset_id: assetB.id }, 'asset_id'],
      [{ asset_id: archivedAsset.id }, 'asset_id'],
      [{ asset_id: newId() }, 'asset_id'],
      [{ category_id: criticality.id }, 'category_id'],
      [{ category_id: archivedCategory.id }, 'category_id'],
      [{ assignee_id: manager.user.id }, 'assignee_id'],
      [{ assignee_id: techB.user.id }, 'assignee_id'],
      [{ assignee_id: disabledTech.user.id }, 'assignee_id'],
      [{ assignee_id: newId() }, 'assignee_id'],
    ];
    for (const [body, path] of cases) {
      const who = body.site_id === archivedSite.id ? admin : manager;
      const res = await create(body, who);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(issuePaths(res.json()), JSON.stringify(body)).toEqual([path]);
    }
  });
});

describe('GET /api/v1/work-orders/:id', () => {
  test('staff of the site read it; requesters 403; other sites 404', async () => {
    const wo = (await create()).json();
    for (const who of [admin, manager, technician]) {
      const res = await req('GET', `/api/v1/work-orders/${wo.id}`, who);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        ...wo,
        asset_code: null,
        asset_name: null,
        assignee_name: null,
        parent_number: null,
      });
    }
    expect((await req('GET', `/api/v1/work-orders/${wo.id}`, requester)).statusCode).toBe(403);
    const foreign = await req('GET', `/api/v1/work-orders/${wo.id}`, managerB);
    expect(foreign.statusCode).toBe(404);
    expect(foreign.json().error.code).toBe('NOT_FOUND');
    expect((await req('GET', `/api/v1/work-orders/${newId()}`, admin)).statusCode).toBe(404);
  });
});

describe('PATCH /api/v1/work-orders/:id', () => {
  test('a manager edits, assigns, prioritizes and plans; versioned; audited with changes', async () => {
    const wo = (await create({ description: 'Old' })).json();
    const res = await req('PATCH', `/api/v1/work-orders/${wo.id}`, manager, {
      version: 1,
      title: 'Pump leaking badly',
      description: 'Old',
      asset_id: pump.id,
      category_id: mechanical.id,
      priority: 'critical',
      assignee_id: technician.user.id,
      planned_start_on: '2026-11-17',
      due_on: '2026-11-18',
      estimated_minutes: 45,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      title: 'Pump leaking badly',
      asset_id: pump.id,
      category_id: mechanical.id,
      priority: 'critical',
      assignee_id: technician.user.id,
      planned_start_on: '2026-11-17',
      due_on: '2026-11-18',
      estimated_minutes: 45,
      version: 2,
    });
    const update = (await auditFor(wo.id)).find((e) => e.action === 'work_order.update');
    expect(update).toMatchObject({ actor_id: manager.user.id, site_id: siteA.id });
    expect(update?.details).toEqual({
      changes: {
        title: { from: 'Pump leaking', to: 'Pump leaking badly' },
        asset_id: { from: null, to: pump.id },
        category_id: { from: null, to: mechanical.id },
        priority: { from: 'medium', to: 'critical' },
        assignee_id: { from: null, to: technician.user.id },
        planned_start_on: { from: null, to: '2026-11-17' },
        due_on: { from: null, to: '2026-11-18' },
        estimated_minutes: { from: null, to: 45 },
      },
    });

    // Clearing fields with null; unassigning.
    const cleared = await req('PATCH', `/api/v1/work-orders/${wo.id}`, manager, {
      version: 2,
      assignee_id: null,
      due_on: null,
    });
    expect(cleared.json()).toMatchObject({ assignee_id: null, due_on: null, version: 3 });
  });

  test('a stale version is a conflict; an edit that changes nothing writes nothing', async () => {
    const wo = (await create()).json();
    const stale = await req('PATCH', `/api/v1/work-orders/${wo.id}`, manager, {
      version: 7,
      title: 'Other',
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('VERSION_CONFLICT');
    expect(stale.json().error.details.current).toEqual(wo);

    const same = await req('PATCH', `/api/v1/work-orders/${wo.id}`, manager, {
      version: 1,
      title: wo.title,
    });
    expect(same.json()).toEqual(wo);
    expect((await auditFor(wo.id)).map((e) => e.action)).toEqual(['work_order.create']);
  });

  test('validation: empty edit, unknown fields, unusable references', async () => {
    const wo = (await create()).json();
    const empty = await req('PATCH', `/api/v1/work-orders/${wo.id}`, manager, { version: 1 });
    expect(empty.statusCode).toBe(400);
    const fixed = await req('PATCH', `/api/v1/work-orders/${wo.id}`, manager, {
      version: 1,
      site_id: siteB.id,
      kind: 'preventive',
    });
    expect(fixed.statusCode).toBe(400);
    const assetB = await insertAsset(t.db, { site_id: siteB.id });
    for (const [body, path] of [
      [{ asset_id: assetB.id }, 'asset_id'],
      [{ category_id: newId() }, 'category_id'],
      [{ assignee_id: requester.user.id }, 'assignee_id'],
    ] as const) {
      const res = await req('PATCH', `/api/v1/work-orders/${wo.id}`, manager, {
        version: 1,
        ...body,
      });
      expect(res.statusCode, path).toBe(400);
      expect(issuePaths(res.json())).toEqual([path]);
    }
  });

  test('references kept from before stay valid even if archived since', async () => {
    const category = await insertLookup(t.db, { category: 'work_category' });
    const tech = await insertUser(t.db, { role: 'technician' });
    await insertUserSite(t.db, { user_id: tech.id, site_id: siteA.id });
    const wo = await insertWorkOrder(t.db, {
      site_id: siteA.id,
      category_id: category.id,
      assignee_id: tech.id,
    });
    await t.db
      .updateTable('lookups')
      .set({ archived_at: NOW })
      .where('id', '=', category.id)
      .execute();
    await t.db.updateTable('users').set({ disabled_at: NOW }).where('id', '=', tech.id).execute();
    const res = await req('PATCH', `/api/v1/work-orders/${wo.id}`, manager, {
      version: 1,
      title: 'Renamed',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ category_id: category.id, assignee_id: tech.id });
  });

  test('verified and cancelled work orders cannot be edited', async () => {
    for (const status of ['verified', 'cancelled'] as const) {
      const wo = await insertWorkOrder(t.db, { site_id: siteA.id, status });
      const res = await req('PATCH', `/api/v1/work-orders/${wo.id}`, manager, {
        version: 1,
        title: 'Too late',
      });
      expect(res.statusCode, status).toBe(409);
      expect(res.json().error.code).toBe('WO_CLOSED');
    }
    for (const status of ['in_progress', 'completed'] as const) {
      const wo = await insertWorkOrder(t.db, { site_id: siteA.id, status });
      const res = await req('PATCH', `/api/v1/work-orders/${wo.id}`, manager, {
        version: 1,
        priority: 'high',
      });
      expect(res.statusCode, status).toBe(200);
    }
  });

  test('technicians and requesters 403; managers of other sites 404', async () => {
    const wo = (await create()).json();
    for (const who of [technician, requester]) {
      const res = await req('PATCH', `/api/v1/work-orders/${wo.id}`, who, {
        version: 1,
        title: 'X',
      });
      expect(res.statusCode).toBe(403);
    }
    const foreign = await req('PATCH', `/api/v1/work-orders/${wo.id}`, managerB, {
      version: 1,
      title: 'X',
    });
    expect(foreign.statusCode).toBe(404);
    expect((await req('GET', `/api/v1/work-orders/${wo.id}`, manager)).json().title).toBe(
      'Pump leaking',
    );
  });
});
