// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Lookup } from '../../shared/schemas/lookups.ts';
import type { SiteRouting } from '../../shared/schemas/requests.ts';
import { SITE_A, SITE_B } from '../features/assets/fake.ts';
import { apiError, type FakeRequest, fakeServer, json, renderApp } from '../testing.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const STAMP = '2026-11-15T09:00:00.000Z';

function category(id: string, label: string, archived = false): Lookup {
  return {
    id,
    category: 'work_category',
    code: label.toUpperCase(),
    label,
    sort_order: 0,
    version: 1,
    archived_at: archived ? STAMP : null,
    created_at: STAMP,
    updated_at: STAMP,
  };
}
const PLUMBING = category('019a8c7e-0000-7000-8000-0000000000c1', 'Plumbing');
const ELECTRICAL = category('019a8c7e-0000-7000-8000-0000000000c2', 'Electrical');
const OLD = category('019a8c7e-0000-7000-8000-0000000000c3', 'Old category', true);

const FAY = { id: 'u-fay', name: 'Fay Facility', role: 'manager' as const, routable: true };
const ADA = { id: 'u-ada', name: 'Ada Admin', role: 'admin' as const, routable: true };
const LEA = { id: 'u-lea', name: 'Lea Leaving', role: 'technician' as const, routable: false };

function routingServer(
  role: 'manager' | 'admin',
  routing: SiteRouting,
  options: { categories?: Lookup[]; extra?: (req: FakeRequest) => Response | undefined } = {},
) {
  return fakeServer(
    role,
    (req) => {
      const answer = options.extra?.(req);
      if (answer) return answer;
      if (req.url.startsWith('/api/v1/sites?')) return json({ items: [SITE_A, SITE_B], total: 2 });
      if (req.url.startsWith('/api/v1/lookups')) {
        const items = options.categories ?? [PLUMBING, ELECTRICAL, OLD];
        return json({ items, total: items.length });
      }
      if (req.url.endsWith('/request-routes') && req.method === 'GET') return json(routing);
      if (req.method === 'PUT') {
        const categoryId = req.url.split('/').at(-1) as string;
        const { user_ids } = req.body as { user_ids: string[] };
        routing.routes = [
          ...routing.routes.filter((r) => r.category_id !== categoryId),
          ...(user_ids.length > 0 ? [{ category_id: categoryId, user_ids }] : []),
        ];
        return json(routing);
      }
      return undefined;
    },
    { siteIds: [SITE_A.id] },
  );
}

describe('Request routing', () => {
  test('a manager routes a category of their site and saves it', async () => {
    const requests = routingServer('manager', {
      routes: [{ category_id: PLUMBING.id, user_ids: [FAY.id] }],
      candidates: [FAY, ADA],
    });
    renderApp('/admin/routing');
    expect(await screen.findByRole('heading', { name: 'Request routing' })).toBeTruthy();
    // One site the manager may route: no site to choose. Archived categories are not shown.
    expect(screen.queryByLabelText('Site')).toBeNull();
    const plumbing = await screen.findByRole('group', { name: 'Plumbing' });
    expect(screen.queryByRole('group', { name: 'Old category' })).toBeNull();
    expect(
      (within(plumbing).getByRole('checkbox', { name: /Fay Facility/ }) as HTMLInputElement)
        .checked,
    ).toBe(true);

    const electrical = screen.getByRole('group', { name: 'Electrical' });
    expect(within(electrical).getByText('Nobody chosen: all managers of the site.')).toBeTruthy();
    const save = within(electrical).getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(within(electrical).getByRole('checkbox', { name: /Ada Admin/ }));
    fireEvent.click(save);

    expect(await within(electrical).findByText('Saved.')).toBeTruthy();
    const put = requests.find((r) => r.method === 'PUT');
    expect(put?.url).toBe(`/api/v1/sites/${SITE_A.id}/request-routes/${ELECTRICAL.id}`);
    expect(put?.body).toEqual({ user_ids: [ADA.id] });
    await waitFor(() => expect(save.disabled).toBe(true));
  });

  test('a routed user who can no longer be routed can only be removed', async () => {
    const requests = routingServer('manager', {
      routes: [{ category_id: PLUMBING.id, user_ids: [LEA.id] }],
      candidates: [FAY, LEA],
    });
    renderApp('/admin/routing');
    const plumbing = await screen.findByRole('group', { name: 'Plumbing' });
    const lea = within(plumbing).getByRole('checkbox', {
      name: /Lea Leaving \(can no longer be routed\)/,
    }) as HTMLInputElement;
    expect(lea.checked).toBe(true);
    fireEvent.click(lea);
    expect(lea.disabled).toBe(true);
    // Not offered for other categories.
    const electrical = screen.getByRole('group', { name: 'Electrical' });
    expect(within(electrical).queryByRole('checkbox', { name: /Lea Leaving/ })).toBeNull();
    fireEvent.click(within(plumbing).getByRole('button', { name: 'Save' }));
    await within(plumbing).findByText('Saved.');
    expect(requests.find((r) => r.method === 'PUT')?.body).toEqual({ user_ids: [] });
  });

  test('admins choose the site; errors are shown', async () => {
    const requests = routingServer(
      'admin',
      { routes: [], candidates: [ADA] },
      { extra: (req) => (req.method === 'PUT' ? apiError(400, 'VALIDATION_FAILED') : undefined) },
    );
    renderApp('/admin/routing');
    const site = (await screen.findByLabelText('Site')) as HTMLSelectElement;
    fireEvent.change(site, { target: { value: SITE_B.id } });
    await waitFor(() =>
      expect(requests.some((r) => r.url === `/api/v1/sites/${SITE_B.id}/request-routes`)).toBe(
        true,
      ),
    );
    const plumbing = await screen.findByRole('group', { name: 'Plumbing' });
    fireEvent.click(within(plumbing).getByRole('checkbox', { name: /Ada Admin/ }));
    fireEvent.click(within(plumbing).getByRole('button', { name: 'Save' }));
    expect(await within(plumbing).findByRole('alert')).toBeTruthy();
  });

  test('without work categories it says to add them first', async () => {
    routingServer('manager', { routes: [], candidates: [FAY] }, { categories: [OLD] });
    renderApp('/admin/routing');
    expect(
      await screen.findByText('There are no work categories yet. Add them under Lookups first.'),
    ).toBeTruthy();
  });

  test('the admin hub links to it for managers', async () => {
    routingServer('manager', { routes: [], candidates: [] });
    renderApp('/admin');
    expect(
      (await screen.findByRole('link', { name: /Request routing/ })).getAttribute('href'),
    ).toBe('/admin/routing');
  });
});
