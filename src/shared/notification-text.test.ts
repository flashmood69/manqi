import { expect, test } from 'vitest';
import { notificationPath, notificationText } from './notification-text.ts';
import { NOTIFICATION_ENTITIES, NOTIFICATION_KINDS } from './schemas/notifications.ts';

const ID = '019a8c7e-0000-7000-8000-0000000000b1';

test('every kind has a message, filled from params', () => {
  expect(
    notificationText({ kind: 'wo_assigned', params: { number: 'WO-000042', title: 'Seal' } }),
  ).toBe('WO-000042 was assigned to you: Seal');
  for (const kind of NOTIFICATION_KINDS) {
    expect(notificationText({ kind, params: {} }), kind).not.toBe(`notification.${kind}`);
  }
});

test('every entity type opens a page', () => {
  const paths = NOTIFICATION_ENTITIES.map((entity_type) =>
    notificationPath({ entity_type, entity_id: ID }),
  );
  expect(paths).toEqual([
    `/work-orders/${ID}`,
    `/requests/${ID}`,
    `/parts/${ID}`,
    '/alerts',
    '/admin/system',
  ]);
});
