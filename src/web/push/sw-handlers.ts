// What the service worker does (DECISIONS B-68), apart from the worker so it can be tested.
// The worker shows each push as a system notification and, when it is clicked, brings ManQI to
// the front on the notification's page. The app-shell cache is in ../sw-cache.ts.
//
// The DOM type library has no service-worker events, and the WebWorker library conflicts with
// it in one TypeScript program, so the few shapes used here are declared locally.

import type { PushMessage } from '../../shared/schemas/push.ts';
import { safeNext } from '../lib/redirect.ts';

export type ExtendableEvent = { waitUntil: (promise: Promise<unknown>) => void };
export type PushEventLike = ExtendableEvent & { data: { text: () => string } | null };
export type NotificationClickLike = ExtendableEvent & {
  notification: { data: unknown; close: () => void };
};
export type WindowClientLike = {
  url: string;
  focus: () => Promise<unknown>;
  navigate: (url: string) => Promise<unknown>;
};
export type WorkerScope = {
  origin: string;
  showNotification: (
    title: string,
    options: { body: string; tag: string; icon: string; data: { url: string } },
  ) => Promise<void>;
  windows: () => Promise<readonly WindowClientLike[]>;
  openWindow: (url: string) => Promise<unknown>;
};

/** The app icon (public/icons, made by `npm run icons`). */
export const NOTIFICATION_ICON = '/icons/icon-192.png';

/** A same-site path of the app, or `/` for anything else (no open redirect). */
export function safePath(value: unknown): string {
  return typeof value === 'string' ? safeNext(value) : '/';
}

function parseMessage(text: string): PushMessage | null {
  try {
    const data = JSON.parse(text) as Partial<PushMessage>;
    if (typeof data.title !== 'string' || typeof data.body !== 'string') return null;
    return {
      title: data.title,
      body: data.body,
      tag: typeof data.tag === 'string' ? data.tag : 'manqi',
      url: safePath(data.url),
    };
  } catch {
    return null;
  }
}

export function onPush(scope: WorkerScope, event: PushEventLike): void {
  const message = event.data ? parseMessage(event.data.text()) : null;
  // Browsers require a visible notification for every push (userVisibleOnly).
  const shown = message ?? { title: 'ManQI', body: '', tag: 'manqi', url: '/notifications' };
  event.waitUntil(
    scope.showNotification(shown.title, {
      body: shown.body,
      tag: shown.tag,
      icon: NOTIFICATION_ICON,
      data: { url: shown.url },
    }),
  );
}

export function onNotificationClick(scope: WorkerScope, event: NotificationClickLike): void {
  event.notification.close();
  const data = event.notification.data as { url?: unknown } | null;
  const url = new URL(safePath(data?.url), scope.origin).href;
  event.waitUntil(
    (async () => {
      for (const client of await scope.windows()) {
        if (new URL(client.url).origin !== scope.origin) continue;
        await client.focus();
        try {
          await client.navigate(url);
        } catch {
          // A page the worker does not control cannot be navigated: open the target instead.
          await scope.openWindow(url);
        }
        return;
      }
      await scope.openWindow(url);
    })(),
  );
}
