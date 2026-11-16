// Stock movements: receive, adjust, consume and return on a work order (PRD INV-02, INV-03;
// DECISIONS B-15, B-61, B-63). `on_hand` must always equal the sum of the ledger.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import {
  insertLookup,
  insertPart,
  insertPartStock,
  insertSite,
  insertWorkOrder,
} from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-18T09:00:00.000Z');

let t: TestApp;
let siteA: { id: string; code: string };
let siteB: { id: string; code: string };
let pcs: { id: string };
let admin: SignedIn;
let manager: SignedIn;
let managerB: SignedIn;
let technician: SignedIn;
let otherTechnician: SignedIn;
let requester: SignedIn;

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db, { code: 'MA' });
  siteB = await insertSite(t.db, { code: 'MB' });
  pcs = await insertLookup(t.db, { category: 'unit', code: 'MPCS', label: 'Pieces' });
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  otherTechnician = await signedIn(t.db, 'technician', [siteA.id]);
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

async function part(overrides: { archived_at?: Date } = {}) {
  return insertPart(t.db, { unit_id: pcs.id, ...overrides });
}

/** A stock row with `on_hand` that matches its (single receive) ledger row. */
async function stocked(partId: string, siteId: string, onHand: number, reorderPoint?: number) {
  await insertPartStock(t.db, {
    part_id: partId,
    site_id: siteId,
    ...(reorderPoint !== undefined ? { reorder_point: reorderPoint } : {}),
  });
  if (onHand !== 0) {
    const res = await req('POST', `/api/v1/parts/${partId}/movements`, admin, {
      op_id: newId(),
      site_id: siteId,
      movement_type: onHand > 0 ? 'receive' : 'adjust',
      quantity: onHand,
      ...(onHand > 0 ? {} : { reason: 'Opening balance' }),
    });
    expect(res.statusCode).toBe(201);
  }
}

async function stockOf(partId: string, siteId: string) {
  return t.db
    .selectFrom('part_stock')
    .selectAll()
    .where('part_id', '=', partId)
    .where('site_id', '=', siteId)
    .executeTakeFirst();
}

async function ledgerSum(partId: string, siteId: string): Promise<number> {
  const rows = await t.db
    .selectFrom('stock_movements')
    .select('quantity')
    .where('part_id', '=', partId)
    .where('site_id', '=', siteId)
    .execute();
  return Math.round(rows.reduce((sum, r) => sum + r.quantity, 0) * 1000) / 1000;
}

function receive(partId: string, who: SignedIn, body: Record<string, unknown> = {}) {
  return req('POST', `/api/v1/parts/${partId}/movements`, who, {
    op_id: newId(),
    site_id: siteA.id,
    movement_type: 'receive',
    quantity: 10,
    ...body,
  });
}

function onWo(woId: string, who: SignedIn, body: Record<string, unknown>) {
  return req('POST', `/api/v1/work-orders/${woId}/parts`, who, {
    op_id: newId(),
    movement_type: 'consume',
    quantity: 1,
    ...body,
  });
}

async function workOrder(overrides: Record<string, unknown> = {}) {
  return insertWorkOrder(t.db, {
    site_id: siteA.id,
    assignee_id: technician.user.id,
    ...overrides,
  });
}

