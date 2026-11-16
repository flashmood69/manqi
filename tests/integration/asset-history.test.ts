// The maintenance history of an asset (M5, PRD AST-05, DECISIONS B-34, B-54).

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import {
  insertAsset,
  insertAuditEvent,
  insertSite,
  insertWoEvent,
  insertWorkOrder,
} from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

/** Minutes after 08:00 on 16 Nov 2026. */
function at(minute: number): Date {
  return new Date(Date.UTC(2026, 10, 16, 8, minute));
}

let clock = at(50);

let t: TestApp;
let siteA: { id: string };
let siteB: { id: string };
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;
let managerB: SignedIn;
let pump: { id: string; version: number };
let wo1: { id: string; number: number };
let wo2: { id: string; number: number };

beforeAll(async () => {
  t = await createTestApp({ now: () => clock });
  siteA = await insertSite(t.db);
  siteB = await insertSite(t.db);
  manager = await signedIn(t.db, 'manager', [siteA.id], { name: 'Mia Manager' });
  technician = await signedIn(t.db, 'technician', [siteA.id], { name: 'Tom Tech' });
  requester = await signedIn(t.db, 'requester', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);

  pump = await insertAsset(t.db, { site_id: siteA.id, code: 'PUMP-1', kind: 'equipment' });
  const seal = await insertAsset(t.db, {
    site_id: siteA.id,
    code: 'SEAL-1',
    kind: 'component',
    parent_id: pump.id,
  });
  const other = await insertAsset(t.db, { site_id: siteA.id, code: 'FAN-1', kind: 'equipment' });
  await insertAuditEvent(t.db, {
    occurred_at: at(0),
    action: 'asset.create',
    entity_type: 'asset',
    entity_id: pump.id,
    site_id: siteA.id,
  });

  // A corrective WO through its whole life; only its milestones belong to the asset history.
  wo1 = await insertWorkOrder(t.db, {
    site_id: siteA.id,
    asset_id: pump.id,
    title: 'Replace seal',
    status: 'verified',
    created_by: manager.user.id,
    created_at: at(1),
  });
  const change = (minute: number, from: string, to: string, who: SignedIn, body?: string) =>
    insertWoEvent(t.db, {
      wo_id: wo1.id,
      user_id: who.user.id,
      event_type: 'status_change',
      from_status: from as never,
      to_status: to as never,
      body: body ?? null,
      occurred_at: at(minute),
    });
  await change(2, 'open', 'in_progress', technician);
  await insertWoEvent(t.db, {
    wo_id: wo1.id,
    user_id: technician.user.id,
    body: 'Seal is cracked',
    occurred_at: at(3),
  });
  await change(4, 'in_progress', 'completed', technician, 'Seal replaced');
  await change(5, 'completed', 'in_progress', manager, 'Still drips');
  await change(6, 'in_progress', 'completed', technician);
  await change(7, 'completed', 'verified', manager);

  // Preventive work that was cancelled.
  wo2 = await insertWorkOrder(t.db, {
    site_id: siteA.id,
    asset_id: pump.id,
    kind: 'preventive',
    title: 'Monthly check',
    status: 'cancelled',
    created_at: at(10),
  });
  await insertWoEvent(t.db, {
    wo_id: wo2.id,
    user_id: manager.user.id,
    event_type: 'status_change',
    from_status: 'open',
    to_status: 'cancelled',
    body: 'Pump replaced soon',
    occurred_at: at(11),
  });

  // Work on the child and on another asset is not the pump's history.
  await insertWorkOrder(t.db, { site_id: siteA.id, asset_id: seal.id, created_at: at(12) });
  await insertWorkOrder(t.db, { site_id: siteA.id, asset_id: other.id, created_at: at(13) });

  // A status change from a CSV import (system) and one through the API.
  await insertAuditEvent(t.db, {
    occurred_at: at(20),
    action: 'asset.status',
    entity_type: 'asset',
    entity_id: pump.id,
    site_id: siteA.id,
    details: JSON.stringify({
      code: 'PUMP-1',
      from: 'operational',
      to: 'degraded',
      note: 'CSV import',
    }),
  });
  await t.db.updateTable('assets').set({ status: 'degraded' }).where('id', '=', pump.id).execute();
  clock = at(30);
  const status = await t.app.inject({
    method: 'POST',
    url: `/api/v1/assets/${pump.id}/status`,
    headers: manager.headers,
    payload: { version: pump.version, status: 'down', note: 'Bearing noise' },
  });
  expect(status.statusCode, status.body).toBe(200);
  await insertAuditEvent(t.db, {
    occurred_at: at(40),
    actor_type: 'user',
    actor_id: manager.user.id,
    action: 'asset.archive',
    entity_type: 'asset',
    entity_id: pump.id,
    site_id: siteA.id,
  });
  // An edit of the asset's fields stays in the audit log only.
  await insertAuditEvent(t.db, {
    occurred_at: at(41),
    action: 'asset.update',
    entity_type: 'asset',
    entity_id: pump.id,
    site_id: siteA.id,
  });
});
afterAll(() => t.close());

