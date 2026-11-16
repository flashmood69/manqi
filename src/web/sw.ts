// The service worker, built to /sw.js (`npm run build:web`, vite.sw.config.ts; served from
// src/web/sw.ts by the dev server). Web Push in M8 (DECISIONS B-68); M10 adds the app-shell
// cache. The handlers live in push/sw-handlers.ts.

import {
  type NotificationClickLike,
  onNotificationClick,
  onPush,
  type PushEventLike,
  type WindowClientLike,
  type WorkerScope,
} from './push/sw-handlers.ts';

/** The parts of ServiceWorkerGlobalScope used here (see sw-handlers.ts for why). */
type ServiceWorkerSelf = {
  location: Location;
  registration: ServiceWorkerRegistration;
  skipWaiting: () => Promise<void>;
  clients: {
    claim: () => Promise<void>;
    matchAll: (options: {
      type: 'window';
      includeUncontrolled: boolean;
    }) => Promise<WindowClientLike[]>;
    openWindow: (url: string) => Promise<unknown>;
  };
  addEventListener: (type: string, listener: (event: never) => void) => void;
};

const sw = self as unknown as ServiceWorkerSelf;

const scope: WorkerScope = {
  origin: sw.location.origin,
  showNotification: (title, options) => sw.registration.showNotification(title, options),
  windows: () => sw.clients.matchAll({ type: 'window', includeUncontrolled: true }),
  openWindow: (url) => sw.clients.openWindow(url),
};

// A new version takes over at once: there is no cache yet that could get out of step.
sw.addEventListener('install', () => {
  void sw.skipWaiting();
});
sw.addEventListener('activate', (event: { waitUntil: (p: Promise<unknown>) => void }) => {
  event.waitUntil(sw.clients.claim());
});
sw.addEventListener('push', (event: PushEventLike) => onPush(scope, event));
sw.addEventListener('notificationclick', (event: NotificationClickLike) =>
  onNotificationClick(scope, event),
);
