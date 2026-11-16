import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import type { WoStatus } from '../../src/shared/schemas/work-orders.ts';
import { insertChecklistItem, insertSite, insertWorkOrder } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-15T09:00:00.000Z');

let t: TestApp;
let siteA: { id: string };
let siteB: { id: string };
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let otherTechnician: SignedIn;
let requester: SignedIn;
let managerB: SignedIn;

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db);
  siteB = await insertSite(t.db);
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id], { name: 'Mia Manager' });
  technician = await signedIn(t.db, 'technician', [siteA.id], { name: 'Tom Tech' });
  otherTechnician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
});
afterAll(() => t.close());

function workOrder(status: WoStatus = 'open') {
  return insertWorkOrder(t.db, {
    site_id: siteA.id,
    status,
    hold_reason: status === 'on_hold' ? 'parts' : null,
    assignee_id: technician.user.id,
  });
}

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

function addItem(woId: string, who: SignedIn, body: Record<string, unknown> = {}) {
  return req('POST', `/api/v1/work-orders/${woId}/checklist`, who, {
    op_id: newId(),
    label: 'Check the seal',
    ...body,
  });
}

async function auditActions(woId: string): Promise<string[]> {
  const rows = await t.db
    .selectFrom('audit_events')
    .select('action')
    .where('entity_id', '=', woId)
    .orderBy('occurred_at')
    .orderBy('id')
    .execute();
  return rows.map((r) => r.action);
}

