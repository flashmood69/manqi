// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { User } from '../../shared/schemas/users.ts';
import { apiError, type FakeRequest, fakeServer, json, renderApp } from '../testing.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SITE_A = { id: '019a8c7e-0000-7000-8000-00000000000a', code: 'ALPHA', name: 'Alpha' };
const SITE_B = { id: '019a8c7e-0000-7000-8000-00000000000b', code: 'BRAVO', name: 'Bravo' };
/** The signed-in admin from fakeServer(). */
const ME = '019a8c7e-0000-7000-8000-0000000000e1';

function user(overrides: Partial<User> = {}): User {
  return {
    id: crypto.randomUUID(),
    email: 'tess@example.test',
    name: 'Tess Technician',
    role: 'technician',
    site_ids: [SITE_A.id],
    is_password_temporary: false,
    disabled_at: null,
    sso_linked: false,
    version: 1,
    created_at: '2026-11-15T09:00:00.000Z',
    updated_at: '2026-11-15T09:00:00.000Z',
    ...overrides,
  };
}

function usersServer(initial: User[], onWrite?: (req: FakeRequest) => Response | undefined) {
  let users = [...initial];
  return fakeServer('admin', (req) => {
    if (req.method === 'GET' && req.url.startsWith('/api/v1/sites?')) {
      return json({ items: [SITE_A, SITE_B], total: 2 });
    }
    if (req.method === 'GET' && req.url.startsWith('/api/v1/users?')) {
      const params = new URL(req.url, 'http://x').searchParams;
      const q = params.get('q')?.toLowerCase();
      const items = users.filter(
        (u) =>
          (!q || u.name.toLowerCase().includes(q) || u.email.includes(q)) &&
          (!params.get('role') || u.role === params.get('role')) &&
          (params.get('status') === 'all' ||
            (params.get('status') === 'disabled') === (u.disabled_at !== null)),
      );
      return json({ items, total: items.length });
    }
    const custom = onWrite?.(req);
    if (custom) return custom;
    if (req.method === 'POST' && req.url === '/api/v1/users') {
      const body = req.body as Partial<User>;
      const created = user({ ...body, is_password_temporary: true });
      users = [...users, created];
      return json(created, 201);
    }
    const action = req.url.match(
      /^\/api\/v1\/users\/(.+)\/(disable|enable|temporary-password|sso-unlink)$/,
    );
    if (req.method === 'POST' && action) {
      users = users.map((u) =>
        u.id !== action[1]
          ? u
          : action[2] === 'temporary-password'
            ? { ...u, is_password_temporary: true }
            : action[2] === 'sso-unlink'
              ? { ...u, sso_linked: false }
              : { ...u, disabled_at: action[2] === 'disable' ? '2026-11-15T10:00:00.000Z' : null },
      );
      return json(users.find((u) => u.id === action[1]));
    }
    if (req.method === 'PATCH') {
      const id = req.url.split('/').pop();
      users = users.map((u) =>
        u.id === id ? { ...u, ...(req.body as object), version: u.version + 1 } : u,
      );
      return json(users.find((u) => u.id === id));
    }
    return undefined;
  });
}

