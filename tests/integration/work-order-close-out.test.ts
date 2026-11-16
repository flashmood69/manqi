// Complete, verify, reopen and follow-up work orders (M5, PRD WO-03, WO-07, DECISIONS B-02,
// B-39, B-41, B-52, B-53): the whole loop over the API, with the completion rules in place.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createWorkOrder } from '../../src/server/modules/workorders/service.ts';
import { DEFAULT_WORK_ORDER_SETTINGS } from '../../src/shared/domain/workorder.ts';
import { newId } from '../../src/shared/ids.ts';
import type { WoStatus } from '../../src/shared/schemas/work-orders.ts';
import { insertLookup, insertSite, insertWoEvent, insertWorkOrder } from '../factories.ts';
import { type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

let clock = new Date('2026-11-16T09:00:00.000Z');

let t: TestApp;
let siteA: { id: string };
let siteB: { id: string };
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let managerB: SignedIn;
let codes: { failure_problem_id: string; failure_cause_id: string; failure_remedy_id: string };

beforeAll(async () => {
  t = await createTestApp({ now: () => clock });
  siteA = await insertSite(t.db);
  siteB = await insertSite(t.db);
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id], { name: 'Mia Manager' });
  technician = await signedIn(t.db, 'technician', [siteA.id], { name: 'Tom Tech' });
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
  codes = {
    failure_problem_id: (await insertLookup(t.db, { category: 'failure_problem' })).id,
    failure_cause_id: (await insertLookup(t.db, { category: 'failure_cause' })).id,
    failure_remedy_id: (await insertLookup(t.db, { category: 'failure_remedy' })).id,
  };
});
afterAll(() => t.close());

function tick() {
  clock = new Date(clock.getTime() + 60_000);
}

function transition(woId: string, who: SignedIn, body: Record<string, unknown>) {
  tick();
  return t.app.inject({
    method: 'POST',
    url: `/api/v1/work-orders/${woId}/transition`,
    headers: who.headers,
    payload: { op_id: newId(), ...body },
  });
}

function create(who: SignedIn, body: Record<string, unknown>) {
  return t.app.inject({
    method: 'POST',
    url: '/api/v1/work-orders',
    headers: who.headers,
    payload: { op_id: newId(), site_id: siteA.id, title: 'Follow-up work', ...body },
  });
}

/** A WO of site A assigned to the technician, in progress with a labor entry. */
async function inProgress() {
  const wo = await insertWorkOrder(t.db, {
    site_id: siteA.id,
    status: 'in_progress',
    assignee_id: technician.user.id,
  });
  await insertWoEvent(t.db, {
    wo_id: wo.id,
    user_id: technician.user.id,
    event_type: 'labor',
    minutes: 30,
  });
  return wo;
}

/** A WO of `status` (on hold for parts when on hold). */
function closed(status: WoStatus, siteId = siteA.id) {
  return insertWorkOrder(t.db, {
    site_id: siteId,
    status,
    hold_reason: status === 'on_hold' ? 'parts' : null,
  });
}

describe('the close-out loop', () => {
  test('complete → completer cannot verify → reopen → complete again → verify → follow-up', async () => {
    const wo = await inProgress();

    // Without codes, completion is refused (B-04); with them, it completes.
    const refused = await transition(wo.id, technician, { transition: 'complete' });
    expect(refused.json().error.code).toBe('WO_COMPLETION_INCOMPLETE');
    const completed = await transition(wo.id, technician, {
      transition: 'complete',
      ...codes,
      reason: 'Seal replaced',
    });
    expect(completed.json().status).toBe('completed');

    // A technician cannot verify (Managers and Admins, B-02); reopen needs a reason.
    expect((await transition(wo.id, technician, { transition: 'verify' })).statusCode).toBe(403);
    const noReason = await transition(wo.id, manager, { transition: 'reopen' });
    expect(noReason.statusCode).toBe(400);
    const reopened = await transition(wo.id, manager, {
      transition: 'reopen',
      reason: 'Still drips',
    });
    expect(reopened.json()).toMatchObject({ status: 'in_progress', ...codes });

    // Completed again by the manager: stored codes carry over; the latest completer counts.
    const again = await transition(wo.id, manager, { transition: 'complete' });
    expect(again.json().status).toBe('completed');
    const own = await transition(wo.id, manager, { transition: 'verify' });
    expect(own.json().error.code).toBe('WO_VERIFIER_IS_COMPLETER');
    const verified = await transition(wo.id, admin, { transition: 'verify' });
    expect(verified.json().status).toBe('verified');

    // The timeline records every step.
    const events = await t.db
      .selectFrom('wo_events')
      .select(['from_status', 'to_status', 'body', 'user_id'])
      .where('wo_id', '=', wo.id)
      .where('event_type', '=', 'status_change')
      .orderBy('occurred_at')
      .execute();
    expect(events).toEqual([
      {
        from_status: 'in_progress',
        to_status: 'completed',
        body: 'Seal replaced',
        user_id: technician.user.id,
      },
      {
        from_status: 'completed',
        to_status: 'in_progress',
        body: 'Still drips',
        user_id: manager.user.id,
      },
      { from_status: 'in_progress', to_status: 'completed', body: null, user_id: manager.user.id },
      { from_status: 'completed', to_status: 'verified', body: null, user_id: admin.user.id },
    ]);

    // Verified is final; further work is a follow-up (B-02).
    const reopenVerified = await transition(wo.id, manager, { transition: 'reopen', reason: 'x' });
    expect(reopenVerified.json().error.code).toBe('WO_INVALID_TRANSITION');
    const followUp = await create(technician, { parent_wo_id: wo.id, title: 'Replace the shaft' });
    expect(followUp.statusCode, followUp.body).toBe(201);
    expect(followUp.json()).toMatchObject({
      parent_wo_id: wo.id,
      kind: 'corrective',
      status: 'open',
      assignee_id: null,
      priority: 'medium',
    });

    const detail = await t.app.inject({
      method: 'GET',
      url: `/api/v1/work-orders/${followUp.json().id}`,
      headers: manager.headers,
    });
    expect(detail.json()).toMatchObject({ parent_wo_id: wo.id, parent_number: wo.number });
    const list = await t.app.inject({
      method: 'GET',
      url: `/api/v1/work-orders?parent_wo_id=${wo.id}`,
      headers: manager.headers,
    });
    expect(list.json()).toMatchObject({
      total: 1,
      items: [{ id: followUp.json().id, parent_number: wo.number }],
    });
    const audit = await t.db
      .selectFrom('audit_events')
      .select('details')
      .where('entity_id', '=', followUp.json().id)
      .where('action', '=', 'work_order.create')
      .executeTakeFirstOrThrow();
    expect(audit.details).toMatchObject({ parent_wo_id: wo.id });
  });
});

