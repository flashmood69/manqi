// The completion rules on `complete` (M5, PRD WO-08, DECISIONS B-04, B-52).

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import type { WoKind } from '../../src/shared/schemas/work-orders.ts';
import {
  insertChecklistItem,
  insertLookup,
  insertSite,
  insertWoEvent,
  insertWorkOrder,
} from '../factories.ts';
import { type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-16T09:00:00.000Z');

let t: TestApp;
let site: { id: string };
let technician: SignedIn;
let codes: { failure_problem_id: string; failure_cause_id: string; failure_remedy_id: string };

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  site = await insertSite(t.db);
  technician = await signedIn(t.db, 'technician', [site.id]);
  codes = {
    failure_problem_id: (await insertLookup(t.db, { category: 'failure_problem', code: 'LEAK' }))
      .id,
    failure_cause_id: (await insertLookup(t.db, { category: 'failure_cause', code: 'WEAR' })).id,
    failure_remedy_id: (await insertLookup(t.db, { category: 'failure_remedy', code: 'REPL' })).id,
  };
});
afterAll(() => t.close());

function workOrder(kind: WoKind = 'corrective') {
  return insertWorkOrder(t.db, {
    site_id: site.id,
    kind,
    status: 'in_progress',
    assignee_id: technician.user.id,
  });
}

function labor(woId: string) {
  return insertWoEvent(t.db, {
    wo_id: woId,
    user_id: technician.user.id,
    event_type: 'labor',
    minutes: 30,
  });
}

function complete(woId: string, body: Record<string, unknown> = {}) {
  return t.app.inject({
    method: 'POST',
    url: `/api/v1/work-orders/${woId}/transition`,
    headers: technician.headers,
    payload: { op_id: newId(), transition: 'complete', ...body },
  });
}

async function stored(woId: string) {
  return t.db
    .selectFrom('work_orders')
    .select(['status', 'failure_problem_id', 'failure_cause_id', 'failure_remedy_id'])
    .where('id', '=', woId)
    .executeTakeFirstOrThrow();
}

async function statusChanges(woId: string) {
  return t.db
    .selectFrom('wo_events')
    .select('id')
    .where('wo_id', '=', woId)
    .where('event_type', '=', 'status_change')
    .execute();
}

describe('completing corrective work', () => {
  test('with labor, results of required steps and codes: completed, codes stored and audited', async () => {
    const wo = await workOrder();
    await labor(wo.id);
    const step = await insertChecklistItem(t.db, { wo_id: wo.id, is_required: true });
    await insertChecklistItem(t.db, { wo_id: wo.id, is_required: false });
    await insertWoEvent(t.db, {
      wo_id: wo.id,
      user_id: technician.user.id,
      event_type: 'checklist_result',
      checklist_item_id: step.id,
      result: 'n_a',
    });

    const res = await complete(wo.id, { ...codes, reason: 'Seal replaced' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ status: 'completed', ...codes });
    expect(await stored(wo.id)).toEqual({ status: 'completed', ...codes });
    const audit = await t.db
      .selectFrom('audit_events')
      .select('details')
      .where('entity_id', '=', wo.id)
      .where('action', '=', 'work_order.transition')
      .executeTakeFirstOrThrow();
    expect(audit.details).toMatchObject({
      transition: 'complete',
      reason: 'Seal replaced',
      ...codes,
    });
  });

  test('everything missing: 409 with the list, nothing written', async () => {
    const wo = await workOrder();
    const open = await insertChecklistItem(t.db, { wo_id: wo.id, is_required: true });
    const res = await complete(wo.id);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({
      code: 'WO_COMPLETION_INCOMPLETE',
      details: {
        missing: ['checklist', 'labor', 'failure_problem', 'failure_cause', 'failure_remedy'],
        checklist_item_ids: [open.id],
      },
    });
    expect(await stored(wo.id)).toMatchObject({ status: 'in_progress', failure_problem_id: null });
    expect(await statusChanges(wo.id)).toHaveLength(0);
  });

  test('codes sent but labor missing: nothing stored, not even the codes', async () => {
    const wo = await workOrder();
    const res = await complete(wo.id, codes);
    expect(res.json().error.details.missing).toEqual(['labor']);
    expect(await stored(wo.id)).toMatchObject({ status: 'in_progress', failure_problem_id: null });
  });

  test('stored codes are kept when left out; one code can be replaced', async () => {
    const wo = await workOrder();
    await labor(wo.id);
    await t.db.updateTable('work_orders').set(codes).where('id', '=', wo.id).execute();
    const other = await insertLookup(t.db, { category: 'failure_cause' });
    const res = await complete(wo.id, { failure_cause_id: other.id });
    expect(res.statusCode, res.body).toBe(200);
    expect(await stored(wo.id)).toEqual({
      status: 'completed',
      ...codes,
      failure_cause_id: other.id,
    });
  });

  test('codes must be active codes of their own category', async () => {
    const wo = await workOrder();
    await labor(wo.id);
    const archived = await insertLookup(t.db, { category: 'failure_remedy', archived_at: NOW });
    const cases: [string, string, string][] = [
      ['failure_problem_id', codes.failure_cause_id, 'must be an active failure_problem code'],
      ['failure_cause_id', newId(), 'must be an active failure_cause code'],
      ['failure_remedy_id', archived.id, 'must be an active failure_remedy code'],
    ];
    for (const [field, id, message] of cases) {
      const res = await complete(wo.id, { ...codes, [field]: id });
      expect(res.statusCode, field).toBe(400);
      expect(res.json().error.details.issues).toEqual([{ path: field, message }]);
    }
    expect(await statusChanges(wo.id)).toHaveLength(0);
  });
});

describe('completing preventive work', () => {
  test('needs no codes (fixed code PM) and refuses them', async () => {
    const wo = await workOrder('preventive');
    await labor(wo.id);
    const refused = await complete(wo.id, { failure_problem_id: codes.failure_problem_id });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error.details.issues).toEqual([
      { path: 'failure_problem_id', message: 'is not used for preventive work' },
    ]);
    const res = await complete(wo.id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ status: 'completed', failure_problem_id: null });
  });

  test('still needs labor and results of required steps', async () => {
    const wo = await workOrder('preventive');
    await insertChecklistItem(t.db, { wo_id: wo.id, is_required: true });
    const res = await complete(wo.id);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.details.missing).toEqual(['checklist', 'labor']);
  });
});

describe('failure codes on other transitions', () => {
  test('are refused', async () => {
    const wo = await workOrder();
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/v1/work-orders/${wo.id}/transition`,
      headers: technician.headers,
      payload: {
        op_id: newId(),
        transition: 'hold',
        hold_reason: 'parts',
        failure_problem_id: codes.failure_problem_id,
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.details.issues).toEqual([
      { path: 'failure_problem_id', message: 'is only allowed when completing' },
    ]);
  });

  test('an invalid transition is reported before the completion rules', async () => {
    const wo = await insertWorkOrder(t.db, {
      site_id: site.id,
      status: 'open',
      assignee_id: technician.user.id,
    });
    const res = await complete(wo.id);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('WO_INVALID_TRANSITION');
  });
});
