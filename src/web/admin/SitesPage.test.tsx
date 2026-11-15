// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Site } from '../../shared/schemas/sites.ts';
import { apiError, type FakeRequest, fakeServer, json, renderApp } from '../testing.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function site(overrides: Partial<Site> = {}): Site {
  return {
    id: '019a8c7e-0000-7000-8000-00000000000a',
    code: 'ALPHA',
    name: 'Alpha plant',
    time_zone: 'Europe/Rome',
    is_portal_enabled: false,
    is_portal_without_qr: false,
    has_portal_pin: false,
    version: 1,
    archived_at: null,
    created_at: '2026-11-15T09:00:00.000Z',
    updated_at: '2026-11-15T09:00:00.000Z',
    ...overrides,
  };
}

/** A tiny in-memory sites API. `onWrite` can answer POST/PATCH instead. */
function sitesServer(initial: Site[], onWrite?: (req: FakeRequest) => Response | undefined) {
  let sites = [...initial];
  return fakeServer('admin', (req) => {
    if (req.method === 'GET' && req.url.startsWith('/api/v1/sites?')) {
      const all = req.url.includes('include_archived=true');
      const items = sites.filter((s) => all || !s.archived_at);
      return json({ items, total: items.length });
    }
    const custom = onWrite?.(req);
    if (custom) return custom;
    if (req.method === 'POST' && req.url === '/api/v1/sites') {
      const body = req.body as { code: string; name: string; time_zone: string };
      const created = site({ id: crypto.randomUUID(), ...body, code: body.code.toUpperCase() });
      sites = [...sites, created];
      return json(created, 201);
    }
    const archive = req.url.match(/^\/api\/v1\/sites\/(.+)\/(archive|restore)$/);
    if (req.method === 'POST' && archive) {
      sites = sites.map((s) =>
        s.id === archive[1]
          ? { ...s, archived_at: archive[2] === 'archive' ? '2026-11-15T10:00:00.000Z' : null }
          : s,
      );
      return json(sites.find((s) => s.id === archive[1]));
    }
    return undefined;
  });
}

describe('Admin › Sites', () => {
  test('lists the sites', async () => {
    sitesServer([site(), site({ id: crypto.randomUUID(), code: 'BRAVO', name: 'Bravo' })]);
    renderApp('/admin/sites');
    expect(await screen.findByText('Alpha plant')).toBeTruthy();
    expect(screen.getByText('BRAVO')).toBeTruthy();
    expect(screen.getAllByText('Active')).toHaveLength(2);
  });

  test('shows an empty state and a load error', async () => {
    sitesServer([]);
    renderApp('/admin/sites');
    expect(await screen.findByText('No sites yet. Add the first one.')).toBeTruthy();
    cleanup();

    fakeServer('admin', () => apiError(500, 'INTERNAL_ERROR'));
    renderApp('/admin/sites');
    expect((await screen.findByRole('alert')).textContent).toContain('could not be loaded');
  });

  test('creates a site with an op_id and shows it in the list', async () => {
    const requests = sitesServer([]);
    renderApp('/admin/sites');
    fireEvent.click(await screen.findByRole('button', { name: 'Add site' }));
    const dialog = screen.getByRole('dialog', { name: 'New site' });
    fireEvent.change(within(dialog).getByLabelText('Code'), { target: { value: 'charlie' } });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Charlie' } });
    fireEvent.change(within(dialog).getByLabelText('Time zone'), { target: { value: 'UTC' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('CHARLIE')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    const post = requests.find((r) => r.method === 'POST');
    expect(post?.body).toEqual({
      op_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      code: 'charlie',
      name: 'Charlie',
      time_zone: 'UTC',
    });
  });

  test('a taken code keeps the dialog open with a message', async () => {
    sitesServer([], (req) => (req.method === 'POST' ? apiError(409, 'CODE_TAKEN') : undefined));
    renderApp('/admin/sites');
    fireEvent.click(await screen.findByRole('button', { name: 'Add site' }));
    const dialog = screen.getByRole('dialog', { name: 'New site' });
    fireEvent.change(within(dialog).getByLabelText('Code'), { target: { value: 'ALPHA' } });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'A' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'Another site already has this code.',
    );
  });

  test('edits send the version; a conflict reloads the list and explains', async () => {
    const requests = sitesServer([site()], (req) =>
      req.method === 'PATCH' ? apiError(409, 'VERSION_CONFLICT') : undefined,
    );
    renderApp('/admin/sites');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit ALPHA' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit site ALPHA' });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Alpha 2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      'Someone else changed this',
    );
    const patch = requests.find((r) => r.method === 'PATCH');
    expect(patch?.url).toBe(`/api/v1/sites/${site().id}`);
    expect(patch?.body).toEqual({
      version: 1,
      code: 'ALPHA',
      name: 'Alpha 2',
      time_zone: 'Europe/Rome',
    });
    await vi.waitFor(() =>
      expect(
        requests.filter((r) => r.method === 'GET' && r.url.startsWith('/api/v1/sites')).length,
      ).toBe(2),
    );
  });

  test('archive and restore, with archived sites shown on request', async () => {
    sitesServer([site()]);
    renderApp('/admin/sites');
    fireEvent.click(await screen.findByRole('button', { name: 'Archive ALPHA' }));
    expect(await screen.findByText('No sites yet. Add the first one.')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Show archived'));
    fireEvent.click(await screen.findByRole('button', { name: 'Restore ALPHA' }));
    expect(await screen.findByRole('button', { name: 'Archive ALPHA' })).toBeTruthy();
  });

  test('a failed archive shows an error', async () => {
    sitesServer([site()], (req) =>
      req.method === 'POST' ? apiError(403, 'FORBIDDEN') : undefined,
    );
    renderApp('/admin/sites');
    fireEvent.click(await screen.findByRole('button', { name: 'Archive ALPHA' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Saving failed. Try again.');
  });

  test('non-admins see that the page is not for them, and nothing is loaded', async () => {
    const requests = fakeServer('manager');
    renderApp('/admin/sites');
    expect(await screen.findByText('You do not have access to this page.')).toBeTruthy();
    expect(requests.some((r) => r.url.startsWith('/api/v1/sites'))).toBe(false);
  });
});
