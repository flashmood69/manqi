// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { routes } from './router.tsx';

type Call = { url: string; init: RequestInit | undefined };

/**
 * Replaces fetch: GET /api/v1/setup answers `needed`; POST answers `post` (status, body).
 * After setup the admin is signed in, so /auth/me answers with a user.
 */
function mockFetch(needed: boolean | 'fail', post?: { status: number; body: unknown }) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url === '/api/v1/auth/me') {
      return new Response(
        JSON.stringify({
          user: {
            id: '019a8c7e-0000-7000-8000-0000000000e1',
            email: 'ada@example.test',
            name: 'Ada Admin',
            role: 'admin',
            site_ids: [],
            is_password_temporary: false,
          },
        }),
      );
    }
    if (init?.method === 'POST' && post) {
      return new Response(JSON.stringify(post.body), { status: post.status });
    }
    // Only the setup status; the dashboard the app opens afterwards is not part of this test.
    if (url !== '/api/v1/setup') return new Response('{}', { status: 404 });
    if (needed === 'fail') return new Response('{}', { status: 500 });
    return new Response(JSON.stringify({ needed }), { status: 200 });
  });
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderSetup() {
  const router = createMemoryRouter(routes, { initialEntries: ['/setup'] });
  render(<RouterProvider router={router} />);
  return router;
}

function fill(values: Partial<Record<string, string>>) {
  const labels: Record<string, string> = {
    token: 'Setup token',
    name: 'Your name',
    email: 'Email',
    password: 'Password',
    confirm: 'Repeat password',
  };
  for (const [key, value] of Object.entries(values)) {
    fireEvent.change(screen.getByLabelText(labels[key] as string), { target: { value } });
  }
}

const VALID = {
  token: 'tok-123',
  name: 'Ada Admin',
  email: 'ada@example.test',
  password: 'long-enough-pw',
  confirm: 'long-enough-pw',
};

function submit() {
  fireEvent.click(screen.getByRole('button', { name: 'Create administrator' }));
}

describe('SetupPage', () => {
  test('shows the form when setup is needed, outside the app shell', async () => {
    mockFetch(true);
    renderSetup();
    expect(await screen.findByLabelText('Setup token')).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Main navigation' })).toBeNull();
  });

  test('says setup is complete when it is not needed', async () => {
    mockFetch(false);
    renderSetup();
    expect(await screen.findByText('Setup is complete')).toBeTruthy();
  });

  test('shows an error when the status cannot be loaded', async () => {
    mockFetch('fail');
    renderSetup();
    expect((await screen.findByRole('alert')).textContent).toContain('Setup failed');
  });

  test('checks password length and confirmation before sending', async () => {
    const calls = mockFetch(true);
    renderSetup();
    await screen.findByLabelText('Setup token');

    fill({ ...VALID, password: 'short', confirm: 'short' });
    submit();
    expect(screen.getByRole('alert').textContent).toBe(
      'The password must be at least 12 characters.',
    );

    fill({ password: 'long-enough-pw', confirm: 'something-else' });
    submit();
    expect(screen.getByRole('alert').textContent).toBe('The passwords do not match.');
    expect(calls.filter((c) => c.init?.method === 'POST')).toEqual([]);
  });

  test('sends the setup request and opens ManQI on success', async () => {
    const calls = mockFetch(true, { status: 201, body: { user: {} } });
    const router = renderSetup();
    await screen.findByLabelText('Setup token');
    fill(VALID);
    submit();

    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/'));
    const post = calls.find((c) => c.init?.method === 'POST');
    expect(post?.url).toBe('/api/v1/setup');
    const sent = JSON.parse(String(post?.init?.body));
    expect(sent).toEqual({
      op_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      setup_token: 'tok-123',
      name: 'Ada Admin',
      email: 'ada@example.test',
      password: 'long-enough-pw',
    });
  });

  test('a wrong token shows a message and keeps the form', async () => {
    mockFetch(true, { status: 403, body: { error: { code: 'FORBIDDEN' } } });
    renderSetup();
    await screen.findByLabelText('Setup token');
    fill(VALID);
    submit();
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The setup token is wrong. Copy it again from the server log.',
    );
    expect(screen.getByLabelText('Setup token')).toBeTruthy();
  });

  test('validation and unknown errors have their own messages', async () => {
    mockFetch(true, { status: 400, body: { error: { code: 'VALIDATION_FAILED' } } });
    renderSetup();
    await screen.findByLabelText('Setup token');
    fill(VALID);
    submit();
    expect((await screen.findByRole('alert')).textContent).toContain('Check the fields');
  });

  test('if someone else finished setup meanwhile, shows that it is complete', async () => {
    mockFetch(true, { status: 409, body: { error: { code: 'SETUP_COMPLETE' } } });
    renderSetup();
    await screen.findByLabelText('Setup token');
    fill(VALID);
    submit();
    expect(await screen.findByText('Setup is complete')).toBeTruthy();
  });

  test('a network failure shows the generic error', async () => {
    mockFetch(true);
    renderSetup();
    await screen.findByLabelText('Setup token');
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    fill(VALID);
    submit();
    expect((await screen.findByRole('alert')).textContent).toContain('Setup failed');
  });
});
