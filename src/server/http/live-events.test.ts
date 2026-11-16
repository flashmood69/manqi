import { expect, test } from 'vitest';
import type { PermissionUser } from '../../shared/domain/permissions.ts';
import { LIVE_ENTITIES, type LiveEvent } from '../../shared/schemas/events.ts';
import { eventFromPayload, mayReceive } from './live-events.ts';

const SITE_A = '019a8c7e-0000-7000-8000-00000000000a';
const SITE_B = '019a8c7e-0000-7000-8000-00000000000b';
const ID = '019a8c7e-0000-7000-8000-0000000000e1';

function user(role: PermissionUser['role'], siteIds: string[] = [SITE_A]): PermissionUser {
  return { id: '019a8c7e-0000-7000-8000-0000000000f1', role, site_ids: siteIds };
}

function changed(entity: string, siteId: string | null): LiveEvent {
  return { type: `${entity}.changed`, id: ID, site_id: siteId } as LiveEvent;
}

test('payloads of sent entity types become events; others and garbage are dropped', () => {
  expect(
    eventFromPayload(JSON.stringify({ entity: 'work_order', id: ID, site_id: SITE_A })),
  ).toEqual({ type: 'work_order.changed', id: ID, site_id: SITE_A });
  expect(eventFromPayload(JSON.stringify({ entity: 'lookup', id: ID, site_id: null }))).toEqual({
    type: 'lookup.changed',
    id: ID,
    site_id: null,
  });
  expect(eventFromPayload(JSON.stringify({ entity: 'lookup', id: ID }))?.site_id).toBeNull();
  for (const entity of ['setting', 'file', 'test', 'resync', undefined]) {
    expect(eventFromPayload(JSON.stringify({ entity, id: ID })), String(entity)).toBeNull();
  }
  expect(eventFromPayload(JSON.stringify({ entity: 'work_order', id: 'nope' }))).toBeNull();
  expect(eventFromPayload('{not json')).toBeNull();
  expect(eventFromPayload(undefined)).toBeNull();
});

test('every entity type has an event type and a view permission', () => {
  for (const entity of LIVE_ENTITIES) {
    const event = eventFromPayload(JSON.stringify({ entity, id: ID, site_id: SITE_A }));
    expect(event?.type).toBe(`${entity}.changed`);
    expect(mayReceive(user('admin', []), event as LiveEvent)).toBe(true);
  }
});

test('site records go to the users of their site who may view them', () => {
  const wo = changed('work_order', SITE_A);
  expect(mayReceive(user('manager'), wo)).toBe(true);
  expect(mayReceive(user('technician'), wo)).toBe(true);
  expect(mayReceive(user('requester'), wo)).toBe(false);
  expect(mayReceive(user('manager', [SITE_B]), wo)).toBe(false);
  expect(mayReceive(user('admin', []), changed('work_order', SITE_B))).toBe(true);
  // Requesters see only their own requests, and an event does not say whose it is.
  expect(mayReceive(user('requester'), changed('work_request', SITE_A))).toBe(false);
  expect(mayReceive(user('technician'), changed('work_request', SITE_A))).toBe(true);
  expect(mayReceive(user('requester'), changed('asset', SITE_A))).toBe(true);
  expect(mayReceive(user('technician'), changed('part_stock', SITE_B))).toBe(false);
  expect(mayReceive(user('manager'), changed('work_order', null))).toBe(false);
});

test('global records go by role; users and API keys to admins only; resync to everyone', () => {
  expect(mayReceive(user('requester', []), changed('lookup', null))).toBe(true);
  expect(mayReceive(user('technician', []), changed('part', null))).toBe(true);
  expect(mayReceive(user('requester'), changed('part', null))).toBe(false);
  expect(mayReceive(user('manager'), changed('user', null))).toBe(false);
  expect(mayReceive(user('manager'), changed('api_key', null))).toBe(false);
  expect(mayReceive(user('admin', []), changed('user', null))).toBe(true);
  const resync: LiveEvent = { type: 'resync', id: null, site_id: null };
  expect(mayReceive(user('requester', []), resync)).toBe(true);
});
