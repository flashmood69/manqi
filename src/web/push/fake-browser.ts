// A fake of the browser's push APIs for tests (service worker, PushManager, Notification
// permission). Only for tests.

import { vi } from 'vitest';

export type FakeSubscription = {
  endpoint: string;
  toJSON: () => { endpoint: string; keys: { p256dh: string; auth: string } };
  unsubscribe: () => Promise<boolean>;
};

export const FAKE_KEYS = { p256dh: 'BNcRdreALRFXTkOOUHK1', auth: 'tBHItJI5svbpez7KI4CCXg' };

export function fakeBrowser(
  options: {
    permission?: NotificationPermission;
    /** What requestPermission() answers. */
    answer?: NotificationPermission;
    subscribed?: boolean;
  } = {},
) {
  let permission: NotificationPermission = options.permission ?? 'default';
  let current: FakeSubscription | null = null;
  const unsubscribed: string[] = [];

  function subscription(endpoint: string): FakeSubscription {
    const sub: FakeSubscription = {
      endpoint,
      toJSON: () => ({ endpoint, keys: FAKE_KEYS }),
      unsubscribe: async () => {
        unsubscribed.push(endpoint);
        if (current === sub) current = null;
        return true;
      },
    };
    return sub;
  }
  if (options.subscribed) current = subscription('https://fcm.googleapis.com/fcm/send/old');

  const pushManager = {
    getSubscription: async () => current,
    subscribe: vi.fn(async (_options: { applicationServerKey: Uint8Array }) => {
      current = subscription('https://fcm.googleapis.com/fcm/send/new');
      return current;
    }),
  };
  const registration = { pushManager };
  const serviceWorker = {
    register: vi.fn(async () => registration),
    ready: Promise.resolve(registration),
    getRegistration: vi.fn(async () => registration),
  };
  Object.defineProperty(navigator, 'serviceWorker', { value: serviceWorker, configurable: true });
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', {
    get permission() {
      return permission;
    },
    requestPermission: async () => {
      permission = options.answer ?? 'granted';
      return permission;
    },
  });

  return {
    pushManager,
    serviceWorker,
    unsubscribed,
    current: () => current,
  };
}

/** Removes the fake service worker again (vi.unstubAllGlobals() restores the rest). */
export function removeFakeBrowser(): void {
  Reflect.deleteProperty(navigator, 'serviceWorker');
}
