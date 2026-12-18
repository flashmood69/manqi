// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ALL_SECTIONS } from '../navigation.ts';
import { routes } from '../router.tsx';

const USER = {
  id: '019a8c7e-0000-7000-8000-0000000000e1',
  email: 'tess@example.test',
  name: 'Tess Technician',
  role: 'technician',
  site_ids: [],
  is_password_temporary: false,
};

let requests: Array<{ url: string; method: string }>;
/** Role of the signed-in user for the next render (default: technician). */
let role = 'technician';

beforeEach(() => {
  requests = [];
  role = 'technician';
  let signedIn = true;
  // The shell needs a session: /auth/me answers with USER until logout.
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    requests.push({ url, method: init?.method ?? 'GET' });
    if (url === '/api/v1/auth/me') {
      return signedIn
        ? new Response(JSON.stringify({ user: { ...USER, role } }))
        : new Response('{}', { status: 401 });
    }
    if (url === '/api/v1/auth/logout') {
      signedIn = false;
      return new Response(null, { status: 204 });
    }
    // The sign-in page asks whether setup is needed.
    if (url === '/api/v1/setup') return new Response(JSON.stringify({ needed: false }));
    return new Response('{}', { status: 404 });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Renders the app at `path` and waits until the shell is shown (session loaded). */
async function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  await screen.findByRole('navigation', { name: 'Main navigation' });
  return router;
}

function linkNames(nav: HTMLElement): string[] {
  return within(nav)
    .getAllByRole('link')
    .map((a) => a.textContent ?? '');
}

describe('AppShell', () => {
  test('desktop sidebar lists every section in order; Admin only for admins', async () => {
    role = 'admin';
    await renderAt('/');
    const sidebar = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(linkNames(sidebar)).toEqual([
      'Dashboard',
      'Work orders',
      'Requests',
      'Assets',
      'Preventive maintenance',
      'Parts',
      'Alerts',
      'Reports',
      'Admin',
    ]);
  });

  test('a technician has no Admin entry', async () => {
    await renderAt('/');
    const sidebar = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(linkNames(sidebar)).not.toContain('Admin');
    expect(linkNames(sidebar)).toHaveLength(8);
  });

  test('a manager sees Admin (lookups)', async () => {
    role = 'manager';
    await renderAt('/');
    const sidebar = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(linkNames(sidebar)).toContain('Admin');
  });

  test('phone bar is technician-first, followed by More', async () => {
    await renderAt('/');
    const bar = screen.getByRole('navigation', { name: 'Quick navigation' });
    expect(linkNames(bar)).toEqual(['My work', 'Scan QR', 'Requests', 'Assets']);
    expect(within(bar).getByRole('button', { name: 'More' })).toBeTruthy();
  });

  test('marks the current section; the dashboard only at /', async () => {
    await renderAt('/work-orders');
    const sidebar = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(
      within(sidebar).getByRole('link', { name: 'Work orders' }).getAttribute('aria-current'),
    ).toBe('page');
    expect(
      within(sidebar).getByRole('link', { name: 'Dashboard' }).getAttribute('aria-current'),
    ).toBeNull();
  });

  test('every section has its own page (the alert log was the last placeholder, M13)', async () => {
    role = 'admin';
    for (const section of ALL_SECTIONS) {
      await renderAt(section.path);
      expect(screen.queryByText(/This section arrives in milestone/), section.path).toBeNull();
      cleanup();
    }
  });

  test('requesters have no Alerts entry (B-98)', async () => {
    role = 'requester';
    await renderAt('/requests');
    const sidebar = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(linkNames(sidebar)).not.toContain('Alerts');
  });

  test('requesters have no Assets entry (they pick assets on the request form)', async () => {
    role = 'requester';
    await renderAt('/');
    const sidebar = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(linkNames(sidebar)).not.toContain('Assets');
    const bar = screen.getByRole('navigation', { name: 'Quick navigation' });
    expect(linkNames(bar)).not.toContain('Assets');
  });

  test('phone-only sections are routable', async () => {
    await renderAt('/scan');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Scan QR');
  });

  test('unknown addresses show "Page not found" with a way back', async () => {
    await renderAt('/no/such/page');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Page not found');
    expect(screen.getByRole('link', { name: 'Go to the dashboard' }).getAttribute('href')).toBe(
      '/',
    );
  });

  test('"More" opens all sections; choosing one navigates and closes the dialog', async () => {
    const router = await renderAt('/my-work');
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const dialog = screen.getByRole('dialog', { name: 'All sections' });
    // 8 sections for a technician, plus "Change password" in the account area.
    expect(linkNames(dialog).filter((name) => name !== 'Change password')).toHaveLength(8);

    fireEvent.click(within(dialog).getByRole('link', { name: 'Parts' }));
    expect(router.state.location.pathname).toBe('/parts');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('has a skip link to the main content', async () => {
    await renderAt('/');
    expect(screen.getByRole('link', { name: 'Skip to content' }).getAttribute('href')).toBe(
      '#main',
    );
    expect(document.getElementById('main')?.tagName).toBe('MAIN');
  });

  test('the sidebar shows who is signed in', async () => {
    await renderAt('/');
    expect(screen.getByText('Signed in as Tess Technician')).toBeTruthy();
    expect(screen.getByText('tess@example.test')).toBeTruthy();
  });

  test('"Sign out" in the sidebar ends the session and opens the sign-in page', async () => {
    const router = await renderAt('/assets');
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(requests).toContainEqual({ url: '/api/v1/auth/logout', method: 'POST' });
    expect(await screen.findByRole('heading', { name: 'Sign in to ManQI' })).toBeTruthy();
  });

  test('the phone "More" sheet also offers "Sign out"', async () => {
    const router = await renderAt('/my-work');
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const dialog = screen.getByRole('dialog', { name: 'All sections' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });
});
