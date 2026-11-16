import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { WO_TRANSITION_NAMES, WO_TRANSITIONS } from '../../src/shared/domain/workorder.ts';
import { newId } from '../../src/shared/ids.ts';
import { WO_STATUSES, type WoStatus } from '../../src/shared/schemas/work-orders.ts';
import { insertLookup, insertSite, insertWoEvent, insertWorkOrder } from '../factories.ts';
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
/** Failure codes that make a corrective WO ready to complete (B-04). */
let codes: { failure_problem_id: string; failure_cause_id: string; failure_remedy_id: string };

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db);
  siteB = await insertSite(t.db);
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  otherTechnician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
  codes = {
    failure_problem_id: (await insertLookup(t.db, { category: 'failure_problem' })).id,
    failure_cause_id: (await insertLookup(t.db, { category: 'failure_cause' })).id,
    failure_remedy_id: (await insertLookup(t.db, { category: 'failure_remedy' })).id,
  };
});
afterAll(() => t.close());

/**
 * A WO of site A assigned to `technician`, in `status` (on hold for parts when on hold). In
 * progress, it is ready to complete (failure codes and a labor entry, B-04), so these tests
 * exercise the state machine only; the completion rules are tested in work-order-completion.
 */
async function workOrder(
  status: WoStatus = 'open',
  assigneeId: string | null = technician.user.id,
) {
  const wo = await insertWorkOrder(t.db, {
    site_id: siteA.id,
    status,
    hold_reason: status === 'on_hold' ? 'parts' : null,
    assignee_id: assigneeId,
    ...codes,
  });
  if (status === 'in_progress') {
    await insertWoEvent(t.db, {
      wo_id: wo.id,
      user_id: technician.user.id,
      event_type: 'labor',
      minutes: 30,
    });
  }
  return wo;
}

function transition(
  woId: string,
  who: SignedIn | null,
  body: Record<string, unknown>,
  opId: string = newId(),
) {
  return t.app.inject({
    method: 'POST',
    url: `/api/v1/work-orders/${woId}/transition`,
    headers: who ? who.headers : SAME_ORIGIN,
    payload: { op_id: opId, ...body },
  });
}

/** The status changes of a WO (not the labor entry `workOrder()` may add). */
async function eventsOf(woId: string) {
  return t.db
    .selectFrom('wo_events')
    .selectAll()
    .where('wo_id', '=', woId)
    .where('event_type', '=', 'status_change')
    .orderBy('occurred_at')
    .orderBy('id')
    .execute();
}

async function auditOf(woId: string) {
  return t.db
    .selectFrom('audit_events')
    .selectAll()
    .where('entity_id', '=', woId)
    .orderBy('occurred_at')
    .orderBy('id')
    .execute();
}

