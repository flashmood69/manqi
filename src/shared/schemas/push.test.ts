import { expect, test } from 'vitest';
import {
  isPushEndpoint,
  pushMutesSchema,
  pushSubscriptionSchema,
  pushUnsubscribeSchema,
} from './push.ts';

test('push endpoints: https on a known push service host or subdomain, default port', () => {
  for (const ok of [
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/abc',
    'https://wns2-par02p.notify.windows.com/w/?token=abc',
  ]) {
    expect(isPushEndpoint(ok), ok).toBe(true);
  }
  for (const bad of [
    'http://fcm.googleapis.com/x',
    'https://fcm.googleapis.com:444/x',
    'https://user@fcm.googleapis.com/x',
    'https://x:y@fcm.googleapis.com/x',
    'https://notfcm.googleapis.com/x',
    'https://fcm.googleapis.com.example.com/x',
    'https://10.0.0.1/x',
    'mailto:x@example.com',
    'nonsense',
  ]) {
    expect(isPushEndpoint(bad), bad).toBe(false);
  }
});

test('subscription, unsubscribe and mutes bodies', () => {
  const keys = { p256dh: 'BNcR-_x', auth: 'tBHI' };
  expect(
    pushSubscriptionSchema.parse({ endpoint: 'https://fcm.googleapis.com/x', keys, other: 1 }),
  ).toEqual({ endpoint: 'https://fcm.googleapis.com/x', keys });
  expect(
    pushSubscriptionSchema.safeParse({
      endpoint: 'https://fcm.googleapis.com/x',
      keys: { ...keys, auth: 'a b' },
    }).success,
  ).toBe(false);
  expect(pushUnsubscribeSchema.parse({ endpoint: 'x' })).toEqual({ endpoint: 'x' });
  expect(pushMutesSchema.parse({ muted_kinds: ['low_stock'] })).toEqual({
    muted_kinds: ['low_stock'],
  });
  expect(pushMutesSchema.safeParse({ muted_kinds: ['low_stock', 'low_stock'] }).success).toBe(
    false,
  );
  expect(pushMutesSchema.safeParse({ muted_kinds: ['other'] }).success).toBe(false);
});
