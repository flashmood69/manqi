// Photos on work orders (M5, PRD WO-04, WO-05, DECISIONS B-47, B-49).

import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import type { WoStatus } from '../../src/shared/schemas/work-orders.ts';
import { insertFile, insertSite, insertWorkOrder } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-16T09:00:00.000Z');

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
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id], { name: 'Tom Tech' });
  otherTechnician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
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

/** Uploads a JPEG through the API, as the browser does, and returns its id. */
async function upload(who: SignedIn): Promise<string> {
  const id = newId();
  const res = await t.app.inject({
    method: 'PUT',
    url: `/api/v1/files/${id}`,
    headers: { ...who.headers, 'content-type': 'image/jpeg' },
    payload: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(500)]),
  });
  expect(res.statusCode, res.body).toBe(201);
  return id;
}

function attach(woId: string, who: SignedIn | null, body: Record<string, unknown>) {
  return t.app.inject({
    method: 'POST',
    url: `/api/v1/work-orders/${woId}/photos`,
    headers: who ? who.headers : SAME_ORIGIN,
    payload: body,
  });
}

function download(fileId: string, who: SignedIn) {
  return t.app.inject({ method: 'GET', url: `/api/v1/files/${fileId}`, headers: who.headers });
}

async function photoEvents(woId: string) {
  return t.db
    .selectFrom('wo_events')
    .selectAll()
    .where('wo_id', '=', woId)
    .where('event_type', '=', 'photo')
    .execute();
}

async function auditActions(woId: string): Promise<string[]> {
  const rows = await t.db
    .selectFrom('audit_events')
    .select('action')
    .where('entity_id', '=', woId)
    .execute();
  return rows.map((r) => r.action);
}

describe('attaching a photo', () => {
  test('the file joins the WO, its site staff can see it, and the timeline shows it', async () => {
    const wo = await workOrder();
    const fileId = await upload(technician);
    const opId = newId();
    const res = await attach(wo.id, technician, { op_id: opId, file_id: fileId });
    expect(res.statusCode, res.body).toBe(201);
    const event = res.json();
    expect(event).toMatchObject({
      wo_id: wo.id,
      user_id: technician.user.id,
      user_name: 'Tom Tech',
      event_type: 'photo',
      file_id: fileId,
      body: null,
      from_status: null,
      to_status: null,
      occurred_at: NOW.toISOString(),
    });

    const file = await t.db
      .selectFrom('files')
      .selectAll()
      .where('id', '=', fileId)
      .executeTakeFirstOrThrow();
    expect(file).toMatchObject({ owner_type: 'work_order', owner_id: wo.id, site_id: siteA.id });
    expect(file.updated_at).toEqual(NOW);
    expect(await auditActions(wo.id)).toEqual(['work_order.photo']);
    const audit = await t.db
      .selectFrom('audit_events')
      .select(['details', 'site_id'])
      .where('action', '=', 'work_order.photo')
      .where('entity_id', '=', wo.id)
      .executeTakeFirstOrThrow();
    expect(audit).toEqual({ site_id: siteA.id, details: { event_id: event.id, file_id: fileId } });

    // Staff of the site see the photo now; requesters and other sites do not.
    for (const who of [technician, otherTechnician, manager, admin]) {
      expect((await download(fileId, who)).statusCode).toBe(200);
    }
    for (const who of [requester, managerB])
      expect((await download(fileId, who)).statusCode).toBe(404);

    const timeline = await t.app.inject({
      method: 'GET',
      url: `/api/v1/work-orders/${wo.id}/events`,
      headers: manager.headers,
    });
    expect(timeline.json()).toEqual([event]);
  });

  test('a retry returns the same event and records nothing', async () => {
    const wo = await workOrder();
    const fileId = await upload(technician);
    const body = { op_id: newId(), file_id: fileId };
    const first = await attach(wo.id, technician, body);
    expect(first.statusCode).toBe(201);
    const retry = await attach(wo.id, technician, body);
    expect(retry.statusCode).toBe(201);
    expect(retry.json()).toEqual(first.json());
    expect(await photoEvents(wo.id)).toHaveLength(1);
    expect(await auditActions(wo.id)).toEqual(['work_order.photo']);

    // The same op_id for another file or another WO is refused.
    const reused = await attach(wo.id, technician, { ...body, file_id: await upload(technician) });
    expect(reused.statusCode).toBe(400);
    expect(reused.json().error.details.issues[0].path).toBe('op_id');
    const otherWo = await workOrder();
    expect((await attach(otherWo.id, technician, body)).statusCode).toBe(400);
  });
});

