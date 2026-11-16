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
export type FakeHandler = (req: FakeRequest) => Response | Promise<Response> | undefined;

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

export function apiError(status: number, code: string, details: Record<string, unknown> = {}) {
  return json({ error: { code, message: code, details } }, status);
}

/**
 * Stubs fetch: /auth/me answers a user of `role` assigned to `options.siteIds`; everything else
 * goes to `handler`.
 */
export function fakeServer(
  role: UserRole,
  handler: FakeHandler = () => undefined,
  options: { siteIds?: string[] } = {},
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
  return requests;
}

export function renderApp(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
}
