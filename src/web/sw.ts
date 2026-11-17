// The service worker, built to /sw.js (`npm run build:web`, vite.sw.config.ts; served from
// src/web/sw.ts by the dev server). Web Push (DECISIONS B-68) and the app-shell cache (B-76).
// The handlers live in push/sw-handlers.ts and sw-cache.ts.

import {
  type ExtendableEvent,
  type NotificationClickLike,
  onNotificationClick,
  onPush,
  type PushEventLike,
  type WindowClientLike,
  type WorkerScope,
} from './push/sw-handlers.ts';
import {
  type CacheStorageLike,
  type FetchEventLike,
  installShell,
  onFetch,
  type RequestLike,
  removeOldShells,
  type ShellScope,
} from './sw-cache.ts';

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
  caches: CacheStorageLike;
  fetch: (request: RequestLike) => Promise<Response>;
};

const sw = self as unknown as ServiceWorkerSelf;

const scope: WorkerScope = {
  origin: sw.location.origin,
  showNotification: (title, options) => sw.registration.showNotification(title, options),
  windows: () => sw.clients.matchAll({ type: 'window', includeUncontrolled: true }),
  openWindow: (url) => sw.clients.openWindow(url),
};

// Set by the production build (vite.sw.config.ts): the files of dist/web to cache and a version
// made from their contents. Unset in development, where nothing is cached.
const shell: ShellScope = {
  origin: sw.location.origin,
  version: import.meta.env.MANQI_SHELL_VERSION ?? 'dev',
  files: new Set<string>(import.meta.env.MANQI_SHELL_FILES ?? []),
  caches: sw.caches,
  fetch: (request) => sw.fetch(request),
};

// A new version stores its files, then takes over at once and drops the older caches. A page
// still open on the old version loads its remaining files from the network.
sw.addEventListener('install', (event: ExtendableEvent) => {
  event.waitUntil(installShell(shell).then(() => sw.skipWaiting()));
});
sw.addEventListener('activate', (event: ExtendableEvent) => {
  event.waitUntil(removeOldShells(shell).then(() => sw.clients.claim()));
});
sw.addEventListener('fetch', (event: FetchEventLike) => onFetch(shell, event));
sw.addEventListener('push', (event: PushEventLike) => onPush(scope, event));
sw.addEventListener('notificationclick', (event: NotificationClickLike) =>
  onNotificationClick(scope, event),
);
