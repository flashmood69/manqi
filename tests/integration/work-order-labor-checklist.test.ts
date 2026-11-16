// Labor entries and checklist results (M5, PRD WO-04, WO-09, DECISIONS B-04, B-50).

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import type { WoStatus } from '../../src/shared/schemas/work-orders.ts';
import { insertChecklistItem, insertLookup, insertSite, insertWorkOrder } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

let clock = new Date('2026-11-16T09:00:00.000Z');

let t: TestApp;
let siteA: { id: string };
let siteB: { id: string };
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let otherTechnician: SignedIn;
let requester: SignedIn;
let managerB: SignedIn;
let mechanical: { id: string };

beforeAll(async () => {
  t = await createTestApp({ now: () => clock });
  siteA = await insertSite(t.db);
  siteB = await insertSite(t.db);
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id], { name: 'Mia Manager' });
  technician = await signedIn(t.db, 'technician', [siteA.id], { name: 'Tom Tech' });
  otherTechnician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
  mechanical = await insertLookup(t.db, { category: 'labor_category', code: 'MECH' });
});
afterAll(() => t.close());

function workOrder(status: WoStatus = 'in_progress', siteId = siteA.id) {
  return insertWorkOrder(t.db, {
    site_id: siteId,
    status,
    hold_reason: status === 'on_hold' ? 'parts' : null,
    assignee_id: technician.user.id,
  });
}

function post(url: string, who: SignedIn | null, payload: Record<string, unknown>) {
  return t.app.inject({
    method: 'POST',
    url,
    headers: who ? who.headers : SAME_ORIGIN,
    payload,
  });
}

function logLabor(woId: string, who: SignedIn | null, body: Record<string, unknown>) {
  return post(`/api/v1/work-orders/${woId}/labor`, who, { op_id: newId(), ...body });
}

function setResult(
  woId: string,
  itemId: string,
  who: SignedIn | null,
  body: Record<string, unknown>,
) {
  return post(`/api/v1/work-orders/${woId}/checklist/${itemId}/result`, who, {
    op_id: newId(),
    ...body,
  });
}

async function auditOf(woId: string) {
  return t.db
    .selectFrom('audit_events')
    .select(['action', 'details', 'site_id', 'actor_id'])
    .where('entity_id', '=', woId)
    .orderBy('id')
    .execute();
}

async function eventsOf(woId: string, type: 'labor' | 'checklist_result') {
  return t.db
    .selectFrom('wo_events')
    .selectAll()
    .where('wo_id', '=', woId)
    .where('event_type', '=', type)
    .execute();
}

