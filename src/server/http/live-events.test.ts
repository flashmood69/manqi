import { expect, test } from 'vitest';
import type { PermissionUser } from '../../shared/domain/permissions.ts';
import { LIVE_ENTITIES, type LiveEvent } from '../../shared/schemas/events.ts';
import { type Change, changeFromPayload, mayReceive } from './live-events.ts';

const SITE_A = '019a8c7e-0000-7000-8000-00000000000a';
const SITE_B = '019a8c7e-0000-7000-8000-00000000000b';
const ID = '019a8c7e-0000-7000-8000-0000000000e1';
const ME = '019a8c7e-0000-7000-8000-0000000000f1';
const SOMEONE_ELSE = '019a8c7e-0000-7000-8000-0000000000f2';

function user(role: PermissionUser['role'], siteIds: string[] = [SITE_A]): PermissionUser {
  return { id: ME, role, site_ids: siteIds };
}

function changed(entity: string, siteId: string | null, recipient: string | null = null): Change {
  return {
    event: { type: `${entity}.changed`, id: ID, site_id: siteId } as LiveEvent,
    recipient,
  };
}

function payload(value: Record<string, unknown>): string {
  return JSON.stringify(value);
}

test('payloads of sent entity types become changes; others and garbage are dropped', () => {
  expect(changeFromPayload(payload({ entity: 'work_order', id: ID, site_id: SITE_A }))).toEqual({
    event: { type: 'work_order.changed', id: ID, site_id: SITE_A },
    recipient: null,
  });
  expect(changeFromPayload(payload({ entity: 'lookup', id: ID, site_id: null }))).toEqual({
    event: { type: 'lookup.changed', id: ID, site_id: null },
    recipient: null,
  });
  expect(changeFromPayload(payload({ entity: 'lookup', id: ID }))?.event.site_id).toBeNull();
  for (const entity of ['setting', 'file', 'test', 'resync', undefined]) {
    expect(changeFromPayload(payload({ entity, id: ID })), String(entity)).toBeNull();
  }
  expect(changeFromPayload(payload({ entity: 'work_order', id: 'nope' }))).toBeNull();
  expect(changeFromPayload('{not json')).toBeNull();
  expect(changeFromPayload(undefined)).toBeNull();
});

test('a notification names its recipient, who is not part of the event', () => {
  expect(changeFromPayload(payload({ entity: 'notification', id: ID, user_id: ME }))).toEqual({
    event: { type: 'notification.changed', id: ID, site_id: null },
    recipient: ME,
  });
  // "All read" has no single notification.
  expect(changeFromPayload(payload({ entity: 'notification', id: null, user_id: ME }))).toEqual({
    event: { type: 'notification.changed', id: null, site_id: null },
    recipient: ME,
  });
  for (const userId of [undefined, null, 'nope']) {
    expect(changeFromPayload(payload({ entity: 'notification', id: ID, user_id: userId }))).toBe(
      null,
    );
  }
});

test('every entity type has an event type and a view permission', () => {
  for (const entity of LIVE_ENTITIES) {
    const change = changeFromPayload(
      payload({ entity, id: ID, site_id: SITE_A, user_id: ME }),
    ) as Change;
    expect(change.event.type).toBe(`${entity}.changed`);
    expect(mayReceive(user('admin', []), change)).toBe(true);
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
  const resync: Change = { event: { type: 'resync', id: null, site_id: null }, recipient: null };
  expect(mayReceive(user('requester', []), resync)).toBe(true);
});

test('notifications go to their recipient only, admins included', () => {
  expect(mayReceive(user('requester', []), changed('notification', null, ME))).toBe(true);
  expect(mayReceive(user('admin', []), changed('notification', null, SOMEONE_ELSE))).toBe(false);
});