describe('POST /api/v1/parts/:id/movements — receive', () => {
  test('a manager receives stock; the first movement stocks the part in the site', async () => {
    const p = await part();
    const opId = newId();
    const res = await receive(p.id, manager, { op_id: opId, quantity: 12.5 });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.movement).toMatchObject({
      part_id: p.id,
      part_code: p.code,
      unit_code: 'MPCS',
      site_id: siteA.id,
      site_code: 'MA',
      movement_type: 'receive',
      quantity: 12.5,
      reason: null,
      wo_id: null,
      wo_number: null,
      user_id: manager.user.id,
      occurred_at: NOW.toISOString(),
    });
    expect(body.stock).toMatchObject({ site_id: siteA.id, on_hand: 12.5, is_low: false });
    expect(await ledgerSum(p.id, siteA.id)).toBe(12.5);

    const audits = await t.db
      .selectFrom('audit_events')
      .select(['action', 'entity_type', 'site_id', 'details'])
      .where('entity_id', 'in', [body.movement.id, body.stock.id])
      .orderBy('action')
      .execute();
    expect(audits).toEqual([
      {
        action: 'part_stock.create',
        entity_type: 'part_stock',
        site_id: siteA.id,
        details: { part_id: p.id, part_code: p.code, reorder_point: null },
      },
      {
        action: 'stock.receive',
        entity_type: 'stock_movement',
        site_id: siteA.id,
        details: { part_id: p.id, part_code: p.code, quantity: 12.5 },
      },
    ]);

    // A retry with the same op_id writes nothing and answers the same movement.
    const retry = await receive(p.id, manager, { op_id: opId, quantity: 12.5 });
    expect(retry.statusCode).toBe(201);
    expect(retry.json().movement.id).toBe(body.movement.id);
    expect((await stockOf(p.id, siteA.id))?.on_hand).toBe(12.5);
    // The same op_id for something else is refused.
    const other = await receive(p.id, manager, { op_id: opId, quantity: 3 });
    expect(other.statusCode).toBe(400);
    expect(other.json().error.details.issues[0].path).toBe('op_id');
  });

  test('quantities must be positive with at most 3 decimals', async () => {
    const p = await part();
    for (const quantity of [0, -1, 1.0001, '2']) {
      const res = await receive(p.id, manager, { quantity });
      expect(res.statusCode, String(quantity)).toBe(400);
    }
    expect((await receive(p.id, manager, { movement_type: 'consume' })).statusCode).toBe(400);
    expect((await receive(p.id, manager, { reason: 'x' })).statusCode).toBe(400);
    expect(await stockOf(p.id, siteA.id)).toBeUndefined();
  });

  test('only Admins and Managers of the site; other sites and parts are not found', async () => {
    const p = await part();
    expect((await receive(p.id, technician)).statusCode).toBe(403);
    expect((await receive(p.id, requester)).statusCode).toBe(403);
    expect((await receive(p.id, null as unknown as SignedIn)).statusCode).toBe(401);
    expect((await receive(p.id, managerB)).statusCode).toBe(404);
    expect((await receive(p.id, manager, { site_id: newId() })).statusCode).toBe(404);
    expect((await receive(newId(), manager)).statusCode).toBe(404);
    expect((await receive(p.id, managerB, { site_id: siteB.id })).statusCode).toBe(201);
    expect((await receive(p.id, admin)).statusCode).toBe(201);
  });

  test('an archived part is not received', async () => {
    const p = await part({ archived_at: NOW });
    const res = await receive(p.id, manager);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('PART_ARCHIVED');
  });
});

