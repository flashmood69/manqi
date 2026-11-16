// Low stock (PRD INV-02, INV-04; DECISIONS B-63, B-64): the `inventory.low_stock` job handles
// each crossing once, and the low-stock list shows the stock of the user's sites at or below
// its reorder point.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { lowStockJob } from '../../src/server/jobs/low-stock.ts';
import type { SchedulerLogger } from '../../src/server/jobs/scheduler.ts';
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

let clock = new Date('2026-11-19T08:00:00.000Z');
let t: TestApp;
let siteA: { id: string; code: string };
let siteB: { id: string; code: string };
let unit: { id: string };
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;

beforeAll(async () => {
  t = await createTestApp({ now: () => clock });
  siteA = await insertSite(t.db, { code: 'LA' });
  siteB = await insertSite(t.db, { code: 'LB' });
  unit = await insertLookup(t.db, { category: 'unit', code: 'LPCS' });
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
});
afterAll(() => t.close());

/** Each test starts with every earlier crossing handled. */
beforeEach(async () => {
  await runJob();
});

function advance(minutes: number) {
  clock = new Date(clock.getTime() + minutes * 60_000);
}

async function runJob(): Promise<Array<{ msg: string; obj: Record<string, unknown> }>> {
  const lines: Array<{ msg: string; obj: Record<string, unknown> }> = [];
  const at = (obj: object, msg: string) => {
    lines.push({ obj: obj as Record<string, unknown>, msg });
  };
  const log: SchedulerLogger = { debug: at, info: at, warn: at, error: at };
  await lowStockJob.run({ db: t.db, now: clock, log });
  return lines;
}

async function stockRow(id: string) {
  return t.db.selectFrom('part_stock').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
}

function move(path: string, who: SignedIn, payload: Record<string, unknown>) {
  return t.app.inject({
    method: 'POST',
    url: path,
    headers: who.headers,
    payload: { op_id: newId(), ...payload },
  });
}

describe('inventory.low_stock job', () => {
  test('runs every 15 minutes', () => {
    expect(lowStockJob).toMatchObject({ name: 'inventory.low_stock', intervalMs: 15 * 60_000 });
  });

  test('handles each crossing once; recovering and dropping again is a new crossing', async () => {
    const part = await insertPart(t.db, { unit_id: unit.id });
    const stock = await insertPartStock(t.db, {
      part_id: part.id,
      site_id: siteA.id,
      reorder_point: 5,
    });
    const receive = (quantity: number) =>
      move(`/api/v1/parts/${part.id}/movements`, manager, {
        site_id: siteA.id,
        movement_type: 'receive',
        quantity,
      });
    const wo = await insertWorkOrder(t.db, { site_id: siteA.id });
    const consume = (quantity: number) =>
      move(`/api/v1/work-orders/${wo.id}/parts`, manager, {
        part_id: part.id,
        movement_type: 'consume',
        quantity,
      });

    expect((await receive(3)).statusCode).toBe(201);
    const first = await stockRow(stock.id);
    expect(first.low_since).toEqual(clock);
    expect(first.notified_low_since).toBeNull();

    advance(15);
    expect(await runJob()).toEqual([
      { obj: { crossings: 1 }, msg: 'New low-stock crossings handled' },
    ]);
    expect((await stockRow(stock.id)).notified_low_since).toEqual(first.low_since);

    // Still low (lower still): the same crossing, nothing new.
    await consume(1);
    advance(15);
    expect(await runJob()).toEqual([]);

    // Back above the reorder point, then low again: a new crossing.
    await receive(10);
    expect((await stockRow(stock.id)).low_since).toBeNull();
    advance(5);
    await consume(8);
    const second = await stockRow(stock.id);
    expect(second.low_since).toEqual(clock);
    advance(15);
    expect(await runJob()).toHaveLength(1);
    expect((await stockRow(stock.id)).notified_low_since).toEqual(second.low_since);
    expect(await runJob()).toEqual([]);
  });

  test('a recovery between two runs is not reported', async () => {
    const part = await insertPart(t.db, { unit_id: unit.id });
    await insertPartStock(t.db, { part_id: part.id, site_id: siteA.id, on_hand: 0 });
    const stocked = await t.db
      .selectFrom('part_stock')
      .select(['id', 'version'])
      .where('part_id', '=', part.id)
      .executeTakeFirstOrThrow();
    await t.app.inject({
      method: 'PUT',
      url: `/api/v1/parts/${part.id}/stock/${siteA.id}`,
      headers: manager.headers,
      payload: { version: stocked.version, reorder_point: 1 },
    });
    expect((await stockRow(stocked.id)).low_since).toEqual(clock);
    await move(`/api/v1/parts/${part.id}/movements`, manager, {
      site_id: siteA.id,
      movement_type: 'receive',
      quantity: 2,
    });
    expect(await runJob()).toEqual([]);
  });

  test('archived parts and sites are skipped until they are active again', async () => {
    const archivedPart = await insertPart(t.db, { unit_id: unit.id, archived_at: clock });
    const closedSite = await insertSite(t.db, { archived_at: clock });
    const activePart = await insertPart(t.db, { unit_id: unit.id });
    const low = { reorder_point: 1, on_hand: 0, low_since: clock };
    const a = await insertPartStock(t.db, { part_id: archivedPart.id, site_id: siteA.id, ...low });
    const b = await insertPartStock(t.db, {
      part_id: activePart.id,
      site_id: closedSite.id,
      ...low,
    });
    expect(await runJob()).toEqual([]);
    await t.db
      .updateTable('parts')
      .set({ archived_at: null })
      .where('id', '=', archivedPart.id)
      .execute();
    expect(await runJob()).toEqual([
      { obj: { crossings: 1 }, msg: 'New low-stock crossings handled' },
    ]);
    expect((await stockRow(a.id)).notified_low_since).toEqual(clock);
    expect((await stockRow(b.id)).notified_low_since).toBeNull();
  });
});

