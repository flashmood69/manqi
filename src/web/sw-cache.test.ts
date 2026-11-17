import { describe, expect, it, vi } from 'vitest';
import {
  type CacheLike,
  cacheName,
  type FetchEventLike,
  installShell,
  onFetch,
  type RequestLike,
  removeOldShells,
  route,
  type ShellScope,
  shellFiles,
} from './sw-cache.ts';

const ORIGIN = 'https://manqi.example.test';
const FILES = ['/index.html', '/assets/index-abc.js', '/icons/icon-192.png'];

function fakeScope(options: { files?: string[]; stored?: Record<string, string[]> } = {}) {
  const stored = new Map<string, Map<string, Response>>();
  for (const [name, paths] of Object.entries(options.stored ?? {})) {
    stored.set(name, new Map(paths.map((p) => [p, new Response(`cached ${p}`)])));
  }
  const fetch = vi.fn(async (request: RequestLike) => new Response(`network ${request.url}`));
  const scope: ShellScope = {
    origin: ORIGIN,
    version: 'v2',
    files: new Set(options.files ?? FILES),
    fetch,
    caches: {
      open: async (name) => {
        const entries = stored.get(name) ?? new Map<string, Response>();
        stored.set(name, entries);
        const cache: CacheLike = {
          addAll: async (urls) => {
            for (const url of urls) entries.set(url, new Response(`cached ${url}`));
          },
          match: async (url) => entries.get(url)?.clone(),
        };
        return cache;
      },
      keys: async () => [...stored.keys()],
      delete: async (name) => stored.delete(name),
    },
  };
  return { scope, stored, fetch };
}

function request(path: string, init: Partial<RequestLike> = {}): RequestLike {
  return { method: 'GET', mode: 'cors', url: new URL(path, ORIGIN).href, ...init };
}

/** Runs onFetch; the response, or null when the worker left the request to the browser. */
async function answer(scope: ShellScope, req: RequestLike): Promise<Response | null> {
  let response: Promise<Response> | null = null;
  const event: FetchEventLike = { request: req, respondWith: (r) => (response = r) };
  onFetch(scope, event);
  return response;
}

describe('shellFiles', () => {
  it('keeps the page, manifest, icons and assets, sorted with a leading slash', () => {
    expect(
      shellFiles([
        'sw.js',
        'index.html',
        'manifest.webmanifest',
        'assets/index-abc.js',
        'assets/index-abc.js.map',
        'icons/icon-192.png',
        'other.html',
      ]),
    ).toEqual([
      '/assets/index-abc.js',
      '/icons/icon-192.png',
      '/index.html',
      '/manifest.webmanifest',
    ]);
  });
});

describe('installShell / removeOldShells', () => {
  it('stores every file in the cache of this version', async () => {
    const { scope, stored } = fakeScope();
    await installShell(scope);
    expect([...(stored.get(cacheName('v2'))?.keys() ?? [])]).toEqual(FILES);
  });

  it('stores nothing in development (no files)', async () => {
    const { scope, stored } = fakeScope({ files: [] });
    await installShell(scope);
    expect(stored.size).toBe(0);
  });

  it('deletes the shell caches of other versions only', async () => {
    const { scope, stored } = fakeScope({
      stored: { 'manqi-shell-v1': [], 'manqi-shell-v2': [], 'something-else': [] },
    });
    await removeOldShells(scope);
    expect([...stored.keys()]).toEqual(['manqi-shell-v2', 'something-else']);
  });
});

describe('route', () => {
  const { scope } = fakeScope();

  it('answers page loads and listed files', () => {
    expect(route(scope, request('/work-orders/1', { mode: 'navigate' }))).toBe('page');
    expect(route(scope, request('/assets/index-abc.js'))).toBe('file');
  });

  it('never touches the API, health checks, other methods, other sites or unlisted files', () => {
    expect(route(scope, request('/api/v1/work-orders', { mode: 'navigate' }))).toBeNull();
    expect(route(scope, request('/api', { mode: 'navigate' }))).toBeNull();
    expect(route(scope, request('/health/ready'))).toBeNull();
    expect(route(scope, request('/health', { mode: 'navigate' }))).toBeNull();
    expect(route(scope, request('/index.html', { method: 'POST' }))).toBeNull();
    expect(route(scope, request('https://other.example.test/index.html'))).toBeNull();
    expect(route(scope, request('/sw.js'))).toBeNull();
  });

  it('answers nothing in development (no files)', () => {
    const dev = fakeScope({ files: [] }).scope;
    expect(route(dev, request('/', { mode: 'navigate' }))).toBeNull();
  });
});

describe('onFetch', () => {
  it('leaves unrouted requests to the browser', async () => {
    const { scope } = fakeScope();
    expect(await answer(scope, request('/api/v1/me'))).toBeNull();
  });

  it('loads pages from the network while it answers', async () => {
    const { scope } = fakeScope();
    await installShell(scope);
    const res = await answer(scope, request('/assets', { mode: 'navigate' }));
    expect(await res?.text()).toBe(`network ${ORIGIN}/assets`);
  });

  it('shows the cached app shell for a page load without a network', async () => {
    const { scope, fetch } = fakeScope();
    await installShell(scope);
    fetch.mockRejectedValue(new TypeError('Failed to fetch'));
    const res = await answer(scope, request('/work-orders/1', { mode: 'navigate' }));
    expect(await res?.text()).toBe('cached /index.html');
  });

  it('fails a page load without network and without a cached shell', async () => {
    const { scope, fetch } = fakeScope();
    fetch.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(answer(scope, request('/', { mode: 'navigate' }))).rejects.toThrow(
      'Failed to fetch',
    );
  });

  it('answers listed files from the cache, else from the network', async () => {
    const { scope, fetch } = fakeScope();
    const before = await answer(scope, request('/icons/icon-192.png'));
    expect(await before?.text()).toBe(`network ${ORIGIN}/icons/icon-192.png`);
    await installShell(scope);
    fetch.mockClear();
    const after = await answer(scope, request('/icons/icon-192.png'));
    expect(await after?.text()).toBe('cached /icons/icon-192.png');
    expect(fetch).not.toHaveBeenCalled();
  });
});