describe('POST /api/v1/parts/:id/movements — adjust', () => {
  test('a signed correction with a reason; never below zero', async () => {
    const p = await part();
    await stocked(p.id, siteA.id, 10);
    const adjust = (quantity: number, reason?: string) =>
      req('POST', `/api/v1/parts/${p.id}/movements`, manager, {
        op_id: newId(),
        site_id: siteA.id,
        movement_type: 'adjust',
        quantity,
        ...(reason !== undefined ? { reason } : {}),
      });
    const down = await adjust(-3.25, 'Stock count');
    expect(down.statusCode).toBe(201);
    expect(down.json().movement).toMatchObject({ quantity: -3.25, reason: 'Stock count' });
    expect(down.json().stock.on_hand).toBe(6.75);
    expect((await adjust(1, 'Found in the workshop')).json().stock.on_hand).toBe(7.75);

    expect((await adjust(-1)).statusCode).toBe(400);
    expect((await adjust(-1, '  ')).statusCode).toBe(400);
    expect((await adjust(0, 'Nothing')).statusCode).toBe(400);
    const below = await adjust(-8, 'Too much');
    expect(below.statusCode).toBe(409);
    expect(below.json().error).toMatchObject({
      code: 'INSUFFICIENT_STOCK',
      details: { on_hand: 7.75 },
    });
    expect((await adjust(-7.75, 'Write off')).json().stock.on_hand).toBe(0);
    expect(await ledgerSum(p.id, siteA.id)).toBe(0);
    expect((await stockOf(p.id, siteA.id))?.on_hand).toBe(0);
  });

  test('an archived part keeps its stock correctable', async () => {
    const p = await part();
    await stocked(p.id, siteA.id, 4);
    await t.db.updateTable('parts').set({ archived_at: NOW }).where('id', '=', p.id).execute();
    const res = await req('POST', `/api/v1/parts/${p.id}/movements`, manager, {
      op_id: newId(),
      site_id: siteA.id,
      movement_type: 'adjust',
      quantity: -4,
      reason: 'Scrapped',
    });
    expect(res.statusCode).toBe(201);
    // …but is not stocked in a new site.
    const other = await req('POST', `/api/v1/parts/${p.id}/movements`, managerB, {
      op_id: newId(),
      site_id: siteB.id,
      movement_type: 'adjust',
      quantity: 1,
      reason: 'Found',
    });
    expect(other.json().error.code).toBe('PART_ARCHIVED');
  });
});

