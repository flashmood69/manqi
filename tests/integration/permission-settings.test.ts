// The admin-changeable matrix settings of PRD §13 (DECISIONS B-110): stored as the
// `permissions` setting, served to admins, loaded with every session and applied by every check,
// the transitions and the offline package. This file has its own database, so changing a global
// setting here affects no other test file.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { DEFAULT_PERMISSION_SETTINGS } from '../../src/shared/domain/permissions.ts';
import { newId } from '../../src/shared/ids.ts';
import { insertSite, insertWorkOrder } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-12-20T09:00:00.000Z');
const URL = '/api/v1/settings/permissions';

let t: TestApp;
let site: { id: string };
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let colleague: SignedIn;

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  site = await insertSite(t.db);
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [site.id]);
  technician = await signedIn(t.db, 'technician', [site.id]);
  colleague = await signedIn(t.db, 'technician', [site.id]);
});
afterAll(() => t.close());
beforeEach(async () => {
  await t.db.deleteFrom('settings').where('setting_key', '=', 'permissions').execute();
});

function put(who: SignedIn | null, payload: Record<string, unknown>) {
  return t.app.inject({
    method: 'PUT',
    url: URL,
    headers: who ? who.headers : SAME_ORIGIN,
    payload,
  });
}
function setTo(technician_create_corrective: boolean, technician_execute_any: boolean) {
  return put(admin, { technician_create_corrective, technician_execute_any });
}

describe('GET and PUT /settings/permissions', () => {
  test('the PRD defaults without a row; an admin saves both values, audited with before and after', async () => {
    const read = await t.app.inject({ method: 'GET', url: URL, headers: admin.headers });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toEqual(DEFAULT_PERMISSION_SETTINGS);

    const saved = await setTo(false, true);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toEqual({
      technician_create_corrective: false,
      technician_execute_any: true,
    });
    expect(
      (await t.app.inject({ method: 'GET', url: URL, headers: admin.headers })).json(),
    ).toEqual(saved.json());
    const events = await t.db
      .selectFrom('audit_events')
      .select(['action', 'actor_id', 'entity_id', 'details'])
      .where('entity_type', '=', 'setting')
      .where('entity_id', '=', 'permissions')
      .execute();
    expect(events).toEqual([
      {
        action: 'settings.update',
        actor_id: admin.user.id,
        entity_id: 'permissions',
        details: {
          before: DEFAULT_PERMISSION_SETTINGS,
          after: { technician_create_corrective: false, technician_execute_any: true },
        },
      },
    ]);

    // Saving the same values again is a no-op: no second event (the retry is idempotent).
    expect((await setTo(false, true)).statusCode).toBe(200);
    const again = await t.db
      .selectFrom('audit_events')
      .select('id')
      .where('entity_id', '=', 'permissions')
      .execute();
    expect(again).toHaveLength(1);
  });

  test('admins only: managers and technicians 403, signed out 401', async () => {
    for (const who of [manager, technician]) {
      expect(
        (await t.app.inject({ method: 'GET', url: URL, headers: who.headers })).statusCode,
      ).toBe(403);
      expect(
        (await put(who, { technician_create_corrective: true, technician_execute_any: true }))
          .statusCode,
      ).toBe(403);
    }
    expect(
      (await put(null, { technician_create_corrective: true, technician_execute_any: true }))
        .statusCode,
    ).toBe(401);
    expect(
      (await t.app.inject({ method: 'GET', url: URL, headers: admin.headers })).json(),
    ).toEqual(DEFAULT_PERMISSION_SETTINGS);
  });

  test('both values are required booleans; unknown fields are refused', async () => {
    for (const payload of [
      { technician_create_corrective: true },
      { technician_create_corrective: 'yes', technician_execute_any: false },
      { technician_create_corrective: true, technician_execute_any: false, verify_not_self: false },
    ]) {
      const res = await put(admin, payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_FAILED');
    }
  });
});

describe('the settings apply to everyone at their next request', () => {
  test('/auth/me carries them', async () => {
    const me = async () =>
      (
        await t.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: technician.headers })
      ).json().user.permission_settings;
    expect(await me()).toEqual(DEFAULT_PERMISSION_SETTINGS);
    await setTo(false, true);
    expect(await me()).toEqual({
      technician_create_corrective: false,
      technician_execute_any: true,
    });
  });

  test('technician_execute_any: a colleague may record and progress work assigned to someone else', async () => {
    const wo = await insertWorkOrder(t.db, { site_id: site.id, assignee_id: technician.user.id });
    const note = (opId = newId()) =>
      t.app.inject({
        method: 'POST',
        url: `/api/v1/work-orders/${wo.id}/notes`,
        headers: colleague.headers,
        payload: { op_id: opId, body: 'Checked the seal.' },
      });
    const start = () =>
      t.app.inject({
        method: 'POST',
        url: `/api/v1/work-orders/${wo.id}/transition`,
        headers: colleague.headers,
        payload: { op_id: newId(), transition: 'start' },
      });

    expect((await note()).statusCode).toBe(403);
    expect((await start()).statusCode).toBe(403);

    await setTo(true, true);
    const opId = newId();
    expect((await note(opId)).statusCode).toBe(201);
    expect((await note(opId)).statusCode).toBe(201); // a retry adds nothing
    const started = await start();
    expect(started.statusCode, started.body).toBe(200);
    // The work stays assigned to its technician.
    expect(started.json()).toMatchObject({
      status: 'in_progress',
      assignee_id: technician.user.id,
    });
    const notes = await t.db
      .selectFrom('wo_events')
      .select('id')
      .where('wo_id', '=', wo.id)
      .where('event_type', '=', 'note')
      .execute();
    expect(notes).toHaveLength(1);

    // Another site's work stays out of reach.
    const other = await insertSite(t.db);
    const foreign = await insertWorkOrder(t.db, { site_id: other.id });
    const denied = await t.app.inject({
      method: 'POST',
      url: `/api/v1/work-orders/${foreign.id}/notes`,
      headers: colleague.headers,
      payload: { op_id: newId(), body: 'x' },
    });
    expect(denied.statusCode).toBe(404);
  });

  test('technician_create_corrective off: technicians cannot create work orders; managers still can', async () => {
    const create = (who: SignedIn) =>
      t.app.inject({
        method: 'POST',
        url: '/api/v1/work-orders',
        headers: who.headers,
        payload: { op_id: newId(), site_id: site.id, title: 'Leaking flange' },
      });
    expect((await create(technician)).statusCode).toBe(201);
    await setTo(false, false);
    const refused = await create(technician);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.code).toBe('FORBIDDEN');
    expect((await create(manager)).statusCode).toBe(201);
  });

  test('the offline package carries them, with the user', async () => {
    await setTo(false, true);
    const pull = await t.app.inject({
      method: 'GET',
      url: '/api/v1/sync/pull',
      headers: technician.headers,
    });
    expect(pull.statusCode).toBe(200);
    const body = pull.json();
    expect(body.settings.work_orders).toMatchObject({
      technician_create_corrective: false,
      technician_execute_any: true,
      self_assign: true,
      verify_not_self: true,
    });
    expect(body.user.permission_settings).toEqual({
      technician_create_corrective: false,
      technician_execute_any: true,
    });
  });
});