describe('labor', () => {
  test('the assignee logs minutes with a category; audit; the timeline lists it', async () => {
    const wo = await workOrder();
    const opId = newId();
    const res = await post(`/api/v1/work-orders/${wo.id}/labor`, technician, {
      op_id: opId,
      minutes: 45,
      labor_category_id: mechanical.id,
    });
    expect(res.statusCode, res.body).toBe(201);
    const entry = res.json();
    expect(entry).toMatchObject({
      wo_id: wo.id,
      user_id: technician.user.id,
      user_name: 'Tom Tech',
      event_type: 'labor',
      minutes: 45,
      labor_category_id: mechanical.id,
      body: null,
      checklist_item_id: null,
      result: null,
      occurred_at: clock.toISOString(),
    });
    expect(await auditOf(wo.id)).toEqual([
      {
        action: 'work_order.labor',
        site_id: siteA.id,
        actor_id: technician.user.id,
        details: { event_id: entry.id, minutes: 45, labor_category_id: mechanical.id },
      },
    ]);

    // Without a category; and a retry records nothing.
    const plain = { op_id: newId(), minutes: 15 };
    const first = await post(`/api/v1/work-orders/${wo.id}/labor`, technician, plain);
    expect(first.json()).toMatchObject({ minutes: 15, labor_category_id: null });
    const retry = await post(`/api/v1/work-orders/${wo.id}/labor`, technician, plain);
    expect(retry.statusCode).toBe(201);
    expect(retry.json()).toEqual(first.json());
    expect(await eventsOf(wo.id, 'labor')).toHaveLength(2);
    expect(await auditOf(wo.id)).toHaveLength(2);

    const timeline = await t.app.inject({
      method: 'GET',
      url: `/api/v1/work-orders/${wo.id}/events`,
      headers: manager.headers,
    });
    expect(timeline.json().map((e: { minutes: number }) => e.minutes)).toEqual([45, 15]);
  });

  test('validation: minutes and category; an op_id used for another change', async () => {
    const wo = await workOrder();
    const archived = await insertLookup(t.db, { category: 'labor_category', archived_at: clock });
    const otherKind = await insertLookup(t.db, { category: 'criticality' });
    for (const body of [
      {},
      { minutes: 0 },
      { minutes: 1441 },
      { minutes: 1.5 },
      { minutes: '30' },
      { minutes: 30, labor_category_id: 'x' },
      { minutes: 30, note: 'extra' },
    ]) {
      const res = await logLabor(wo.id, technician, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_FAILED');
    }
    for (const categoryId of [archived.id, otherKind.id, newId()]) {
      const res = await logLabor(wo.id, technician, { minutes: 30, labor_category_id: categoryId });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.details.issues).toEqual([
        { path: 'labor_category_id', message: 'must be an active labor category' },
      ]);
    }
    expect((await logLabor(wo.id, technician, { minutes: 1440 })).statusCode).toBe(201);

    const note = await post(`/api/v1/work-orders/${wo.id}/notes`, technician, {
      op_id: newId(),
      body: 'A note',
    });
    const noteOp = (
      await t.db
        .selectFrom('wo_events')
        .select('op_id')
        .where('id', '=', note.json().id)
        .executeTakeFirstOrThrow()
    ).op_id;
    const reused = await post(`/api/v1/work-orders/${wo.id}/labor`, technician, {
      op_id: noteOp,
      minutes: 10,
    });
    expect(reused.statusCode).toBe(400);
    expect(reused.json().error.details.issues[0].path).toBe('op_id');
    expect(await eventsOf(wo.id, 'labor')).toHaveLength(1);
  });

  test('who may log: execute permission; other sites not found; closed WOs refused', async () => {
    const wo = await workOrder();
    for (const who of [technician, manager, admin]) {
      expect((await logLabor(wo.id, who, { minutes: 5 })).statusCode).toBe(201);
    }
    const other = await logLabor(wo.id, otherTechnician, { minutes: 5 });
    expect(other.statusCode).toBe(403);
    expect(other.json().error.details.action).toBe('work_orders.execute');
    expect((await logLabor(wo.id, requester, { minutes: 5 })).statusCode).toBe(403);
    expect((await logLabor(wo.id, null, { minutes: 5 })).statusCode).toBe(401);
    expect((await logLabor(wo.id, managerB, { minutes: 5 })).statusCode).toBe(404);

    for (const status of ['open', 'on_hold', 'completed'] as const) {
      const res = await logLabor((await workOrder(status)).id, manager, { minutes: 5 });
      expect(res.statusCode, status).toBe(201);
    }
    for (const status of ['verified', 'cancelled'] as const) {
      const res = await logLabor((await workOrder(status)).id, manager, { minutes: 5 });
      expect(res.statusCode, status).toBe(409);
      expect(res.json().error.code).toBe('WO_CLOSED');
    }
  });
});