describe('validation', () => {
  test('the body needs op_id and file_id', async () => {
    const wo = await workOrder();
    for (const body of [{}, { op_id: newId() }, { op_id: newId(), file_id: 'x' }]) {
      const res = await attach(wo.id, technician, body);
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_FAILED');
    }
  });

  test('only an unattached image the user uploaded', async () => {
    const wo = await workOrder();
    const attached = await upload(technician);
    expect(
      (await attach(wo.id, technician, { op_id: newId(), file_id: attached })).statusCode,
    ).toBe(201);
    const cases: [string, string][] = [
      [newId(), 'must be a file you uploaded'],
      [await upload(otherTechnician), 'must be a file you uploaded'],
      [
        (await insertFile(t.db, { uploaded_by: technician.user.id, archived_at: NOW })).id,
        'must be a file you uploaded',
      ],
      [attached, 'is already attached'],
      [
        (
          await insertFile(t.db, {
            uploaded_by: technician.user.id,
            mime_type: 'application/pdf',
          })
        ).id,
        'must be a JPEG, PNG or WebP image',
      ],
    ];
    for (const [fileId, message] of cases) {
      const res = await attach(wo.id, technician, { op_id: newId(), file_id: fileId });
      expect(res.statusCode, message).toBe(400);
      expect(res.json().error.details.issues).toEqual([{ path: 'file_id', message }]);
    }
    expect(await photoEvents(wo.id)).toHaveLength(1);
  });
});

describe('who may attach', () => {
  test('execute permission on the WO: the assignee, managers and admins of the site', async () => {
    const wo = await workOrder();
    for (const who of [technician, manager, admin]) {
      const res = await attach(wo.id, who, { op_id: newId(), file_id: await upload(who) });
      expect(res.statusCode, res.body).toBe(201);
    }
    // Another technician of the site (not assigned) and requesters may not.
    const other = await attach(wo.id, otherTechnician, {
      op_id: newId(),
      file_id: await upload(otherTechnician),
    });
    expect(other.statusCode).toBe(403);
    expect(other.json().error.details.action).toBe('work_orders.execute');
    const byRequester = await attach(wo.id, requester, {
      op_id: newId(),
      file_id: await upload(requester),
    });
    expect(byRequester.statusCode).toBe(403);
    // Signed out.
    expect((await attach(wo.id, null, { op_id: newId(), file_id: newId() })).statusCode).toBe(401);
  });

  test('a WO of another site is not found; the file stays unattached', async () => {
    const woB = await workOrder('in_progress', siteB.id);
    const fileId = await upload(manager);
    const res = await attach(woB.id, manager, { op_id: newId(), file_id: fileId });
    expect(res.statusCode).toBe(404);
    const file = await t.db
      .selectFrom('files')
      .select('owner_type')
      .where('id', '=', fileId)
      .executeTakeFirstOrThrow();
    expect(file.owner_type).toBeNull();
    expect((await attach(newId(), manager, { op_id: newId(), file_id: fileId })).statusCode).toBe(
      404,
    );
  });

  test('photos are taken in every status but verified and cancelled', async () => {
    for (const status of ['open', 'in_progress', 'on_hold', 'completed'] as const) {
      const wo = await workOrder(status);
      const res = await attach(wo.id, manager, { op_id: newId(), file_id: await upload(manager) });
      expect(res.statusCode, status).toBe(201);
    }
    for (const status of ['verified', 'cancelled'] as const) {
      const wo = await workOrder(status);
      const res = await attach(wo.id, manager, { op_id: newId(), file_id: await upload(manager) });
      expect(res.statusCode, status).toBe(409);
      expect(res.json().error.code).toBe('WO_CLOSED');
    }
  });
});
