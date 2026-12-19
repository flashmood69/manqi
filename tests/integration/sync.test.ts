// Offline sync, server side (M11, ARCHITECTURE §10, PRD MOB-02, MOB-03, NFR-02, NFR-03,
// DECISIONS B-06, B-81): the work package of GET /sync/pull and the ordered ops of
// POST /sync/push with their per-op results.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { pushOps } from '../../src/server/modules/sync/push.ts';
import { newId } from '../../src/shared/ids.ts';
import type { SyncOp, SyncPull, SyncPushResponse } from '../../src/shared/schemas/sync.ts';
import type { WoStatus } from '../../src/shared/schemas/work-orders.ts';
import {
  insertAsset,
  insertAssetPart,
  insertChecklistItem,
  insertFile,
  insertLookup,
  insertPart,
  insertPartStock,
  insertSite,
  insertStockMovement,
  insertWoEvent,
  insertWorkOrder,
} from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-18T12:00:00.000Z');

let t: TestApp;
let siteA: { id: string };
let siteB: { id: string };
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let otherTechnician: SignedIn;
let requester: SignedIn;
let unit: { id: string };
let codes: { problem: string; cause: string; remedy: string };

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db, { code: 'SYNC-A' });
  siteB = await insertSite(t.db, { code: 'SYNC-B' });
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id], { name: 'Tess Tech' });
  otherTechnician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
  unit = await insertLookup(t.db, { category: 'unit', code: 'PCS' });
  codes = {
    problem: (await insertLookup(t.db, { category: 'failure_problem' })).id,
    cause: (await insertLookup(t.db, { category: 'failure_cause' })).id,
    remedy: (await insertLookup(t.db, { category: 'failure_remedy' })).id,
  };
});
afterAll(() => t.close());

function workOrder(status: WoStatus = 'open', overrides: Record<string, unknown> = {}) {
  return insertWorkOrder(t.db, {
    site_id: siteA.id,
    status,
    hold_reason: status === 'on_hold' ? 'parts' : null,
    assignee_id: technician.user.id,
    ...overrides,
  });
}

function pull(who: SignedIn) {
  return t.app.inject({ method: 'GET', url: '/api/v1/sync/pull', headers: who.headers });
}

function push(who: SignedIn | null, ops: unknown[]) {
  return t.app.inject({
    method: 'POST',
    url: '/api/v1/sync/push',
    headers: who ? who.headers : SAME_ORIGIN,
    payload: { user_id: who?.user.id ?? newId(), ops },
  });
}