describe('POST /api/v1/work-orders/:id/parts', () => {
  test('the assignee consumes and returns parts in the WO’s site', async () => {
    const p = await part();
    await stocked(p.id, siteA.id, 5);
    const wo = await workOrder();
    const opId = newId();
    const used = await onWo(wo.id, technician, { op_id: opId, part_id: p.id, quantity: 2 });
    expect(used.statusCode).toBe(201);
    expect(used.json().movement).toMatchObject({
      movement_type: 'consume',
      quantity: -2,
      wo_id: wo.id,
      wo_number: wo.number,
      site_id: siteA.id,
    });
    expect(used.json().stock.on_hand).toBe(3);
    // Retried (e.g. a lost answer): not counted twice (INV-03).
    const retry = await onWo(wo.id, technician, { op_id: opId, part_id: p.id, quantity: 2 });
    expect(retry.json().movement.id).toBe(used.json().movement.id);
    expect((await stockOf(p.id, siteA.id))?.on_hand).toBe(3);

    const back = await onWo(wo.id, technician, {
      part_id: p.id,
      movement_type: 'return',
      quantity: 0.5,
    });
    expect(back.statusCode).toBe(201);
    expect(back.json().movement.quantity).toBe(0.5);
    expect(back.json().stock.on_hand).toBe(3.5);

    const tooMuch = await onWo(wo.id, technician, {
      part_id: p.id,
      movement_type: 'return',
      quantity: 2,
    });
    expect(tooMuch.statusCode).toBe(409);
    expect(tooMuch.json().error).toMatchObject({
      code: 'RETURN_EXCEEDS_USE',
      details: { used: 1.5 },
    });

    const audit = await t.db
      .selectFrom('audit_events')
      .select(['action', 'site_id', 'details'])
      .where('entity_id', '=', used.json().movement.id)
      .execute();
    expect(audit).toEqual([
      {
        action: 'stock.consume',
        site_id: siteA.id,
        details: { part_id: p.id, part_code: p.code, quantity: -2, wo_id: wo.id },
      },
    ]);

    const list = await req('GET', `/api/v1/work-orders/${wo.id}/parts`, otherTechnician);
    expect(list.statusCode).toBe(200);
    expect(list.json().items.map((m: { quantity: number }) => m.quantity)).toEqual([-2, 0.5]);
    expect(await ledgerSum(p.id, siteA.id)).toBe(3.5);
  });

  test('consumption cannot take stock below zero; a part not stocked here has none', async () => {
    const p = await part();
    await stocked(p.id, siteA.id, 1);
    const wo = await workOrder();
    const res = await onWo(wo.id, technician, { part_id: p.id, quantity: 1.001 });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({
      code: 'INSUFFICIENT_STOCK',
      details: { on_hand: 1 },
    });
    const notStocked = await part();
    const none = await onWo(wo.id, technician, { part_id: notStocked.id });
    expect(none.json().error.code).toBe('INSUFFICIENT_STOCK');
    // Nothing was written, not even a stock row.
    expect(await stockOf(notStocked.id, siteA.id)).toBeUndefined();
    // Returning what was never used is refused too.
    const back = await onWo(wo.id, technician, { part_id: p.id, movement_type: 'return' });
    expect(back.json().error).toMatchObject({ code: 'RETURN_EXCEEDS_USE', details: { used: 0 } });
  });

  test('an archived part still on hand can be used; one never stocked here cannot', async () => {
    const p = await part();
    await stocked(p.id, siteA.id, 2);
    await t.db.updateTable('parts').set({ archived_at: NOW }).where('id', '=', p.id).execute();
    const wo = await workOrder();
    expect((await onWo(wo.id, technician, { part_id: p.id })).statusCode).toBe(201);
    const woB = await workOrder({ site_id: siteB.id, assignee_id: null });
    const res = await onWo(woB.id, admin, { part_id: p.id });
    expect(res.json().error.code).toBe('PART_ARCHIVED');
  });

  test('execution rules of the WO apply; foreign WOs are not found', async () => {
    const p = await part();
    await stocked(p.id, siteA.id, 10);
    await stocked(p.id, siteB.id, 10);
    const wo = await workOrder();
    expect((await onWo(wo.id, otherTechnician, { part_id: p.id })).statusCode).toBe(403);
    expect((await onWo(wo.id, requester, { part_id: p.id })).statusCode).toBe(403);
    expect((await onWo(wo.id, managerB, { part_id: p.id })).statusCode).toBe(404);
    expect((await onWo(newId(), manager, { part_id: p.id })).statusCode).toBe(404);
    expect((await onWo(wo.id, manager, { part_id: p.id })).statusCode).toBe(201);
    const badPart = await onWo(wo.id, manager, { part_id: newId() });
    expect(badPart.statusCode).toBe(400);
    expect(badPart.json().error.details.issues[0].path).toBe('part_id');
    expect((await onWo(wo.id, manager, { part_id: p.id, quantity: 0 })).statusCode).toBe(400);

    const cancelled = await workOrder({ status: 'cancelled' });
    const closed = await onWo(cancelled.id, manager, { part_id: p.id });
    expect(closed.statusCode).toBe(409);
    expect(closed.json().error.code).toBe('WO_CLOSED');

    // The WO's site decides: site B stock is untouched.
    expect((await stockOf(p.id, siteB.id))?.on_hand).toBe(10);
    expect((await req('GET', `/api/v1/work-orders/${wo.id}/parts`, managerB)).statusCode).toBe(404);
    expect((await req('GET', `/api/v1/work-orders/${wo.id}/parts`, requester)).statusCode).toBe(
      403,
    );
  });

  test('parallel consumption keeps on_hand equal to the sum of the ledger', async () => {
    const p = await part();
    await stocked(p.id, siteA.id, 10);
    const wo = await workOrder();
    const results = await Promise.all(
      Array.from({ length: 16 }, () => onWo(wo.id, technician, { part_id: p.id })),
    );
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes.filter((c) => c === 201)).toHaveLength(10);
    expect(codes.filter((c) => c === 409)).toHaveLength(6);
    expect((await stockOf(p.id, siteA.id))?.on_hand).toBe(0);
    expect(await ledgerSum(p.id, siteA.id)).toBe(0);

    // The same command sent several times at once is written once.
    await req('POST', `/api/v1/parts/${p.id}/movements`, manager, {
      op_id: newId(),
      site_id: siteA.id,
      movement_type: 'receive',
      quantity: 5,
    });
    const opId = newId();
    const same = await Promise.all(
      Array.from({ length: 5 }, () => onWo(wo.id, technician, { op_id: opId, part_id: p.id })),
    );
    expect(same.map((r) => r.statusCode)).toEqual([201, 201, 201, 201, 201]);
    expect(new Set(same.map((r) => r.json().movement.id)).size).toBe(1);
    expect((await stockOf(p.id, siteA.id))?.on_hand).toBe(4);
    expect(await ledgerSum(p.id, siteA.id)).toBe(4);
  });
});

