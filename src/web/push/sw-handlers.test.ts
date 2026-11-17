import { describe, expect, test, vi } from 'vitest';
import {
  type NotificationClickLike,
  onNotificationClick,
  onPush,
  type PushEventLike,
  safePath,
  type WindowClientLike,
  type WorkerScope,
} from './sw-handlers.ts';

const ORIGIN = 'https://manqi.example.com';

function scope(windows: WindowClientLike[] = []) {
  const shown: { title: string; options: unknown }[] = [];
  const opened: string[] = [];
  const s: WorkerScope = {
    origin: ORIGIN,
    showNotification: async (title, options) => {
      shown.push({ title, options });
    },
    windows: async () => windows,
    openWindow: async (url) => {
      opened.push(url);
    },
  };
  return { s, shown, opened };
}

/** An event whose waitUntil promises can be awaited. */
function event<T extends object>(extra: T) {
  const pending: Promise<unknown>[] = [];
  return {
    e: { waitUntil: (p: Promise<unknown>) => pending.push(p), ...extra },
    done: () => Promise.all(pending),
  };
}

describe('safePath', () => {
  test('keeps app paths, refuses other sites and non-strings', () => {
    expect(safePath('/work-orders/1')).toBe('/work-orders/1');
    for (const bad of [
      '//evil.example.com',
      // `/\evil`: browsers read a backslash after the slash as another site.
      ['/', 'evil'].join('\\'),
      'https://evil.example.com',
      7,
      null,
    ]) {
      expect(safePath(bad)).toBe('/');
    }
  });
});

describe('push', () => {
  test('shows the message with its tag and page', async () => {
    const { s, shown } = scope();
    const message = { tag: 'n1', title: 'ManQI', body: 'WO-1 assigned', url: '/work-orders/1' };
    const { e, done } = event<Omit<PushEventLike, 'waitUntil'>>({
      data: { text: () => JSON.stringify(message) },
    });
    onPush(s, e);
    await done();
    expect(shown).toEqual([
      {
        title: 'ManQI',
        options: {
          body: 'WO-1 assigned',
          tag: 'n1',
          icon: '/icons/icon-192.png',
          data: { url: '/work-orders/1' },
        },
      },
    ]);
  });

  test('an unreadable or empty push still shows something, opening the list', async () => {
    for (const data of [null, { text: () => '{nope' }, { text: () => '{"title":1}' }]) {
      const { s, shown } = scope();
      const { e, done } = event<Omit<PushEventLike, 'waitUntil'>>({ data });
      onPush(s, e);
      await done();
      expect(shown).toEqual([
        {
          title: 'ManQI',
          options: {
            body: '',
            tag: 'manqi',
            icon: '/icons/icon-192.png',
            data: { url: '/notifications' },
          },
        },
      ]);
    }
  });

  test('a missing tag and a foreign url are replaced', async () => {
    const { s, shown } = scope();
    const { e, done } = event<Omit<PushEventLike, 'waitUntil'>>({
      data: { text: () => JSON.stringify({ title: 'T', body: 'B', url: '//evil.example.com' }) },
    });
    onPush(s, e);
    await done();
    expect(shown[0]?.options).toEqual({
      body: 'B',
      tag: 'manqi',
      icon: '/icons/icon-192.png',
      data: { url: '/' },
    });
  });
});

describe('notification click', () => {
  function click(url: unknown) {
    const close = vi.fn();
    const ev = event<Omit<NotificationClickLike, 'waitUntil'>>({
      notification: { data: { url }, close },
    });
    return { ...ev, close };
  }

  test('focuses an open ManQI window and navigates it', async () => {
    const win = {
      url: `${ORIGIN}/my-work`,
      focus: vi.fn(async () => {}),
      navigate: vi.fn(async () => {}),
    };
    const other = { url: 'https://other.example.com/', focus: vi.fn(), navigate: vi.fn() };
    const { s, opened } = scope([other, win]);
    const { e, done, close } = click('/work-orders/1');
    onNotificationClick(s, e);
    await done();
    expect(close).toHaveBeenCalled();
    expect(other.focus).not.toHaveBeenCalled();
    expect(win.focus).toHaveBeenCalled();
    expect(win.navigate).toHaveBeenCalledWith(`${ORIGIN}/work-orders/1`);
    expect(opened).toEqual([]);
  });

  test('opens the page when no window can be navigated, or none is open', async () => {
    const uncontrolled = {
      url: `${ORIGIN}/`,
      focus: async () => {},
      navigate: async () => {
        throw new TypeError('not controlled');
      },
    };
    for (const windows of [[uncontrolled], []]) {
      const { s, opened } = scope(windows);
      const { e, done } = click('/requests/2');
      onNotificationClick(s, e);
      await done();
      expect(opened).toEqual([`${ORIGIN}/requests/2`]);
    }
    const { s, opened } = scope();
    const { e, done } = click(undefined);
    const noData = { ...e, notification: { data: null, close: () => {} } };
    onNotificationClick(s, noData);
    await done();
    expect(opened).toEqual([`${ORIGIN}/`]);
  });
});