async function pushOk(who: SignedIn, ops: unknown[]): Promise<SyncPushResponse> {
  const res = await push(who, ops);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

let minute = 0;
/** An op recorded on the device, one minute after the previous one (from 08:00 today). */
function op(
  type: SyncOp['type'],
  woId: string | null,
  payload: Record<string, unknown> = {},
  createdAt?: string,
): SyncOp {
  minute += 1;
  return {
    op_id: newId(),
    type,
    wo_id: woId,
    payload,
    created_at: createdAt ?? new Date(Date.UTC(2026, 10, 18, 8, minute)).toISOString(),
  };
}

function results(body: SyncPushResponse) {
  return body.results.map((r) => r.result);
}

async function rows(table: 'wo_events' | 'audit_events' | 'notifications' | 'sync_ops') {
  return (
    await t.db
      .selectFrom(table)
      .select(t.db.fn.countAll<number>().as('n'))
      .executeTakeFirstOrThrow()
  ).n;
}

describe('GET /sync/pull', () => {
  test('the technician’s unfinished assigned work with everything the screens need', async () => {
    const hall = await insertAsset(t.db, {
      site_id: siteA.id,
      kind: 'location',
      code: 'SYNC-HALL',
    });
    const pump = await insertAsset(t.db, {
      site_id: siteA.id,
      parent_id: hall.id,
      code: 'SYNC-PUMP',
    });
    const mine = await workOrder('in_progress', { asset_id: pump.id });
    const held = await workOrder('on_hold');
    const done = await workOrder('completed', { asset_id: pump.id });
    const others = await workOrder('open', { assignee_id: otherTechnician.user.id });
    const step = await insertChecklistItem(t.db, { wo_id: mine.id, label: 'Check the seal' });
    const note = await insertWoEvent(t.db, { wo_id: mine.id, user_id: technician.user.id });
    const part = await insertPart(t.db, { unit_id: unit.id, code: 'SYNC-SEAL' });
    await insertPartStock(t.db, { part_id: part.id, site_id: siteA.id, on_hand: 4 });
    await insertPartStock(t.db, { part_id: part.id, site_id: siteB.id, on_hand: 9 });
    await insertAssetPart(t.db, { asset_id: pump.id, part_id: part.id });
    const used = await insertStockMovement(t.db, {
      part_id: part.id,
      site_id: siteA.id,
      user_id: technician.user.id,
      movement_type: 'consume',
      quantity: -1,
      wo_id: mine.id,
    });
    const archived = await insertLookup(t.db, { category: 'labor_category', archived_at: NOW });

    const res = await pull(technician);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body: SyncPull = res.json();
    expect(body.server_time).toBe(NOW.toISOString());
    expect(body.user.id).toBe(technician.user.id);
    expect(body.sites.map((s) => s.id)).toEqual([siteA.id]);
    expect(body.settings.completion.require_labor).toBe(true);

    const woIds = body.work_orders.map((w) => w.id);
    expect(woIds).toContain(mine.id);
    expect(woIds).toContain(held.id);
    expect(woIds).not.toContain(done.id);
    expect(woIds).not.toContain(others.id);
    expect(body.work_orders.find((w) => w.id === mine.id)?.asset_code).toBe('SYNC-PUMP');

    expect(body.checklist_items.map((c) => c.id)).toEqual([step.id]);
    expect(body.events.map((e) => e.id)).toEqual([note.id]);
    expect(body.part_movements.map((m) => m.id)).toEqual([used.id]);

    const asset = body.assets.find((a) => a.id === pump.id);
    expect(asset?.ancestors.map((a) => a.code)).toEqual(['SYNC-HALL']);
    expect(asset?.recent_work_orders.map((w) => w.id)).toEqual([done.id, mine.id]);
    expect(body.asset_parts).toEqual([
      expect.objectContaining({ asset_id: pump.id, part_id: part.id }),
    ]);

    const seal = body.parts.find((p) => p.id === part.id);
    expect(seal?.stock.map((s) => s.site_id)).toEqual([siteA.id]);
    expect(body.lookups.map((l) => l.id)).toContain(unit.id);
    expect(body.lookups.map((l) => l.id)).not.toContain(archived.id);
  });

  test('the package holds exactly what the online routes answer for each work order and asset', async () => {
    // Read all at once since M16 (B-105): the answer must stay what the screens show.
    const plant = await insertAsset(t.db, {
      site_id: siteA.id,
      kind: 'location',
      code: 'EQ-PLANT',
    });
    const line = await insertAsset(t.db, {
      site_id: siteA.id,
      kind: 'location',
      parent_id: plant.id,
      code: 'EQ-LINE',
    });
    const fan = await insertAsset(t.db, { site_id: siteA.id, parent_id: line.id, code: 'EQ-FAN' });
    const belt = await insertAsset(t.db, { site_id: siteA.id, code: 'EQ-BELT' });
    const partA = await insertPart(t.db, { unit_id: unit.id, code: 'EQ-B' });
    const partB = await insertPart(t.db, { unit_id: unit.id, code: 'EQ-A' });
    await insertPartStock(t.db, { part_id: partA.id, site_id: siteA.id, on_hand: 2 });
    await insertAssetPart(t.db, { asset_id: fan.id, part_id: partA.id });
    await insertAssetPart(t.db, { asset_id: fan.id, part_id: partB.id });
    await insertAssetPart(t.db, { asset_id: belt.id, part_id: partA.id });
    // More closed work on the fan than a package carries (5), and work of other people.
    for (let i = 0; i < 7; i += 1) {
      await workOrder('verified', { asset_id: fan.id, assignee_id: otherTechnician.user.id });
    }
    const first = await workOrder('open', { asset_id: belt.id });
    const second = await workOrder('in_progress', { asset_id: fan.id });
    const third = await workOrder('on_hold', { asset_id: fan.id });
    for (const wo of [second, first, third]) {
      const steps = [
        await insertChecklistItem(t.db, { wo_id: wo.id, label: 'Step two', sort_order: 2 }),
        await insertChecklistItem(t.db, { wo_id: wo.id, label: 'Step one', sort_order: 1 }),
      ];
      for (const [k, result] of (['not_ok', 'ok'] as const).entries()) {
        await insertWoEvent(t.db, {
          wo_id: wo.id,
          user_id: technician.user.id,
          event_type: 'checklist_result',
          body: null,
          checklist_item_id: steps[0]?.id,
          result,
          occurred_at: new Date(NOW.getTime() - 60_000 + k * 1_000),
        });
      }
      await insertWoEvent(t.db, { wo_id: wo.id, user_id: technician.user.id });
      await insertStockMovement(t.db, {
        part_id: partA.id,
        site_id: siteA.id,
        user_id: technician.user.id,
        movement_type: 'consume',
        quantity: -1,
        wo_id: wo.id,
      });
    }

    const body: SyncPull = (await pull(technician)).json();
    const get = async (url: string) => {
      const res = await t.app.inject({
        method: 'GET',
        url: `/api/v1${url}`,
        headers: technician.headers,
      });
      expect(res.statusCode, res.body).toBe(200);
      return res.json();
    };
    const checklists = [];
    const events = [];
    const movements = [];
    for (const wo of body.work_orders) {
      checklists.push(...(await get(`/work-orders/${wo.id}/checklist`)));
      events.push(...(await get(`/work-orders/${wo.id}/events`)));
      movements.push(...(await get(`/work-orders/${wo.id}/parts`)).items);
    }
    expect(body.work_orders.map((w) => w.id)).toEqual(
      expect.arrayContaining([first.id, second.id, third.id]),
    );
    expect(body.checklist_items).toEqual(checklists);
    expect(body.events).toEqual(events);
    expect(body.part_movements).toEqual(movements);

    const assetIds = [
      ...new Set(body.work_orders.flatMap((w) => (w.asset_id ? [w.asset_id] : []))),
    ];
    expect(body.assets.map((a) => a.id)).toEqual(assetIds);
    const assetParts = [];
    for (const asset of body.assets) {
      const recent = await get(`/work-orders?asset_id=${asset.id}&sort=-number&limit=5`);
      expect(asset).toEqual({
        ...(await get(`/assets/${asset.id}`)),
        recent_work_orders: recent.items,
      });
      const parts = (await get(`/assets/${asset.id}/parts`)).items;
      assetParts.push(...parts.map((p: object) => ({ ...p, asset_id: asset.id })));
    }
    expect(body.assets.find((a) => a.id === fan.id)?.recent_work_orders).toHaveLength(5);
    expect(body.assets.find((a) => a.id === fan.id)?.ancestors.map((a) => a.code)).toEqual([
      'EQ-PLANT',
      'EQ-LINE',
    ]);
    expect(body.asset_parts).toEqual(assetParts);
  });

  test('another site’s work never travels, even when assigned to the user', async () => {
    const foreign = await insertWorkOrder(t.db, {
      site_id: siteB.id,
      assignee_id: technician.user.id,
    });
    const body: SyncPull = (await pull(technician)).json();
    expect(body.work_orders.map((w) => w.id)).not.toContain(foreign.id);
    expect(JSON.stringify(body)).not.toContain(siteB.id);
  });

  test('requesters cannot pull; admins and managers get their (empty) assigned work', async () => {
    const res = await pull(requester);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('FORBIDDEN');
    for (const who of [admin, manager]) {
      const ok = await pull(who);
      expect(ok.statusCode, ok.body).toBe(200);
      expect(ok.json().work_orders).toEqual([]);
    }
  });
});

describe('POST /sync/push', () => {
  test('applies every command type in order through the online services, with their audit', async () => {
    const wo = await workOrder('open');
    const step = await insertChecklistItem(t.db, { wo_id: wo.id, is_required: true });
    const part = await insertPart(t.db, { unit_id: unit.id });
    await insertPartStock(t.db, { part_id: part.id, site_id: siteA.id, on_hand: 5 });
    const photo = await insertFile(t.db, { uploaded_by: technician.user.id });
    const audits = await rows('audit_events');

    const ops = [
      op('start', wo.id),
      op('add_note', wo.id, { body: 'Found a worn seal.' }),
      op('log_labor', wo.id, { minutes: 45 }),
      op('set_checklist_result', wo.id, { item_id: step.id, result: 'ok' }),
      op('consume_part', wo.id, { part_id: part.id, quantity: 2 }),
      op('attach_photo', wo.id, { file_id: photo.id }),
      op('hold', wo.id, { hold_reason: 'parts' }),
      op('resume', wo.id),
      op('complete', wo.id, {
        failure_problem_id: codes.problem,
        failure_cause_id: codes.cause,
        failure_remedy_id: codes.remedy,
      }),
      op('create_request', null, { site_id: siteA.id, description: 'Leak at the next pump.' }),
    ];
    const body = await pushOk(technician, ops);
    expect(body.results).toEqual(ops.map((o) => ({ op_id: o.op_id, result: 'applied' })));

    const after = await t.db
      .selectFrom('work_orders')
      .selectAll()
      .where('id', '=', wo.id)
      .executeTakeFirstOrThrow();
    expect(after.status).toBe('completed');
    expect(after.failure_cause_id).toBe(codes.cause);

    // Each entry happened when the device recorded it, not when it was synced.
    const events = await t.db
      .selectFrom('wo_events')
      .select(['op_id', 'occurred_at', 'user_id'])
      .where('wo_id', '=', wo.id)
      .execute();
    for (const o of ops.filter((o) => o.type !== 'consume_part' && o.type !== 'create_request')) {
      const event = events.find((e) => e.op_id === o.op_id);
      expect(event?.occurred_at, o.type).toEqual(new Date(o.created_at));
      expect(event?.user_id).toBe(technician.user.id);
    }
    const movement = await t.db
      .selectFrom('stock_movements')
      .selectAll()
      .where('op_id', '=', ops[4]?.op_id as string)
      .executeTakeFirstOrThrow();
    expect(movement).toMatchObject({ movement_type: 'consume', quantity: -2 });
    expect(movement.occurred_at).toEqual(new Date(ops[4]?.created_at as string));
    const request = await t.db
      .selectFrom('work_requests')
      .selectAll()
      .where('op_id', '=', ops[9]?.op_id as string)
      .executeTakeFirstOrThrow();
    expect(request).toMatchObject({ source: 'app', requested_by: technician.user.id });

    const actions = (
      await t.db
        .selectFrom('audit_events')
        .select('action')
        .where('actor_id', '=', technician.user.id)
        .orderBy('id')
        .execute()
    ).map((a) => a.action);
    expect(actions.slice(-10)).toEqual([
      'work_order.transition',
      'work_order.note',
      'work_order.labor',
      'work_order.checklist_result',
      'stock.consume',
      'work_order.photo',
      'work_order.transition',
      'work_order.transition',
      'work_order.transition',
      'work_request.create',
    ]);
    expect(Number(await rows('audit_events')) - Number(audits)).toBe(10);

    const stored = await t.db
      .selectFrom('sync_ops')
      .selectAll()
      .where(
        'op_id',
        'in',
        ops.map((o) => o.op_id),
      )
      .execute();
    expect(stored).toHaveLength(10);
    expect(stored.every((s) => s.result === 'applied' && s.user_id === technician.user.id)).toBe(
      true,
    );
  });

  test('a repeated push answers duplicate and records nothing again', async () => {
    const wo = await workOrder('in_progress');
    const ops = [op('add_note', wo.id, { body: 'Once.' }), op('log_labor', wo.id, { minutes: 10 })];
    expect(results(await pushOk(technician, ops))).toEqual(['applied', 'applied']);
    const counts = [await rows('wo_events'), await rows('audit_events'), await rows('sync_ops')];
    expect(results(await pushOk(technician, ops))).toEqual(['duplicate', 'duplicate']);
    expect([await rows('wo_events'), await rows('audit_events'), await rows('sync_ops')]).toEqual(
      counts,
    );
  });

  test('an op already done online (lost answer) is applied once, not twice', async () => {
    const wo = await workOrder('in_progress');
    const note = op('add_note', wo.id, { body: 'Sent online first.' });
    const online = await t.app.inject({
      method: 'POST',
      url: `/api/v1/work-orders/${wo.id}/notes`,
      headers: technician.headers,
      payload: { op_id: note.op_id, body: 'Sent online first.' },
    });
    expect(online.statusCode, online.body).toBe(201);
    expect(results(await pushOk(technician, [note]))).toEqual(['applied']);
    const notes = await t.db
      .selectFrom('wo_events')
      .select('id')
      .where('op_id', '=', note.op_id)
      .execute();
    expect(notes).toHaveLength(1);
  });

  test('device times are kept between the work order’s latest entry and the server’s time', async () => {
    const wo = await workOrder('in_progress');
    const latest = new Date('2026-11-18T09:30:00.000Z');
    await insertWoEvent(t.db, { wo_id: wo.id, user_id: manager.user.id, occurred_at: latest });
    const early = op('add_note', wo.id, { body: 'Slow clock.' }, '2026-11-18T07:00:00.000Z');
    const ahead = op('add_note', wo.id, { body: 'Fast clock.' }, '2026-11-18T15:00:00+02:00');
    expect(results(await pushOk(technician, [early, ahead]))).toEqual(['applied', 'applied']);
    const at = async (opId: string) =>
      (
        await t.db
          .selectFrom('wo_events')
          .select('occurred_at')
          .where('op_id', '=', opId)
          .executeTakeFirstOrThrow()
      ).occurred_at;
    expect(await at(early.op_id)).toEqual(latest);
    expect(await at(ahead.op_id)).toEqual(NOW);
  });

  test('WO cancelled by a manager while the technician was offline: rejected and visible', async () => {
    const wo = await workOrder('in_progress');
    const cancel = await t.app.inject({
      method: 'POST',
      url: `/api/v1/work-orders/${wo.id}/transition`,
      headers: manager.headers,
      payload: { op_id: newId(), transition: 'cancel', reason: 'Asset replaced.' },
    });
    expect(cancel.statusCode, cancel.body).toBe(200);
    const notesBefore = await rows('notifications');

    const ops = [op('add_note', wo.id, { body: 'Replaced the gasket.' }), op('complete', wo.id)];
    const first = await pushOk(technician, ops);
    expect(first.results).toEqual([
      expect.objectContaining({
        op_id: ops[0]?.op_id,
        result: 'rejected',
        error: expect.objectContaining({ code: 'WO_CLOSED' }),
        work_order: expect.objectContaining({ id: wo.id, status: 'cancelled' }),
      }),
      expect.objectContaining({
        op_id: ops[1]?.op_id,
        result: 'rejected',
        error: expect.objectContaining({ code: 'WO_INVALID_TRANSITION' }),
      }),
    ]);

    // One in-app notification per rejected op, to the technician (B-11).
    const notified = await t.db
      .selectFrom('notifications')
      .selectAll()
      .where('user_id', '=', technician.user.id)
      .where('kind', '=', 'sync_rejected')
      .where('entity_id', '=', wo.id)
      .execute();
    expect(notified).toHaveLength(2);
    expect(notified[0]?.params).toMatchObject({ number: expect.stringMatching(/^WO-/) });
    expect(Number(await rows('notifications')) - Number(notesBefore)).toBe(2);

    // Pushed again (lost answer): the same rejection, not re-run, no second notification.
    const again = await pushOk(technician, ops);
    expect(again).toEqual(first);
    expect(Number(await rows('notifications')) - Number(notesBefore)).toBe(2);
    const stored = await t.db
      .selectFrom('sync_ops')
      .selectAll()
      .where('op_id', '=', ops[0]?.op_id as string)
      .executeTakeFirstOrThrow();
    expect(stored).toMatchObject({ result: 'rejected', wo_id: wo.id });
    expect(stored.error).toMatchObject({ code: 'WO_CLOSED' });
  });

  test('ops are independent and in order: a complete before its labor is rejected', async () => {
    const wo = await workOrder('in_progress', { kind: 'preventive' });
    const ops = [
      op('complete', wo.id),
      op('log_labor', wo.id, { minutes: 30 }),
      op('complete', wo.id),
    ];
    const body = await pushOk(technician, ops);
    expect(results(body)).toEqual(['rejected', 'applied', 'applied']);
    expect(body.results[0]).toMatchObject({ error: { code: 'WO_COMPLETION_INCOMPLETE' } });
  });

  test('an invalid payload is rejected with the online route’s validation', async () => {
    const wo = await workOrder('in_progress');
    const body = await pushOk(technician, [
      op('add_note', wo.id, { body: '' }),
      op('set_checklist_result', wo.id, { result: 'ok' }),
      op('log_labor', wo.id, { minutes: 5, extra: true }),
    ]);
    expect(results(body)).toEqual(['rejected', 'rejected', 'rejected']);
    const paths = body.results.map((r) =>
      r.result === 'rejected'
        ? (r.error.details.issues as { path: string }[]).map((i) => i.path)
        : [],
    );
    expect(paths).toEqual([['payload.body'], ['payload.item_id'], ['payload']]);
    for (const r of body.results) expect(r).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
  });

  test('permission denial and foreign sites are rejected per op', async () => {
    const others = await workOrder('in_progress', { assignee_id: otherTechnician.user.id });
    const foreign = await insertWorkOrder(t.db, { site_id: siteB.id, status: 'in_progress' });
    const notesBefore = await rows('notifications');
    const body = await pushOk(technician, [
      op('add_note', others.id, { body: 'Not mine.' }),
      op('add_note', foreign.id, { body: 'Not my site.' }),
      op('create_request', null, { site_id: siteB.id, description: 'Elsewhere.' }),
    ]);
    expect(body.results).toEqual([
      expect.objectContaining({
        result: 'rejected',
        error: expect.objectContaining({ code: 'FORBIDDEN' }),
        work_order: expect.objectContaining({ id: others.id }),
      }),
      expect.objectContaining({
        result: 'rejected',
        error: expect.objectContaining({ code: 'NOT_FOUND' }),
        work_order: null,
      }),
      expect.objectContaining({ result: 'rejected', work_order: null }),
    ]);
    // Only the work order the user can still open is notified.
    expect(Number(await rows('notifications')) - Number(notesBefore)).toBe(1);
    expect(JSON.stringify(body)).not.toContain(siteB.id);
  });

  test('another user’s op id is rejected and leaves their op alone', async () => {
    const wo = await workOrder('in_progress', { assignee_id: otherTechnician.user.id });
    const theirs = op('add_note', wo.id, { body: 'Theirs.' });
    expect(results(await pushOk(otherTechnician, [theirs]))).toEqual(['applied']);
    const body = await pushOk(technician, [theirs]);
    expect(body.results[0]).toMatchObject({
      result: 'rejected',
      error: { code: 'VALIDATION_FAILED', details: { issues: [{ path: 'op_id' }] } },
    });
    const stored = await t.db
      .selectFrom('sync_ops')
      .selectAll()
      .where('op_id', '=', theirs.op_id)
      .executeTakeFirstOrThrow();
    expect(stored).toMatchObject({ user_id: otherTechnician.user.id, result: 'applied' });
  });

  test('a malformed outbox is refused as a whole; requesters and signed-out users cannot push', async () => {
    const wo = await workOrder('in_progress');
    const before = await rows('sync_ops');
    const bad = await push(technician, [
      op('add_note', wo.id, { body: 'ok' }),
      op('add_note', null),
    ]);
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('VALIDATION_FAILED');
    expect(await rows('sync_ops')).toBe(before);

    const denied = await push(requester, [
      op('create_request', null, { site_id: siteA.id, description: 'x' }),
    ]);
    expect(denied.statusCode).toBe(403);
    expect((await push(null, [op('start', wo.id)])).statusCode).toBe(401);
  });

  test('a server failure stops the push; the remaining ops stay unprocessed', async () => {
    const wo = await workOrder('in_progress');
    // An admin that is not in the users table: the note's insert fails on its foreign key,
    // which is not a rejection of the op.
    const ghost = {
      id: newId(),
      role: 'admin' as const,
      site_ids: [],
      email: 'g@example.test',
      name: 'Ghost',
      is_password_temporary: false,
    };
    const logged: string[] = [];
    const ops = [
      op('add_note', wo.id, { body: 'Fails.' }),
      op('add_note', wo.id, { body: 'Waits.' }),
    ];
    const body = await pushOps({ db: t.db, now: NOW, user: ghost }, ops, (fields) => {
      logged.push(String(fields.op_id));
    });
    expect(body.results).toEqual([]);
    expect(logged).toEqual([ops[0]?.op_id]);
    const stored = await t.db
      .selectFrom('sync_ops')
      .select('op_id')
      .where(
        'op_id',
        'in',
        ops.map((o) => o.op_id),
      )
      .execute();
    expect(stored).toEqual([]);
  });
});

describe('whose changes (B-86)', () => {
  test('changes of another user are refused under this session and nothing is recorded', async () => {
    const wo = await workOrder('in_progress');
    const before = [await rows('sync_ops'), await rows('wo_events')];
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/sync/push',
      headers: technician.headers,
      payload: {
        user_id: otherTechnician.user.id,
        ops: [op('add_note', wo.id, { body: 'Made by the other technician.' })],
      },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toMatchObject({
      code: 'FORBIDDEN',
      details: { reason: 'user_changed' },
    });
    expect([await rows('sync_ops'), await rows('wo_events')]).toEqual(before);
  });
});