describe('low-stock crossing', () => {
  test('low_since starts when stock reaches the reorder point and clears above it', async () => {
    const p = await part();
    await stocked(p.id, siteA.id, 10, 5);
    expect((await stockOf(p.id, siteA.id))?.low_since).toBeNull();
    const wo = await workOrder();
    const used = await onWo(wo.id, technician, { part_id: p.id, quantity: 5 });
    expect(used.json().stock).toMatchObject({ is_low: true, low_since: NOW.toISOString() });
    await receive(p.id, manager, { quantity: 0.001 });
    expect((await stockOf(p.id, siteA.id))?.low_since).toBeNull();
  });

  test('changing the reorder point starts or ends a crossing', async () => {
    const p = await part();
    await stocked(p.id, siteA.id, 3);
    const row = await stockOf(p.id, siteA.id);
    const res = await t.app.inject({
      method: 'PUT',
      url: `/api/v1/parts/${p.id}/stock/${siteA.id}`,
      headers: manager.headers,
      payload: { version: row?.version, reorder_point: 3 },
    });
    expect(res.json()).toMatchObject({ is_low: true, low_since: NOW.toISOString() });
    const cleared = await t.app.inject({
      method: 'PUT',
      url: `/api/v1/parts/${p.id}/stock/${siteA.id}`,
      headers: manager.headers,
      payload: { version: res.json().version, reorder_point: 2 },
    });
    expect(cleared.json()).toMatchObject({ is_low: false, low_since: null });
  });
});

describe('GET /api/v1/parts/:id/movements', () => {
  test('staff read the ledger of their sites, newest first', async () => {
    const p = await part();
    await stocked(p.id, siteA.id, 3);
    await stocked(p.id, siteB.id, 7);
    const wo = await workOrder();
    await onWo(wo.id, technician, { part_id: p.id });

    const all = await req('GET', `/api/v1/parts/${p.id}/movements`, admin);
    expect(all.json().total).toBe(3);
    expect(all.json().items[0]).toMatchObject({
      movement_type: 'consume',
      user_name: expect.any(String),
    });

    const mine = await req('GET', `/api/v1/parts/${p.id}/movements`, technician);
    expect(mine.statusCode).toBe(200);
    expect(mine.json().items.map((m: { quantity: number }) => m.quantity)).toEqual([-1, 3]);
    expect(mine.json().total).toBe(2);
    const foreign = await req(
      'GET',
      `/api/v1/parts/${p.id}/movements?site_id=${siteB.id}`,
      manager,
    );
    expect(foreign.json()).toEqual({ items: [], total: 0 });
    const onlyB = await req('GET', `/api/v1/parts/${p.id}/movements?site_id=${siteB.id}`, admin);
    expect(onlyB.json().total).toBe(1);
    const paged = await req('GET', `/api/v1/parts/${p.id}/movements?limit=1&offset=1`, admin);
    expect(paged.json().items).toHaveLength(1);
    expect(paged.json().total).toBe(3);

    expect((await req('GET', `/api/v1/parts/${newId()}/movements`, admin)).statusCode).toBe(404);
    expect((await req('GET', `/api/v1/parts/${p.id}/movements`, requester)).statusCode).toBe(403);
  });
});
