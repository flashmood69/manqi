// The app-shell cache of the service worker (DECISIONS B-69 option b, B-76), apart from the
// worker so it can be tested. The production build lists the files of dist/web and a version
// made from their contents (vite.sw.config.ts); the worker stores them at install in a cache
// named after that version and deletes older versions' caches at activation.
//
// What is answered from the cache (everything else goes to the network untouched):
// - files of the list (hashed /assets/*, icons, manifest): cache first, network if missing;
// - page loads (navigations): network first; without a network, the cached index.html, so the
//   app shell opens. Data is never cached here: /api and /health are not touched (offline data
//   is the IndexedDB store of M11).
//
// The DOM type library has no service-worker types (see push/sw-handlers.ts), so the few
// shapes used here are declared locally.

export const CACHE_PREFIX = 'manqi-shell-';
export const SHELL_PAGE = '/index.html';

export type CacheLike = {
  addAll: (urls: readonly string[]) => Promise<void>;
  match: (url: string) => Promise<Response | undefined>;
};
export type CacheStorageLike = {
  open: (name: string) => Promise<CacheLike>;
  keys: () => Promise<readonly string[]>;
  delete: (name: string) => Promise<boolean>;
};
export type ShellScope = {
  origin: string;
  version: string;
  /** Paths of the cached files, each starting with `/`. Empty in development. */
  files: ReadonlySet<string>;
  caches: CacheStorageLike;
  fetch: (request: RequestLike) => Promise<Response>;
};
export type RequestLike = { method: string; url: string; mode: string };
export type FetchEventLike = {
  request: RequestLike;
  respondWith: (response: Promise<Response>) => void;
};

export function cacheName(version: string): string {
  return `${CACHE_PREFIX}${version}`;
}

/**
 * Which built files (paths relative to dist/web, `/`-separated) the worker caches: the page,
 * the manifest, the icons and the hashed assets. Not the worker itself, source maps or
 * anything else. Sorted, each with a leading `/`.
 */
export function shellFiles(paths: readonly string[]): string[] {
  return paths
    .filter(
      (p) =>
        p === 'index.html' ||
        p === 'manifest.webmanifest' ||
        ((p.startsWith('assets/') || p.startsWith('icons/')) && !p.endsWith('.map')),
    )
    .map((p) => `/${p}`)
    .sort();
}

/** At install: stores every file of this version. Nothing in development. */
export async function installShell(scope: ShellScope): Promise<void> {
  if (scope.files.size === 0) return;
  const cache = await scope.caches.open(cacheName(scope.version));
  await cache.addAll([...scope.files]);
}

/** At activation: deletes the shell caches of other versions (never other caches). */
export async function removeOldShells(scope: ShellScope): Promise<void> {
  const current = cacheName(scope.version);
  for (const name of await scope.caches.keys()) {
    if (name.startsWith(CACHE_PREFIX) && name !== current) await scope.caches.delete(name);
  }
}

export type Route = 'page' | 'file' | null;

/** How a request is answered; `null` = not at all (the browser fetches it as usual). */
export function route(scope: ShellScope, request: RequestLike): Route {
  if (scope.files.size === 0 || request.method !== 'GET') return null;
  const url = new URL(request.url);
  if (url.origin !== scope.origin) return null;
  const { pathname } = url;
  if (pathname === '/api' || pathname.startsWith('/api/')) return null;
  if (pathname === '/health' || pathname.startsWith('/health/')) return null;
  if (request.mode === 'navigate') return 'page';
  return scope.files.has(pathname) ? 'file' : null;
}

async function cached(scope: ShellScope, path: string): Promise<Response | undefined> {
  const cache = await scope.caches.open(cacheName(scope.version));
  return cache.match(path);
}

async function page(scope: ShellScope, request: RequestLike): Promise<Response> {
  try {
    return await scope.fetch(request);
  } catch (err) {
    const shell = await cached(scope, SHELL_PAGE);
    if (shell) return shell;
    throw err;
  }
}

async function file(scope: ShellScope, request: RequestLike): Promise<Response> {
  const hit = await cached(scope, new URL(request.url).pathname);
  return hit ?? scope.fetch(request);
}

export function onFetch(scope: ShellScope, event: FetchEventLike): void {
  const kind = route(scope, event.request);
  if (kind === 'page') event.respondWith(page(scope, event.request));
  else if (kind === 'file') event.respondWith(file(scope, event.request));
}
