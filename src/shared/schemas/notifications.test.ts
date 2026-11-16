import { expect, test } from 'vitest';
import { notificationListQuerySchema } from './notifications.ts';

test('list query: defaults, the unread filter and paging bounds', () => {
  expect(notificationListQuerySchema.parse({})).toEqual({ unread: false, limit: 50, offset: 0 });
  expect(notificationListQuerySchema.parse({ unread: 'true', limit: '10', offset: '20' })).toEqual({
    unread: true,
    limit: 10,
    offset: 20,
  });
  for (const bad of [{ unread: 'yes' }, { limit: '0' }, { limit: '201' }, { offset: '-1' }]) {
    expect(notificationListQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  }
});