describe('checklist', () => {
  test('a manager adds steps in order; op_id retry; listed in order; audited', async () => {
    const wo = await workOrder();
    const opId = newId();
    const body = { op_id: opId, label: ' Isolate the pump ', is_required: true };
    const first = await req('POST', `/api/v1/work-orders/${wo.id}/checklist`, manager, body);
    expect(first.statusCode).toBe(201);
    expect(first.json()).toEqual({
      id: expect.any(String),
      wo_id: wo.id,
      sort_order: 1,
      label: 'Isolate the pump',
      is_required: true,
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
      result: null,
      value: null,
      result_by_name: null,
      result_at: null,
    });
    const retry = await req('POST', `/api/v1/work-orders/${wo.id}/checklist`, manager, body);
    expect(retry.statusCode).toBe(201);
    expect(retry.json()).toEqual(first.json());

    const second = (await addItem(wo.id, admin, { label: 'Replace the seal' })).json();
    expect(second).toMatchObject({ sort_order: 2, is_required: false });

    const list = await req('GET', `/api/v1/work-orders/${wo.id}/checklist`, technician);
    expect(list.statusCode).toBe(200);
    expect(list.json().map((i: { label: string }) => i.label)).toEqual([
      'Isolate the pump',
      'Replace the seal',
    ]);
    expect(await auditActions(wo.id)).toEqual([
      'work_order.checklist_add',
      'work_order.checklist_add',
    ]);
  });

  test('an op_id already used for another WO is refused', async () => {
    const first = await workOrder();
    const second = await workOrder();
    const opId = newId();
    expect((await addItem(first.id, manager, { op_id: opId })).statusCode).toBe(201);
    const res = await addItem(second.id, manager, { op_id: opId });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.details.issues).toEqual([
      { path: 'op_id', message: 'was already used for another work order' },
    ]);
  });

  test('a manager renames a step and marks it required; audited with changes', async () => {
    const wo = await workOrder();
    const item = (await addItem(wo.id, manager)).json();
    const res = await req('PATCH', `/api/v1/work-orders/${wo.id}/checklist/${item.id}`, manager, {
      label: 'Check the seal for wear',
      is_required: true,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ label: 'Check the seal for wear', is_required: true });
    const audit = await t.db
      .selectFrom('audit_events')
      .select('details')
      .where('entity_id', '=', wo.id)
      .where('action', '=', 'work_order.checklist_update')
      .executeTakeFirstOrThrow();
    expect(audit.details).toEqual({
      item_id: item.id,
      changes: {
        label: { from: 'Check the seal', to: 'Check the seal for wear' },
        is_required: { from: false, to: true },
      },
    });

    // Changing nothing writes nothing.
    const same = await req('PATCH', `/api/v1/work-orders/${wo.id}/checklist/${item.id}`, manager, {
      is_required: true,
    });
    expect(same.statusCode).toBe(200);
    expect((await auditActions(wo.id)).filter((a) => a.endsWith('update'))).toHaveLength(1);

    // An item of another WO is not found through this WO.
    const other = await workOrder();
    const res404 = await req(
      'PATCH',
      `/api/v1/work-orders/${other.id}/checklist/${item.id}`,
      manager,
      { is_required: false },
    );
    expect(res404.statusCode).toBe(404);
    expect(
      (await req('PATCH', `/api/v1/work-orders/${wo.id}/checklist/${item.id}`, manager, {}))
        .statusCode,
    ).toBe(400);
  });

  test('reorder takes every item exactly once', async () => {
    const wo = await workOrder();
    const a = (await addItem(wo.id, manager, { label: 'A' })).json();
    const b = (await addItem(wo.id, manager, { label: 'B' })).json();
    const c = (await addItem(wo.id, manager, { label: 'C' })).json();
    const res = await req('POST', `/api/v1/work-orders/${wo.id}/checklist/order`, manager, {
      item_ids: [c.id, a.id, b.id],
    });
    expect(res.statusCode).toBe(200);
    expect(
      res.json().map((i: { label: string; sort_order: number }) => [i.label, i.sort_order]),
    ).toEqual([
      ['C', 1],
      ['A', 2],
      ['B', 3],
    ]);
    expect((await auditActions(wo.id)).at(-1)).toBe('work_order.checklist_reorder');

    const foreignItem = await insertChecklistItem(t.db, { wo_id: (await workOrder()).id });
    for (const item_ids of [
      [c.id, a.id],
      [c.id, a.id, b.id, b.id],
      [c.id, a.id, foreignItem.id],
    ]) {
      const bad = await req('POST', `/api/v1/work-orders/${wo.id}/checklist/order`, manager, {
        item_ids,
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error.details.issues).toEqual([
        { path: 'item_ids', message: 'must list every checklist item of the work order once' },
      ]);
    }
    // Repeating the same order changes nothing.
    const before = (await auditActions(wo.id)).length;
    await req('POST', `/api/v1/work-orders/${wo.id}/checklist/order`, manager, {
      item_ids: [c.id, a.id, b.id],
    });
    expect(await auditActions(wo.id)).toHaveLength(before);
  });

  test('only managers and admins of the site change the checklist', async () => {
    const wo = await workOrder();
    const item = await insertChecklistItem(t.db, { wo_id: wo.id });
    for (const who of [technician, requester]) {
      expect((await addItem(wo.id, who)).statusCode).toBe(403);
      expect(
        (
          await req('PATCH', `/api/v1/work-orders/${wo.id}/checklist/${item.id}`, who, {
            is_required: true,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await req('POST', `/api/v1/work-orders/${wo.id}/checklist/order`, who, {
            item_ids: [item.id],
          })
        ).statusCode,
      ).toBe(403);
    }
    expect((await addItem(wo.id, managerB)).statusCode).toBe(404);
    expect((await req('GET', `/api/v1/work-orders/${wo.id}/checklist`, managerB)).statusCode).toBe(
      404,
    );
    expect((await req('GET', `/api/v1/work-orders/${wo.id}/checklist`, requester)).statusCode).toBe(
      403,
    );
    expect((await addItem(newId(), admin)).statusCode).toBe(404);
  });

  test('verified and cancelled work orders are closed', async () => {
    for (const status of ['verified', 'cancelled'] as const) {
      const wo = await workOrder(status);
      const item = await insertChecklistItem(t.db, { wo_id: wo.id });
      const add = await addItem(wo.id, manager);
      expect(add.statusCode, status).toBe(409);
      expect(add.json().error.code).toBe('WO_CLOSED');
      const update = await req(
        'PATCH',
        `/api/v1/work-orders/${wo.id}/checklist/${item.id}`,
        manager,
        {
          is_required: true,
        },
      );
      expect(update.json().error.code).toBe('WO_CLOSED');
      const reorder = await req('POST', `/api/v1/work-orders/${wo.id}/checklist/order`, manager, {
        item_ids: [item.id],
      });
      expect(reorder.json().error.code).toBe('WO_CLOSED');
    }
  });
});

describe('notes and the timeline', () => {
  test('the assignee adds a note; op_id retry; listed with status changes and authors', async () => {
    const wo = await workOrder();
    await req('POST', `/api/v1/work-orders/${wo.id}/transition`, technician, {
      op_id: newId(),
      transition: 'start',
    });
    const opId = newId();
    const body = { op_id: opId, body: '  Seal is cracked  ' };
    const res = await req('POST', `/api/v1/work-orders/${wo.id}/notes`, technician, body);
    expect(res.statusCode).toBe(201);
    const note = res.json();
    expect(note).toEqual({
      id: expect.any(String),
      wo_id: wo.id,
      user_id: technician.user.id,
      user_name: 'Tom Tech',
      event_type: 'note',
      from_status: null,
      to_status: null,
      hold_reason: null,
      body: 'Seal is cracked',
      file_id: null,
      minutes: null,
      labor_category_id: null,
      checklist_item_id: null,
      result: null,
      value: null,
      occurred_at: NOW.toISOString(),
    });
    const retry = await req('POST', `/api/v1/work-orders/${wo.id}/notes`, technician, body);
    expect(retry.statusCode).toBe(201);
    expect(retry.json()).toEqual(note);

    await req('POST', `/api/v1/work-orders/${wo.id}/notes`, manager, {
      op_id: newId(),
      body: 'Ordered a new one',
    });
    const events = await req('GET', `/api/v1/work-orders/${wo.id}/events`, technician);
    expect(events.statusCode).toBe(200);
    expect(
      events
        .json()
        .map((e: { event_type: string; user_name: string; body: string | null }) => [
          e.event_type,
          e.user_name,
          e.body,
        ]),
    ).toEqual([
      ['status_change', 'Tom Tech', null],
      ['note', 'Tom Tech', 'Seal is cracked'],
      ['note', 'Mia Manager', 'Ordered a new one'],
    ]);
    expect(await auditActions(wo.id)).toEqual([
      'work_order.transition',
      'work_order.note',
      'work_order.note',
    ]);
  });

  test('notes are open in every status but verified and cancelled', async () => {
    for (const status of ['open', 'in_progress', 'on_hold', 'completed'] as const) {
      const wo = await workOrder(status);
      const res = await req('POST', `/api/v1/work-orders/${wo.id}/notes`, technician, {
        op_id: newId(),
        body: 'Note',
      });
      expect(res.statusCode, status).toBe(201);
    }
    for (const status of ['verified', 'cancelled'] as const) {
      const wo = await workOrder(status);
      const res = await req('POST', `/api/v1/work-orders/${wo.id}/notes`, manager, {
        op_id: newId(),
        body: 'Note',
      });
      expect(res.statusCode, status).toBe(409);
      expect(res.json().error.code).toBe('WO_CLOSED');
    }
  });

  test('who may add notes: execute permission on the WO', async () => {
    const wo = await workOrder();
    const note = (who: SignedIn | null, body: Record<string, unknown> = { body: 'x' }) =>
      req('POST', `/api/v1/work-orders/${wo.id}/notes`, who, { op_id: newId(), ...body });
    expect((await note(admin)).statusCode).toBe(201);
    const other = await note(otherTechnician);
    expect(other.statusCode).toBe(403);
    expect(other.json().error.details).toEqual({ action: 'work_orders.execute' });
    expect((await note(requester)).statusCode).toBe(403);
    expect((await note(managerB)).statusCode).toBe(404);
    expect((await note(null)).statusCode).toBe(401);
    expect((await note(manager, { body: '   ' })).statusCode).toBe(400);
    expect((await note(manager, { body: 'x'.repeat(4001) })).statusCode).toBe(400);
    expect((await req('GET', `/api/v1/work-orders/${wo.id}/events`, requester)).statusCode).toBe(
      403,
    );
    expect((await req('GET', `/api/v1/work-orders/${wo.id}/events`, managerB)).statusCode).toBe(
      404,
    );
  });

  test('an op_id already used for another WO is refused', async () => {
    const first = await workOrder();
    const second = await workOrder();
    const opId = newId();
    await req('POST', `/api/v1/work-orders/${first.id}/notes`, technician, {
      op_id: opId,
      body: 'x',
    });
    const res = await req('POST', `/api/v1/work-orders/${second.id}/notes`, technician, {
      op_id: opId,
      body: 'x',
    });
    expect(res.statusCode).toBe(400);
  });
});
