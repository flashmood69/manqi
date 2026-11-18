// Helpers for component tests: render the app at a path with a fake /api/v1 behind fetch.
// Only for tests (imported by *.test.tsx files).

import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { vi } from 'vitest';
import type { UserRole } from '../shared/domain/permissions.ts';
import { routes } from './router.tsx';

/** `body`: parsed JSON, or the raw body (e.g. a Blob upload) as sent. */
export type FakeRequest = { method: string; url: string; body: unknown };
/** Answers a request, or returns undefined to fall through to 404. */
export type FakeHandler = (
  req: FakeRequest,
) => Response | Promise<Response | undefined> | undefined;

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

export function apiError(status: number, code: string, details: Record<string, unknown> = {}) {
  return json({ error: { code, message: code, details } }, status);
}

/**
 * Stubs fetch: /auth/me answers a user of `role` assigned to `options.siteIds` (or `options.me`
 * answers it, e.g. with no connection); everything else goes to `handler`.
 */
export function fakeServer(
  role: UserRole,
  handler: FakeHandler = () => undefined,
  options: {
    siteIds?: string[];
    me?: (req: FakeRequest) => Response | Promise<Response> | undefined;
  } = {},
) {
  const requests: FakeRequest[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const req: FakeRequest = {
      method: init?.method ?? 'GET',
      url,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : (init?.body ?? undefined),
    };
    requests.push(req);
    if (url === '/api/v1/auth/me') {
      const own = await options.me?.(req);
      if (own) return own;
      return json({
        user: {
          id: '019a8c7e-0000-7000-8000-0000000000e1',
          email: `${role}@example.test`,
          name: `Test ${role}`,
          role,
          site_ids: options.siteIds ?? [],
          is_password_temporary: false,
        },
      });
    }
    return (await handler(req)) ?? apiError(404, 'NOT_FOUND');
  });
  // Uploads use XMLHttpRequest for progress (uploadFile): send them through the same fake.
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  return requests;
}

/** An XMLHttpRequest that answers through the stubbed fetch, with one progress event at 100 %. */
class FakeXhr {
  status = 0;
  responseText = '';
  upload: { onprogress: ((event: Partial<ProgressEvent>) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  private method = 'GET';
  private url = '';
  private headers: Record<string, string> = {};
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send(body: Blob) {
    void (async () => {
      try {
        const res = await fetch(this.url, { method: this.method, headers: this.headers, body });
        this.upload.onprogress?.({ lengthComputable: true, loaded: body.size, total: body.size });
        this.status = res.status;
        this.responseText = await res.text();
        this.onload?.();
      } catch {
        this.onerror?.();
      }
    })();
  }
}

export function renderApp(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
}