describe('POST /api/v1/work-orders/:id/transition', () => {
  test('the assignee starts the WO: event, audit, new version; an op_id retry is a no-op', async () => {
    const wo = await workOrder();
    const opId = newId();
    const res = await transition(wo.id, technician, { transition: 'start' }, opId);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: wo.id,
      status: 'in_progress',
      assignee_id: technician.user.id,
      version: 2,
      updated_at: NOW.toISOString(),
    });

    expect(await eventsOf(wo.id)).toEqual([
      {
        id: expect.any(String),
        op_id: opId,
        wo_id: wo.id,
        user_id: technician.user.id,
        event_type: 'status_change',
        from_status: 'open',
        to_status: 'in_progress',
        hold_reason: null,
        body: null,
        file_id: null,
        minutes: null,
        labor_category_id: null,
        checklist_item_id: null,
        result: null,
        value: null,
        occurred_at: NOW,
        created_at: expect.any(Date),
      },
    ]);
    const audit = await auditOf(wo.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: 'work_order.transition',
      entity_type: 'work_order',
      actor_id: technician.user.id,
      site_id: siteA.id,
    });
    expect(audit[0]?.details).toEqual({
      transition: 'start',
      from: 'open',
      to: 'in_progress',
      hold_reason: null,
      reason: null,
    });

    const retry = await transition(wo.id, technician, { transition: 'start' }, opId);
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toEqual(res.json());
    expect(await eventsOf(wo.id)).toHaveLength(1);
    expect(await auditOf(wo.id)).toHaveLength(1);
  });

  test('hold needs a reason code and records it; resume clears it', async () => {
    const wo = await workOrder('in_progress');
    const missing = await transition(wo.id, technician, { transition: 'hold' });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ path: 'hold_reason', message: 'is required' }] },
    });

    const held = await transition(wo.id, technician, {
      transition: 'hold',
      hold_reason: 'parts',
      reason: ' Seal kit ordered ',
    });
    expect(held.json()).toMatchObject({ status: 'on_hold', hold_reason: 'parts' });
    const resumed = await transition(wo.id, technician, {
      transition: 'resume',
      hold_reason: 'access',
    });
    expect(resumed.json()).toMatchObject({ status: 'in_progress', hold_reason: null });

    const events = await eventsOf(wo.id);
    expect(events.map((e) => [e.from_status, e.to_status, e.hold_reason, e.body])).toEqual([
      ['in_progress', 'on_hold', 'parts', 'Seal kit ordered'],
      ['on_hold', 'in_progress', null, null],
    ]);
  });

  test('reopen and cancel need a reason text', async () => {
    const completed = await workOrder('completed');
    const reopen = await transition(completed.id, manager, { transition: 'reopen', reason: ' ' });
    expect(reopen.statusCode).toBe(400);
    expect(reopen.json().error.details.issues).toEqual([
      { path: 'reason', message: 'is required' },
    ]);
    const reopened = await transition(completed.id, manager, {
      transition: 'reopen',
      reason: 'Still leaking',
    });
    expect(reopened.json().status).toBe('in_progress');

    const open = await workOrder();
    expect((await transition(open.id, manager, { transition: 'cancel' })).statusCode).toBe(400);
    const cancelled = await transition(open.id, manager, {
      transition: 'cancel',
      reason: 'Duplicate of another WO',
    });
    expect(cancelled.json().status).toBe('cancelled');
    expect((await eventsOf(open.id))[0]?.body).toBe('Duplicate of another WO');
  });

  test('a technician starting an unassigned WO is assigned to it (wo.self_assign)', async () => {
    const wo = await workOrder('open', null);
    const res = await transition(wo.id, otherTechnician, { transition: 'start' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: 'in_progress',
      assignee_id: otherTechnician.user.id,
    });
    expect((await auditOf(wo.id))[0]?.details).toMatchObject({
      transition: 'start',
      assign_to: otherTechnician.user.id,
    });
  });

  test('a manager cannot start an unassigned WO', async () => {
    const wo = await workOrder('open', null);
    const res = await transition(wo.id, manager, { transition: 'start' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('WO_NO_ASSIGNEE');
  });

  test('the user who completed a WO cannot verify it (wo.verify_not_self)', async () => {
    const wo = await workOrder('in_progress', technician.user.id);
    const completed = await transition(wo.id, manager, { transition: 'complete' });
    expect(completed.json().status).toBe('completed');
    const own = await transition(wo.id, manager, { transition: 'verify' });
    expect(own.statusCode).toBe(409);
    expect(own.json().error.code).toBe('WO_VERIFIER_IS_COMPLETER');
    const verified = await transition(wo.id, admin, { transition: 'verify' });
    expect(verified.json().status).toBe('verified');
  });

  test('the completer is taken from the latest completion', async () => {
    // Completed by the manager, reopened, then completed by the technician.
    const wo = await workOrder('completed');
    const base = { wo_id: wo.id, event_type: 'status_change' as const };
    await insertWoEvent(t.db, {
      ...base,
      user_id: manager.user.id,
      from_status: 'in_progress',
      to_status: 'completed',
      occurred_at: new Date('2026-11-14T08:00:00Z'),
    });
    await insertWoEvent(t.db, {
      ...base,
      user_id: technician.user.id,
      from_status: 'in_progress',
      to_status: 'completed',
      occurred_at: new Date('2026-11-14T10:00:00Z'),
    });
    const res = await transition(wo.id, manager, { transition: 'verify' });
    expect(res.statusCode).toBe(200);
  });

  test('a status that does not allow the transition is a conflict', async () => {
    const wo = await workOrder('verified');
    const res = await transition(wo.id, admin, { transition: 'cancel', reason: 'x' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({
      code: 'WO_INVALID_TRANSITION',
      details: { status: 'verified', transition: 'cancel' },
    });
    expect(await eventsOf(wo.id)).toEqual([]);
  });

  test('a transition bumps the version: an edit with the old version conflicts', async () => {
    const wo = await workOrder();
    await transition(wo.id, technician, { transition: 'start' });
    const res = await t.app.inject({
      method: 'PATCH',
      url: `/api/v1/work-orders/${wo.id}`,
      headers: manager.headers,
      payload: { version: 1, title: 'Renamed' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('VERSION_CONFLICT');
  });

  test('validation: unknown transition, unknown fields, bad op_id', async () => {
    const wo = await workOrder();
    for (const body of [
      { transition: 'close' },
      { transition: 'start', status: 'in_progress' },
      { transition: 'start', hold_reason: 'weather' },
    ]) {
      const res = await transition(wo.id, manager, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
    }
    const res = await transition(wo.id, manager, { transition: 'start' }, 'x');
    expect(res.statusCode).toBe(400);
  });

  test('requesters 403, other technicians 403, other sites and unknown ids 404', async () => {
    const wo = await workOrder();
    expect((await transition(wo.id, null, { transition: 'start' })).statusCode).toBe(401);
    expect((await transition(wo.id, requester, { transition: 'start' })).statusCode).toBe(403);
    const other = await transition(wo.id, otherTechnician, { transition: 'start' });
    expect(other.statusCode).toBe(403);
    expect(other.json().error.details).toEqual({ action: 'work_orders.execute' });
    const foreign = await transition(wo.id, managerB, { transition: 'cancel', reason: 'x' });
    expect(foreign.statusCode).toBe(404);
    expect((await transition(newId(), admin, { transition: 'start' })).statusCode).toBe(404);
    expect(await eventsOf(wo.id)).toEqual([]);
  });

  test('an op_id already used on another WO is refused', async () => {
    const first = await workOrder();
    const second = await workOrder();
    const opId = newId();
    await transition(first.id, technician, { transition: 'start' }, opId);
    const res = await transition(second.id, technician, { transition: 'start' }, opId);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.details.issues).toEqual([
      { path: 'op_id', message: 'was already used for another work order' },
    ]);
  });
});

describe('every transition × status × role over the API (B-02)', () => {
  // Who may do each transition on a WO assigned to `technician` and completed by them.
  const roles = () =>
    ({
      admin,
      manager,
      technician,
      otherTechnician,
      requester,
      managerB,
    }) as const;
  type Who = keyof ReturnType<typeof roles>;
  const ALLOWED: Record<(typeof WO_TRANSITION_NAMES)[number], readonly Who[]> = {
    start: ['admin', 'manager', 'technician'],
    hold: ['admin', 'manager', 'technician'],
    resume: ['admin', 'manager', 'technician'],
    complete: ['admin', 'manager', 'technician'],
    verify: ['admin', 'manager'],
    reopen: ['admin', 'manager'],
    cancel: ['admin', 'manager'],
  };

  test('allowed transitions apply; others are 403, 404 or 409 and record nothing', async () => {
    const results: string[] = [];
    for (const name of WO_TRANSITION_NAMES) {
      for (const status of WO_STATUSES) {
        for (const [who, user] of Object.entries(roles()) as [Who, SignedIn][]) {
          const wo = await workOrder(status);
          if (status === 'completed') {
            await insertWoEvent(t.db, {
              wo_id: wo.id,
              user_id: technician.user.id,
              event_type: 'status_change',
              from_status: 'in_progress',
              to_status: 'completed',
            });
          }
          const res = await transition(wo.id, user, {
            transition: name,
            hold_reason: 'access',
            reason: 'Because',
          });
          const from: readonly WoStatus[] = WO_TRANSITIONS[name].from;
          const expected =
            who === 'requester'
              ? 403
              : who === 'managerB'
                ? 404
                : !ALLOWED[name].includes(who)
                  ? 403
                  : from.includes(status)
                    ? 200
                    : 409;
          results.push(
            `${name} ${status} ${who} ${res.statusCode === expected ? 'ok' : res.statusCode}`,
          );
          const recorded = (await eventsOf(wo.id)).filter((e) => e.op_id !== null);
          if (expected === 200) {
            expect(res.json().status, `${name} ${status} ${who}`).toBe(WO_TRANSITIONS[name].to);
            expect(recorded, `${name} ${status} ${who}`).toHaveLength(1);
          } else {
            expect(recorded, `${name} ${status} ${who}`).toHaveLength(0);
          }
        }
      }
    }
    expect(results.filter((r) => !r.endsWith(' ok'))).toEqual([]);
  }, 60_000);
});
