// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { apiError, json, renderApp } from './testing.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Call = { url: string; method: string; body: unknown };

/** A session with a temporary password until POST /auth/password succeeds. */
function server(options: { temporary?: boolean; password?: Response; signedIn?: boolean } = {}) {
  const calls: Call[] = [];
  let temporary = options.temporary ?? true;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url === '/api/v1/auth/me') {
      if (options.signedIn === false) return apiError(401, 'UNAUTHENTICATED');
      return json({
        user: {
          id: '019a8c7e-0000-7000-8000-0000000000e1',
          email: 'tess@example.test',
          name: 'Tess',
          role: 'technician',
          site_ids: [],
          is_password_temporary: temporary,
        },
      });
    }
    if (url === '/api/v1/auth/password') {
      const res = options.password ?? json({ user: {} });
      if (res.ok) temporary = false;
      return res;
    }
    if (url === '/api/v1/setup') return json({ needed: false });
    // Anything else (e.g. the dashboard the app opens afterwards) is not part of this test.
    return apiError(404, 'NOT_FOUND');
  });
  return calls;
}

function fill(current: string, next: string, confirm = next) {
  fireEvent.change(screen.getByLabelText('Current password'), { target: { value: current } });
  fireEvent.change(screen.getByLabelText('New password'), { target: { value: next } });
  fireEvent.change(screen.getByLabelText('Repeat new password'), { target: { value: confirm } });
  fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
}

describe('temporary passwords (B-21)', () => {
  test('a user with a temporary password is sent to change it, from any page', async () => {
    server();
    const router = renderApp('/assets');
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/change-password'));
    expect(await screen.findByText(/Your password is temporary/)).toBeTruthy();
  });

  test('after changing it the app opens', async () => {
    const calls = server();
    const router = renderApp('/change-password');
    await screen.findByText(/Your password is temporary/);
    fill('temporary-pass-1', 'my-own-password-1');
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      current_password: 'temporary-pass-1',
      new_password: 'my-own-password-1',
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Dashboard' })).toBeTruthy();
    // The dashboard's own request has answered (here: not found) and the page still stands.
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The data could not be loaded. Try again.',
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeTruthy();
  });
});

describe('ChangePasswordPage', () => {
  test('checks length, confirmation and difference before sending', async () => {
    const calls = server({ temporary: false });
    renderApp('/change-password');
    await screen.findByLabelText('Current password');
    await vi.waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Change password' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fill('old-password-1', 'short');
    expect(screen.getByRole('alert').textContent).toBe(
      'The password must be at least 12 characters.',
    );
    fill('old-password-1', 'long-enough-pw', 'different-pw-1');
    expect(screen.getByRole('alert').textContent).toBe('The passwords do not match.');
    fill('same-password-1', 'same-password-1');
    expect(screen.getByRole('alert').textContent).toBe(
      'The new password must differ from the current one.',
    );
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  test('a wrong current password, a network error and other failures are explained', async () => {
    server({ temporary: false, password: apiError(400, 'WRONG_PASSWORD') });
    renderApp('/change-password');
    await vi.waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Change password' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fill('not-it-at-all', 'my-own-password-1');
    expect((await screen.findByRole('alert')).textContent).toBe('The current password is wrong.');
    cleanup();

    server({ temporary: false, password: apiError(500, 'INTERNAL_ERROR') });
    renderApp('/change-password');
    await vi.waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Change password' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fill('old-password-1', 'my-own-password-1');
    expect((await screen.findByRole('alert')).textContent).toBe('Saving failed. Try again.');
  });

  test('signed out, it goes to sign-in and comes back', async () => {
    server({ signedIn: false });
    const router = renderApp('/change-password');
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe('?next=%2Fchange-password');
  });

  test('the account area links to it', async () => {
    server({ temporary: false });
    const router = renderApp('/');
    fireEvent.click(await screen.findByRole('link', { name: 'Change password' }));
    expect(router.state.location.pathname).toBe('/change-password');
  });
});