describe('GET /api/v1/parts/low-stock', () => {
  test('staff see low stock of their sites, by site and part code', async () => {
    const bearing = await insertPart(t.db, { unit_id: unit.id, code: 'LOW-BEARING' });
    const seal = await insertPart(t.db, { unit_id: unit.id, code: 'LOW-SEAL' });
    const old = await insertPart(t.db, { unit_id: unit.id, code: 'LOW-OLD', archived_at: clock });
    const ok = await insertPart(t.db, { unit_id: unit.id, code: 'LOW-OK' });
    const low = { reorder_point: 5, on_hand: 2, low_since: clock };
    await insertPartStock(t.db, { part_id: seal.id, site_id: siteA.id, ...low });
    await insertPartStock(t.db, { part_id: bearing.id, site_id: siteA.id, ...low });
    await insertPartStock(t.db, { part_id: bearing.id, site_id: siteB.id, ...low });
    await insertPartStock(t.db, { part_id: old.id, site_id: siteA.id, ...low });
    await insertPartStock(t.db, { part_id: ok.id, site_id: siteA.id, reorder_point: 1 });

    const mine = await t.app.inject({
      method: 'GET',
      url: '/api/v1/parts/low-stock',
      headers: technician.headers,
    });
    expect(mine.statusCode).toBe(200);
    const items = mine
      .json()
      .items.filter((i: { code: string }) => i.code.startsWith('LOW-'))
      .map((i: { code: string; stock: { site_code: string } }) => `${i.stock.site_code} ${i.code}`);
    expect(items).toEqual(['LA LOW-BEARING', 'LA LOW-SEAL']);
    expect(mine.json().items[0]).toMatchObject({
      unit_code: 'LPCS',
      stock: { on_hand: 2, reorder_point: 5, is_low: true, low_since: clock.toISOString() },
    });

    const all = await t.app.inject({
      method: 'GET',
      url: `/api/v1/parts/low-stock?site_id=${siteB.id}`,
      headers: admin.headers,
    });
    expect(all.json().items.map((i: { code: string }) => i.code)).toEqual(['LOW-BEARING']);
    const foreign = await t.app.inject({
      method: 'GET',
      url: `/api/v1/parts/low-stock?site_id=${siteB.id}`,
      headers: manager.headers,
    });
    expect(foreign.json()).toEqual({ items: [], total: 0 });
    const paged = await t.app.inject({
      method: 'GET',
      url: '/api/v1/parts/low-stock?limit=1',
      headers: manager.headers,
    });
    expect(paged.json().items).toHaveLength(1);
    expect(paged.json().total).toBeGreaterThanOrEqual(2);

    for (const [who, status] of [
      [requester, 403],
      [null, 401],
    ] as const) {
      const res = await t.app.inject({
        method: 'GET',
        url: '/api/v1/parts/low-stock',
        headers: who ? who.headers : SAME_ORIGIN,
      });
      expect(res.statusCode).toBe(status);
    }
    const bad = await t.app.inject({
      method: 'GET',
      url: '/api/v1/parts/low-stock?site_id=x',
      headers: manager.headers,
    });
    expect(bad.statusCode).toBe(400);
  });
});