function history(id: string, who: SignedIn | null, query = '') {
  return t.app.inject({
    method: 'GET',
    url: `/api/v1/assets/${id}/history${query}`,
    headers: who ? who.headers : SAME_ORIGIN,
  });
}

describe('GET /api/v1/assets/:id/history', () => {
  test('work orders, their milestones and the asset’s own changes, newest first', async () => {
    const res = await history(pump.id, technician);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.total).toBe(11);
    const summary = body.items.map(
      (e: {
        type: string;
        wo_number: number | null;
        from_status: string | null;
        to_status: string | null;
        action: string | null;
        note: string | null;
        actor_name: string | null;
      }) => [e.type, e.wo_number, e.from_status, e.to_status, e.action, e.note, e.actor_name],
    );
    expect(summary).toEqual([
      ['asset_lifecycle', null, null, null, 'archive', null, 'Mia Manager'],
      ['asset_status', null, 'degraded', 'down', null, 'Bearing noise', 'Mia Manager'],
      ['asset_status', null, 'operational', 'degraded', null, 'CSV import', null],
      [
        'work_order_status',
        wo2.number,
        'open',
        'cancelled',
        null,
        'Pump replaced soon',
        'Mia Manager',
      ],
      ['work_order_created', wo2.number, null, null, null, null, null],
      ['work_order_status', wo1.number, 'completed', 'verified', null, null, 'Mia Manager'],
      ['work_order_status', wo1.number, 'in_progress', 'completed', null, null, 'Tom Tech'],
      [
        'work_order_status',
        wo1.number,
        'completed',
        'in_progress',
        null,
        'Still drips',
        'Mia Manager',
      ],
      [
        'work_order_status',
        wo1.number,
        'in_progress',
        'completed',
        null,
        'Seal replaced',
        'Tom Tech',
      ],
      ['work_order_created', wo1.number, null, null, null, null, 'Mia Manager'],
      ['asset_lifecycle', null, null, null, 'create', null, null],
    ]);
    expect(body.items[4]).toMatchObject({
      wo_id: wo2.id,
      wo_title: 'Monthly check',
      wo_kind: 'preventive',
      wo_status: 'cancelled',
      occurred_at: at(10).toISOString(),
    });
    expect(body.items[1].occurred_at).toBe(at(30).toISOString());
  });

  test('pages by limit and offset', async () => {
    const first = (await history(pump.id, manager, '?limit=4')).json();
    const rest = (await history(pump.id, manager, '?limit=4&offset=4')).json();
    expect(first.total).toBe(11);
    expect(first.items).toHaveLength(4);
    expect(rest.items[0].type).toBe('work_order_created');
    expect((await history(pump.id, manager, '?limit=0')).statusCode).toBe(400);
    expect((await history(pump.id, manager, '?limit=201')).statusCode).toBe(400);
  });

  test('an asset without history answers an empty list', async () => {
    const quiet = await insertAsset(t.db, { site_id: siteA.id });
    expect((await history(quiet.id, manager)).json()).toEqual({ items: [], total: 0 });
  });

  test('staff of the site only: requesters 403, other sites and unknown ids 404', async () => {
    expect((await history(pump.id, requester)).statusCode).toBe(403);
    expect((await history(pump.id, managerB)).statusCode).toBe(404);
    expect((await history(newId(), manager)).statusCode).toBe(404);
    expect((await history(pump.id, null)).statusCode).toBe(401);
  });
});