describe('follow-ups', () => {
  test('from verified and cancelled work; an op_id retry returns the same WO', async () => {
    for (const status of ['verified', 'cancelled'] as const) {
      const parent = await closed(status);
      const opId = newId();
      const first = await create(manager, { op_id: opId, parent_wo_id: parent.id });
      expect(first.statusCode, status).toBe(201);
      const retry = await create(manager, { op_id: opId, parent_wo_id: parent.id });
      expect(retry.json().id).toBe(first.json().id);
    }
  });

  test('not from work that is still open or only completed', async () => {
    for (const status of ['open', 'in_progress', 'on_hold', 'completed'] as const) {
      const parent = await closed(status);
      const res = await create(manager, { parent_wo_id: parent.id });
      expect(res.statusCode, status).toBe(400);
      expect(res.json().error.details.issues).toEqual([
        {
          path: 'parent_wo_id',
          message: 'must be verified or cancelled (reopen a completed work order instead)',
        },
      ]);
    }
  });

  test('not from another site or a work order the user cannot see', async () => {
    const ofB = await closed('verified', siteB.id);
    const hidden = await create(manager, { parent_wo_id: ofB.id });
    expect(hidden.json().error.details.issues).toEqual([
      { path: 'parent_wo_id', message: 'must be a work order you can see' },
    ]);
    const unknown = await create(manager, { parent_wo_id: newId() });
    expect(unknown.statusCode).toBe(400);
    // An admin sees both sites, but a follow-up stays in its parent's site.
    const crossSite = await create(admin, { parent_wo_id: ofB.id });
    expect(crossSite.json().error.details.issues).toEqual([
      { path: 'parent_wo_id', message: 'must be a work order of the same site' },
    ]);
    // A manager of site B creates it in site B.
    const ok = await t.app.inject({
      method: 'POST',
      url: '/api/v1/work-orders',
      headers: managerB.headers,
      payload: { op_id: newId(), site_id: siteB.id, title: 'More work', parent_wo_id: ofB.id },
    });
    expect(ok.statusCode).toBe(201);
  });

  test('technicians follow up with corrective, unplanned work only (B-40)', async () => {
    const parent = await closed('verified');
    const planned = await create(technician, { parent_wo_id: parent.id, priority: 'high' });
    expect(planned.statusCode).toBe(403);
    const preventive = await create(technician, { parent_wo_id: parent.id, kind: 'preventive' });
    expect(preventive.statusCode).toBe(403);
  });

  test('with verification switched off, completed work takes follow-ups', async () => {
    const parent = await closed('completed');
    const user = { id: manager.user.id, role: 'manager' as const, site_ids: [siteA.id] };
    const off = { ...DEFAULT_WORK_ORDER_SETTINGS, require_verification: false };
    const wo = await createWorkOrder(
      {
        db: t.db,
        now: clock,
        user: {
          ...user,
          email: manager.user.email,
          name: 'Mia Manager',
          is_password_temporary: false,
        },
      },
      {
        op_id: newId(),
        site_id: siteA.id,
        asset_id: null,
        category_id: null,
        kind: 'corrective',
        title: 'After completion',
        description: '',
        parent_wo_id: parent.id,
      },
      off,
    );
    expect(wo.parent_wo_id).toBe(parent.id);
    const open = await closed('in_progress');
    await expect(
      createWorkOrder(
        {
          db: t.db,
          now: clock,
          user: {
            ...user,
            email: manager.user.email,
            name: 'Mia Manager',
            is_password_temporary: false,
          },
        },
        {
          op_id: newId(),
          site_id: siteA.id,
          asset_id: null,
          category_id: null,
          kind: 'corrective',
          title: 'Too early',
          description: '',
          parent_wo_id: open.id,
        },
        off,
      ),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: {
        issues: [{ path: 'parent_wo_id', message: 'must be completed, verified or cancelled' }],
      },
    });
  });
});