describe('Admin › Users', () => {
  test('lists users with role, site codes and status', async () => {
    usersServer([
      user(),
      user({ name: 'Ada Admin', role: 'admin', site_ids: [], email: 'ada@example.test' }),
      user({ name: 'Temp Person', is_password_temporary: true, email: 'temp@example.test' }),
    ]);
    renderApp('/admin/users');
    const row = (await screen.findByText('Tess Technician')).closest('tr') as HTMLElement;
    expect(within(row).getByText('Technician')).toBeTruthy();
    expect(within(row).getByText('ALPHA')).toBeTruthy();
    const adminRow = screen.getByText('Ada Admin').closest('tr') as HTMLElement;
    expect(within(adminRow).getByText('—')).toBeTruthy();
    const tempRow = screen.getByText('Temp Person').closest('tr') as HTMLElement;
    expect(within(tempRow).getByText('Temporary password')).toBeTruthy();
  });

  test('search and filters go to the server', async () => {
    const requests = usersServer([
      user(),
      user({ name: 'Mia Manager', role: 'manager', email: 'mia@example.test' }),
    ]);
    renderApp('/admin/users');
    await screen.findByText('Mia Manager');
    fireEvent.change(screen.getByLabelText('Search name or email'), { target: { value: 'tess' } });
    await vi.waitFor(() => expect(screen.queryByText('Mia Manager')).toBeNull());
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'disabled' } });
    expect(await screen.findByText('No users match.')).toBeTruthy();
    const last = requests.filter((r) => r.url.startsWith('/api/v1/users?')).at(-1);
    expect(last?.url).toContain('status=disabled');
    expect(last?.url).toContain('q=tess');
  });

  test('creates a user with a generated temporary password and chosen sites', async () => {
    const requests = usersServer([]);
    renderApp('/admin/users');
    fireEvent.click(await screen.findByRole('button', { name: 'Add user' }));
    const dialog = screen.getByRole('dialog', { name: 'New user' });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Nina New' } });
    fireEvent.change(within(dialog).getByLabelText('Email'), {
      target: { value: 'nina@example.test' },
    });
    fireEvent.change(within(dialog).getByLabelText('Role'), { target: { value: 'manager' } });
    fireEvent.click(await within(dialog).findByLabelText('BRAVO · Bravo'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Generate' }));
    const password = (within(dialog).getByLabelText('Temporary password') as HTMLInputElement)
      .value;
    expect(password).toHaveLength(16);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Nina New')).toBeTruthy();
    expect(requests.find((r) => r.method === 'POST')?.body).toEqual({
      op_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      email: 'nina@example.test',
      name: 'Nina New',
      role: 'manager',
      site_ids: [SITE_B.id],
      temporary_password: password,
    });
  });

  test('administrators get no site choice', async () => {
    usersServer([]);
    renderApp('/admin/users');
    fireEvent.click(await screen.findByRole('button', { name: 'Add user' }));
    const dialog = screen.getByRole('dialog', { name: 'New user' });
    fireEvent.change(within(dialog).getByLabelText('Role'), { target: { value: 'admin' } });
    expect(within(dialog).getByText('Administrators work on every site.')).toBeTruthy();
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
  });

  test('editing sends version, role and sites; server rules are explained', async () => {
    const tess = user();
    const requests = usersServer([tess], (req) =>
      req.method === 'PATCH' ? apiError(409, 'EMAIL_TAKEN') : undefined,
    );
    renderApp('/admin/users');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Tess Technician' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit Tess Technician' });
    expect(within(dialog).queryByLabelText('Temporary password')).toBeNull();
    fireEvent.click(await within(dialog).findByLabelText('BRAVO · Bravo'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'Another user already has this email.',
    );
    expect(requests.find((r) => r.method === 'PATCH')?.body).toEqual({
      version: 1,
      email: tess.email,
      name: tess.name,
      role: 'technician',
      site_ids: [SITE_A.id, SITE_B.id],
    });
  });

  test('disable and enable; the own account cannot be disabled from the list', async () => {
    usersServer([
      user(),
      user({ id: ME, name: 'Me Myself', role: 'admin', site_ids: [], email: 'me@example.test' }),
    ]);
    renderApp('/admin/users');
    const meButton = await screen.findByRole('button', { name: 'Disable Me Myself' });
    expect((meButton as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Disable Tess Technician' }));
    await vi.waitFor(() => expect(screen.queryByText('Tess Technician')).toBeNull());
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'all' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Enable Tess Technician' }));
    expect(await screen.findByRole('button', { name: 'Disable Tess Technician' })).toBeTruthy();
  });

  test('a user linked to single sign-on can be unlinked (B-103 point 6)', async () => {
    const requests = usersServer([
      user({ sso_linked: true }),
      user({ name: 'Una Unlinked', email: 'una@example.test' }),
    ]);
    renderApp('/admin/users');
    expect(await screen.findByText('Linked to a single sign-on account')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Unlink Una Unlinked' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Unlink Tess Technician' }));
    expect(
      await screen.findByText(
        'Unlinked. The next single sign-on matches this user by email again.',
      ),
    ).toBeTruthy();
    await vi.waitFor(() =>
      expect(screen.queryByText('Linked to a single sign-on account')).toBeNull(),
    );
    expect(requests.filter((r) => r.url.endsWith('/sso-unlink'))).toHaveLength(1);
  });

  test('refusals from the lockout rules are shown', async () => {
    for (const [code, text] of [
      ['LAST_ADMIN', 'At least one enabled administrator must remain.'],
      ['CANNOT_CHANGE_SELF', 'You cannot disable your own account or change your own role.'],
    ] as const) {
      usersServer([user()], (req) =>
        req.url.endsWith('/disable') ? apiError(409, code) : undefined,
      );
      renderApp('/admin/users');
      fireEvent.click(await screen.findByRole('button', { name: 'Disable Tess Technician' }));
      expect((await screen.findByRole('alert')).textContent).toBe(text);
      cleanup();
    }
  });

  test('sets a temporary password', async () => {
    const tess = user();
    const requests = usersServer([tess]);
    renderApp('/admin/users');
    fireEvent.click(await screen.findByRole('button', { name: 'Set password Tess Technician' }));
    const dialog = screen.getByRole('dialog', { name: 'Temporary password for Tess Technician' });
    expect(within(dialog).getByText(/signed out everywhere/)).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Temporary password'), {
      target: { value: 'typed-by-admin-1' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requests.find((r) => r.url.endsWith('/temporary-password'))?.body).toEqual({
      password: 'typed-by-admin-1',
    });
    expect(await screen.findByText('Temporary password')).toBeTruthy();
  });

  test('a short temporary password is refused by the server and explained', async () => {
    usersServer([user()], (req) =>
      req.url.endsWith('/temporary-password') ? apiError(400, 'VALIDATION_FAILED') : undefined,
    );
    renderApp('/admin/users');
    fireEvent.click(await screen.findByRole('button', { name: 'Set password Tess Technician' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('not valid');
  });

  test('managers are told the page is not for them, and nothing is loaded', async () => {
    const requests = fakeServer('manager');
    renderApp('/admin/users');
    expect(await screen.findByText('You do not have access to this page.')).toBeTruthy();
    expect(requests.some((r) => r.url.startsWith('/api/v1/users'))).toBe(false);
  });
});