describe('checklist results', () => {
  test('results are recorded; the step shows its latest one; audit; retry', async () => {
    const wo = await workOrder();
    const step = await insertChecklistItem(t.db, { wo_id: wo.id, label: 'Check the seal' });
    const gauge = await insertChecklistItem(t.db, { wo_id: wo.id, label: 'Pressure (bar)' });

    const first = await setResult(wo.id, step.id, technician, { result: 'not_ok' });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({
      id: step.id,
      label: 'Check the seal',
      result: 'not_ok',
      value: null,
      result_by_name: 'Tom Tech',
      result_at: clock.toISOString(),
    });

    // A later result wins; history stays in the timeline.
    clock = new Date(clock.getTime() + 60_000);
    const opId = newId();
    const second = await post(`/api/v1/work-orders/${wo.id}/checklist/${step.id}/result`, manager, {
      op_id: opId,
      result: 'ok',
    });
    expect(second.json()).toMatchObject({ result: 'ok', result_by_name: 'Mia Manager' });
    const value = await setResult(wo.id, gauge.id, technician, { result: 'value', value: 4.2 });
    expect(value.json()).toMatchObject({ result: 'value', value: 4.2 });

    const list = await t.app.inject({
      method: 'GET',
      url: `/api/v1/work-orders/${wo.id}/checklist`,
      headers: technician.headers,
    });
    expect(
      list
        .json()
        .map((i: { label: string; result: string; value: number | null }) => [
          i.label,
          i.result,
          i.value,
        ]),
    ).toEqual([
      ['Check the seal', 'ok', null],
      ['Pressure (bar)', 'value', 4.2],
    ]);
    expect(await eventsOf(wo.id, 'checklist_result')).toHaveLength(3);

    // A retry records nothing and answers the step as it is now.
    const retry = await post(`/api/v1/work-orders/${wo.id}/checklist/${step.id}/result`, manager, {
      op_id: opId,
      result: 'ok',
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.json().result).toBe('ok');
    expect(await eventsOf(wo.id, 'checklist_result')).toHaveLength(3);
    const audit = await auditOf(wo.id);
    expect(audit.map((a) => a.action)).toEqual([
      'work_order.checklist_result',
      'work_order.checklist_result',
      'work_order.checklist_result',
    ]);
    expect(audit[2]?.details).toMatchObject({ item_id: gauge.id, result: 'value', value: 4.2 });

    // The same op_id on another step is refused.
    const reused = await post(
      `/api/v1/work-orders/${wo.id}/checklist/${gauge.id}/result`,
      manager,
      {
        op_id: opId,
        result: 'ok',
      },
    );
    expect(reused.statusCode).toBe(400);
    expect(reused.json().error.details.issues[0].path).toBe('op_id');
  });

  test('validation: result kinds, value only with value; unknown or foreign steps', async () => {
    const wo = await workOrder();
    const step = await insertChecklistItem(t.db, { wo_id: wo.id });
    const otherWo = await workOrder();
    const foreignStep = await insertChecklistItem(t.db, { wo_id: otherWo.id });
    for (const body of [
      {},
      { result: 'good' },
      { result: 'value' },
      { result: 'ok', value: 3 },
      { result: 'value', value: '3' },
      { result: 'ok', note: 'x' },
    ]) {
      const res = await setResult(wo.id, step.id, technician, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
    }
    for (const itemId of [newId(), foreignStep.id]) {
      const res = await setResult(wo.id, itemId, technician, { result: 'ok' });
      expect(res.statusCode).toBe(404);
    }
    expect(await eventsOf(wo.id, 'checklist_result')).toHaveLength(0);
  });

  test('who may record: execute permission; other sites not found; closed WOs refused', async () => {
    const wo = await workOrder();
    const step = await insertChecklistItem(t.db, { wo_id: wo.id });
    for (const who of [technician, manager, admin]) {
      expect((await setResult(wo.id, step.id, who, { result: 'n_a' })).statusCode).toBe(200);
    }
    expect((await setResult(wo.id, step.id, otherTechnician, { result: 'ok' })).statusCode).toBe(
      403,
    );
    expect((await setResult(wo.id, step.id, requester, { result: 'ok' })).statusCode).toBe(403);
    expect((await setResult(wo.id, step.id, null, { result: 'ok' })).statusCode).toBe(401);
    expect((await setResult(wo.id, step.id, managerB, { result: 'ok' })).statusCode).toBe(404);

    for (const status of ['verified', 'cancelled'] as const) {
      const closed = await workOrder(status);
      const closedStep = await insertChecklistItem(t.db, { wo_id: closed.id });
      const res = await setResult(closed.id, closedStep.id, manager, { result: 'ok' });
      expect(res.statusCode, status).toBe(409);
      expect(res.json().error.code).toBe('WO_CLOSED');
    }
    const completed = await workOrder('completed');
    const completedStep = await insertChecklistItem(t.db, { wo_id: completed.id });
    expect(
      (await setResult(completed.id, completedStep.id, manager, { result: 'ok' })).statusCode,
    ).toBe(200);
  });
});
