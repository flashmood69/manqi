// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { UserRole } from '../../shared/domain/permissions.ts';
import type { Lookup } from '../../shared/schemas/lookups.ts';
import { apiError, type FakeRequest, fakeServer, json, renderApp } from '../testing.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function lookup(overrides: Partial<Lookup> = {}): Lookup {
  return {
    id: crypto.randomUUID(),
    category: 'criticality',
    code: 'HIGH',
    label: 'High',
    sort_order: 1,
    version: 1,
    archived_at: null,
    created_at: '2026-11-15T09:00:00.000Z',
    updated_at: '2026-11-15T09:00:00.000Z',
    ...overrides,
  };
}

function lookupsServer(
  role: UserRole,
  initial: Lookup[],
  onWrite?: (req: FakeRequest) => Response | undefined,
) {
  let items = [...initial];
  return fakeServer(role, (req) => {
    if (req.method === 'GET' && req.url.startsWith('/api/v1/lookups?')) {
      const params = new URL(req.url, 'http://x').searchParams;
      const list = items.filter(
        (l) =>
          l.category === params.get('category') &&
          (params.get('include_archived') === 'true' || !l.archived_at),
      );
      return json({ items: list, total: list.length });
    }
    const custom = onWrite?.(req);
    if (custom) return custom;
    if (req.method === 'POST' && req.url === '/api/v1/lookups') {
      const created = lookup(req.body as Partial<Lookup>);
      items = [...items, created];
      return json(created, 201);
    }
    if (req.method === 'PATCH') {
      const id = req.url.split('/').pop();
      items = items.map((l) =>
        l.id === id ? { ...l, ...(req.body as object), version: l.version + 1 } : l,
      );
      return json(items.find((l) => l.id === id));
    }
    const archive = req.url.match(/^\/api\/v1\/lookups\/(.+)\/(archive|restore)$/);
    if (req.method === 'POST' && archive) {
      items = items.map((l) =>
        l.id === archive[1] ? { ...l, archived_at: archive[2] === 'archive' ? 'x' : null } : l,
      );
      return json(items.find((l) => l.id === archive[1]));
    }
    return undefined;
  });
}

describe('Admin › Lookups', () => {
  test('shows criticality first, one tab per category', async () => {
    const requests = lookupsServer('manager', [
      lookup(),
      lookup({ code: 'LOW', label: 'Low', sort_order: 2 }),
    ]);
    renderApp('/admin/lookups');
    expect(await screen.findByText('High')).toBeTruthy();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Criticality',
      'Failure problems',
      'Failure causes',
      'Failure remedies',
      'Labor categories',
      'Units',
      'Work categories',
    ]);
    expect(requests.some((r) => r.url.includes('category=criticality'))).toBe(true);
  });

  test('switching tabs loads that category', async () => {
    const requests = lookupsServer('admin', [
      lookup({ category: 'unit', code: 'PCS', label: 'Pieces' }),
    ]);
    renderApp('/admin/lookups');
    await screen.findByText('No entries in this list yet.');
    // Radix tabs switch on mouse down.
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Units' }));
    expect(await screen.findByText('Pieces')).toBeTruthy();
    expect(requests.some((r) => r.url.includes('category=unit'))).toBe(true);
  });

  test('creates an entry in the open category with the next sort order', async () => {
    const requests = lookupsServer('manager', [lookup({ sort_order: 4 })]);
    renderApp('/admin/lookups');
    fireEvent.click(await screen.findByRole('button', { name: 'Add entry' }));
    const dialog = screen.getByRole('dialog', { name: 'New entry: Criticality' });
    expect((within(dialog).getByLabelText('Sort order') as HTMLInputElement).value).toBe('5');
    fireEvent.change(within(dialog).getByLabelText('Code'), { target: { value: 'crit' } });
    fireEvent.change(within(dialog).getByLabelText('Label'), { target: { value: 'Critical' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Critical')).toBeTruthy();
    expect(requests.find((r) => r.method === 'POST')?.body).toEqual({
      op_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      category: 'criticality',
      code: 'crit',
      label: 'Critical',
      sort_order: 5,
    });
  });

  test('editing keeps the code read-only and sends version, label and order', async () => {
    const entry = lookup();
    const requests = lookupsServer('admin', [entry]);
    renderApp('/admin/lookups');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit HIGH' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit HIGH' });
    expect((within(dialog).getByLabelText('Code') as HTMLInputElement).readOnly).toBe(true);
    expect(within(dialog).getByText(/The code cannot be changed/)).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Label'), { target: { value: 'Very high' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Very high')).toBeTruthy();
    const patch = requests.find((r) => r.method === 'PATCH');
    expect(patch?.url).toBe(`/api/v1/lookups/${entry.id}`);
    expect(patch?.body).toEqual({ version: 1, label: 'Very high', sort_order: 1 });
  });

  test('a code used by an archived entry is explained', async () => {
    lookupsServer('admin', [], (req) =>
      req.method === 'POST' ? apiError(409, 'CODE_TAKEN') : undefined,
    );
    renderApp('/admin/lookups');
    fireEvent.click(await screen.findByRole('button', { name: 'Add entry' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Code'), { target: { value: 'OLD' } });
    fireEvent.change(within(dialog).getByLabelText('Label'), { target: { value: 'Old' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      'possibly by an archived entry',
    );
  });

  test('archive hides the entry until "Show archived"', async () => {
    lookupsServer('admin', [lookup()]);
    renderApp('/admin/lookups');
    fireEvent.click(await screen.findByRole('button', { name: 'Archive HIGH' }));
    expect(await screen.findByText('No entries in this list yet.')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Show archived'));
    expect(await screen.findByRole('button', { name: 'Restore HIGH' })).toBeTruthy();
  });

  test('technicians and requesters are told the page is not for them', async () => {
    for (const role of ['technician', 'requester'] as const) {
      fakeServer(role);
      renderApp('/admin/lookups');
      expect(await screen.findByText('You do not have access to this page.')).toBeTruthy();
      cleanup();
    }
  });
});

describe('Admin hub', () => {
  test('admins see Sites and Lookups; managers only Lookups; others nothing', async () => {
    fakeServer('admin');
    renderApp('/admin');
    expect(await screen.findByRole('link', { name: /Sites/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Lookups/ })).toBeTruthy();
    cleanup();

    fakeServer('manager');
    renderApp('/admin');
    expect(await screen.findByRole('link', { name: /Lookups/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^Sites/ })).toBeNull();
    cleanup();

    fakeServer('technician');
    renderApp('/admin');
    expect(await screen.findByText('You do not have access to this page.')).toBeTruthy();
  });
});
