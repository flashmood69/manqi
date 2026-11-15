// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { routes } from './router.tsx';

const USER = {
  id: '019a8c7e-0000-7000-8000-0000000000e1',
  email: 'ada@example.test',
  name: 'Ada Admin',
  role: 'admin',
  site_ids: [],
  is_password_temporary: false,
};

type Options = {
  /** GET /api/v1/setup → needed (or a failure). */
  setupNeeded?: boolean | 'fail';
  /** Whether /auth/me reports a signed-in user. */
  signedIn?: boolean;
  /** POST /auth/login answer. */
  login?: { status: number; body: unknown } | 'network';
};

type Call = { url: string; method: string; body: unknown };

function mockServer(options: Options = {}) {
  const calls: Call[] = [];
  let signedIn = options.signedIn ?? false;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url === '/api/v1/setup') {
      if (options.setupNeeded === 'fail') throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify({ needed: options.setupNeeded ?? false }));
    }
    if (url === '/api/v1/auth/me') {
      return signedIn
        ? new Response(JSON.stringify({ user: USER }))
        : new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED' } }), { status: 401 });
    }
    if (url === '/api/v1/auth/login') {
      const login = options.login ?? { status: 200, body: { user: USER } };
      if (login === 'network') throw new TypeError('Failed to fetch');
      if (login.status === 200) signedIn = true;
      return new Response(JSON.stringify(login.body), { status: login.status });
    }
    return new Response('{}', { status: 404 });
  });
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
}

async function signIn(email = 'ada@example.test', password = 'secret-password') {
  fireEvent.change(await screen.findByLabelText('Email'), { target: { value: email } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('signed out', () => {
  test('a protected page redirects to sign-in, remembering where to return', async () => {
    mockServer();
    const router = renderAt('/assets?site=A');
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe('?next=%2Fassets%3Fsite%3DA');
    expect(await screen.findByRole('heading', { name: 'Sign in to ManQI' })).toBeTruthy();
  });

  test('the dashboard redirects to /login without a next parameter', async () => {
    mockServer();
    const router = renderAt('/');
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe('');
  });

  test('a loading message is shown while the session is checked', async () => {
    mockServer();
    renderAt('/assets');
    expect(screen.getByText('Loading…')).toBeTruthy();
    await screen.findByRole('heading', { name: 'Sign in to ManQI' });
  });

  test('if the session check fails, an error is shown instead of the shell', async () => {
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 500 }));
    renderAt('/assets');
    expect((await screen.findByRole('alert')).textContent).toContain('Sign-in failed');
  });
});

describe('LoginPage', () => {
  test('signs in and returns to the remembered page', async () => {
    const calls = mockServer();
    const router = renderAt('/login?next=%2Fassets');
    await signIn('ada@example.test', 'secret-password');
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/assets'));
    expect(calls).toContainEqual({
      url: '/api/v1/auth/login',
      method: 'POST',
      body: { email: 'ada@example.test', password: 'secret-password' },
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Assets' })).toBeTruthy();
  });

  test('ignores a next parameter that points to another site', async () => {
    mockServer();
    const router = renderAt('/login?next=%2F%2Fevil.example');
    await signIn();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  test('wrong credentials and the rate limit have their own messages', async () => {
    mockServer({ login: { status: 401, body: { error: { code: 'INVALID_CREDENTIALS' } } } });
    renderAt('/login');
    await signIn();
    expect((await screen.findByRole('alert')).textContent).toBe('Email or password is wrong.');
    cleanup();

    mockServer({ login: { status: 429, body: { error: { code: 'RATE_LIMITED' } } } });
    renderAt('/login');
    await signIn();
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Too many sign-in attempts. Wait 15 minutes and try again.',
    );
  });

  test('server and network failures show the generic message', async () => {
    mockServer({ login: { status: 500, body: 'not json' } });
    renderAt('/login');
    await signIn();
    expect((await screen.findByRole('alert')).textContent).toContain('Sign-in failed');
    cleanup();

    mockServer({ login: 'network' });
    renderAt('/login');
    await signIn();
    expect((await screen.findByRole('alert')).textContent).toContain('Sign-in failed');
  });

  test('on a new install (setup needed) it forwards to /setup', async () => {
    mockServer({ setupNeeded: true });
    const router = renderAt('/login');
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/setup'));
  });

  test('an already signed-in user goes straight on', async () => {
    mockServer({ signedIn: true });
    const router = renderAt('/login?next=%2Fparts');
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/parts'));
  });

  test('if the checks fail (offline), the form stays usable', async () => {
    mockServer({ setupNeeded: 'fail' });
    const router = renderAt('/login');
    expect(await screen.findByLabelText('Email')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/login');
  });
});
