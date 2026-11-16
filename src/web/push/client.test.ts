// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  dropPushAtSignOut,
  keyBytes,
  OWNER_KEY,
  pushSupport,
  relinkPush,
  resetServiceWorker,
  turnOffPush,
  turnOnPush,
} from './client.ts';
import { FAKE_KEYS, fakeBrowser, removeFakeBrowser } from './fake-browser.ts';

const USER = '019a8c7e-0000-7000-8000-0000000000e1';
const KEY = 'AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA';

let calls: { method: string; url: string; body: unknown }[];

beforeEach(() => {
  calls = [];
  resetServiceWorker();
  localStorage.clear();
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push({
      method: init?.method ?? 'GET',
      url,
      body: init?.body ? JSON.parse(init.body as string) : undefined,
    });
    return new Response(null, { status: 204 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  removeFakeBrowser();
});

test('keyBytes decodes base64url', () => {
  expect([...keyBytes('AQID_-8')]).toEqual([1, 2, 3, 255, 239]);
});

test('without service workers or PushManager push is unsupported', () => {
  expect(pushSupport()).toBe('unsupported');
  fakeBrowser();
  expect(pushSupport()).toBe('supported');
});

describe('turning push on and off', () => {
  test('asks permission, subscribes with the server key, stores it and remembers the user', async () => {
    const browser = fakeBrowser({ subscribed: true });
    expect(await turnOnPush(KEY, USER)).toBe(true);
    // `module` under the dev server and Vitest, `classic` in the build.
    expect(browser.serviceWorker.register).toHaveBeenCalledWith(
      '/sw.js',
      expect.objectContaining({ scope: '/' }),
    );
    // The old subscription (another key or user) is replaced.
    expect(browser.unsubscribed).toEqual(['https://fcm.googleapis.com/fcm/send/old']);
    const options = browser.pushManager.subscribe.mock.calls[0]?.[0] as {
      applicationServerKey: Uint8Array;
    };
    expect([...options.applicationServerKey]).toEqual([...keyBytes(KEY)]);
    expect(calls).toEqual([
      {
        method: 'PUT',
        url: '/api/v1/push/subscription',
        body: { endpoint: 'https://fcm.googleapis.com/fcm/send/new', keys: FAKE_KEYS },
      },
    ]);
    expect(localStorage.getItem(OWNER_KEY)).toBe(USER);

    await turnOffPush();
    expect(browser.current()).toBeNull();
    expect(calls.at(-1)).toEqual({
      method: 'POST',
      url: '/api/v1/push/unsubscribe',
      body: { endpoint: 'https://fcm.googleapis.com/fcm/send/new' },
    });
    expect(localStorage.getItem(OWNER_KEY)).toBeNull();
  });

  test('a refused permission subscribes nothing', async () => {
    const browser = fakeBrowser({ answer: 'denied' });
    expect(await turnOnPush(KEY, USER)).toBe(false);
    expect(browser.pushManager.subscribe).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  test('turning off without a subscription only forgets the owner', async () => {
    fakeBrowser();
    localStorage.setItem(OWNER_KEY, USER);
    await turnOffPush();
    expect(calls).toEqual([]);
    expect(localStorage.getItem(OWNER_KEY)).toBeNull();
  });
});

describe('after sign-in', () => {
  test('links the subscription to the new session for the user who turned push on', async () => {
    fakeBrowser({ permission: 'granted', subscribed: true });
    localStorage.setItem(OWNER_KEY, USER);
    await relinkPush(USER);
    expect(calls).toEqual([
      {
        method: 'PUT',
        url: '/api/v1/push/subscription',
        body: { endpoint: 'https://fcm.googleapis.com/fcm/send/old', keys: FAKE_KEYS },
      },
    ]);
  });

  test('never for another user, without permission, without a subscription or support', async () => {
    fakeBrowser({ permission: 'granted', subscribed: true });
    localStorage.setItem(OWNER_KEY, 'someone-else');
    await relinkPush(USER);
    removeFakeBrowser();
    fakeBrowser({ permission: 'default', subscribed: true });
    localStorage.setItem(OWNER_KEY, USER);
    await relinkPush(USER);
    removeFakeBrowser();
    resetServiceWorker();
    fakeBrowser({ permission: 'granted', subscribed: false });
    await relinkPush(USER);
    removeFakeBrowser();
    vi.unstubAllGlobals();
    await relinkPush(USER);
    expect(calls).toEqual([]);
  });

  test('a failing server call is ignored', async () => {
    fakeBrowser({ permission: 'granted', subscribed: true });
    localStorage.setItem(OWNER_KEY, USER);
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('offline');
    });
    await expect(relinkPush(USER)).resolves.toBeUndefined();
  });
});

describe('at sign-out', () => {
  test('ends this browser’s subscription and forgets the owner', async () => {
    const browser = fakeBrowser({ permission: 'granted', subscribed: true });
    localStorage.setItem(OWNER_KEY, USER);
    await dropPushAtSignOut();
    expect(browser.unsubscribed).toEqual(['https://fcm.googleapis.com/fcm/send/old']);
    expect(localStorage.getItem(OWNER_KEY)).toBeNull();
  });

  test('never fails, also without support', async () => {
    await expect(dropPushAtSignOut()).resolves.toBeUndefined();
    const browser = fakeBrowser();
    browser.serviceWorker.getRegistration.mockRejectedValueOnce(new Error('broken'));
    await expect(dropPushAtSignOut()).resolves.toBeUndefined();
  });
});
