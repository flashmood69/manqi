// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { fakeServer, renderApp } from '../../testing.tsx';
import { asset, assetServer, HALL, PRESS, SITE_A } from './fake.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function assetRequests(requests: { url: string }[]) {
  return requests.filter((r) => r.url.startsWith('/api/v1/assets?')).map((r) => r.url);
}

describe('Assets › list', () => {
  test('shows code, name, status, criticality, kind and type; no Add for technicians', async () => {
    assetServer('technician', [HALL, PRESS]);
    renderApp('/assets');
    const row = (await screen.findByRole('link', { name: 'P-101' })).closest('tr') as HTMLElement;
    expect(within(row).getByText('Feed pump')).toBeTruthy();
    expect(within(row).getByText('Down')).toBeTruthy();
    expect(await within(row).findByText('High')).toBeTruthy();
    expect(within(row).getByText('Equipment')).toBeTruthy();
    expect(within(row).getByText('Pump')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'P-101' }).getAttribute('href')).toBe(
      `/assets/${PRESS.id}`,
    );
    expect(screen.queryByRole('button', { name: 'Add asset' })).toBeNull();
    expect(screen.getByText('1–2 of 2')).toBeTruthy();
  });

  test('search, filters and sort go to the server and into the address', async () => {
    const requests = assetServer('manager', [HALL, PRESS]);
    const router = renderApp('/assets');
    await screen.findByRole('link', { name: 'P-101' });
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'pump' } });
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'down' } });
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'criticality' } });
    await waitFor(() =>
      expect(assetRequests(requests).at(-1)).toBe(
        '/api/v1/assets?limit=50&offset=0&sort=criticality&q=pump&status=down',
      ),
    );
    expect(router.state.location.search).toBe('?q=pump&status=down&sort=criticality');
    // Both sites are listed, so the site filter is offered.
    expect(screen.getByLabelText('Site')).toBeTruthy();
  });

  test('paging moves by 50', async () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      asset({ code: `A-${String(i).padStart(3, '0')}`, name: `Asset ${i}` }),
    );
    const requests = assetServer('technician', many);
    renderApp('/assets?page=2');
    await screen.findByText('51–60 of 60');
    expect(assetRequests(requests)[0]).toBe('/api/v1/assets?limit=50&offset=50&sort=code');
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await screen.findByText('1–50 of 60');
  });

  test('requesters are told the page is not for them', async () => {
    fakeServer('requester');
    renderApp('/assets');
    expect(await screen.findByText('You do not have access to this page.')).toBeTruthy();
  });
});

describe('Assets › import and export', () => {
  test('exports follow the current filters; managers can import', async () => {
    assetServer('manager', [HALL, PRESS]);
    renderApp('/assets?q=pump&status=down');
    await screen.findByRole('link', { name: 'P-101' });
    // The first export row is the assets list; the Sensors row follows it.
    const [csv] = screen.getAllByRole('link', { name: 'Export CSV' });
    const [jsonLink] = screen.getAllByRole('link', { name: 'Export JSON' });
    expect(csv?.getAttribute('href')).toBe(
      '/api/v1/assets?sort=code&q=pump&status=down&format=csv',
    );
    expect(jsonLink?.getAttribute('href')).toBe(
      '/api/v1/assets?sort=code&q=pump&status=down&format=json',
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'Import CSV' })[0] as HTMLElement);
    const dialog = screen.getByRole('dialog', { name: 'Import assets from CSV' });
    expect(within(dialog).getByText(/cf.<key> for the fields of the asset type/)).toBeTruthy();
    expect(
      within(dialog)
        .getByRole('link', { name: 'Download the current list as a template' })
        .getAttribute('href'),
    ).toBe('/api/v1/assets?sort=code&q=pump&status=down&format=csv');
  });

  test('managers import and export sensors (B-89)', async () => {
    assetServer('manager', [HALL, PRESS]);
    renderApp('/assets');
    await screen.findByRole('link', { name: 'P-101' });
    const sensors = screen.getByRole('group', { name: 'Sensors' });
    expect(within(sensors).getByRole('link', { name: 'Export CSV' }).getAttribute('href')).toBe(
      '/api/v1/sensors?include_archived=true&format=csv',
    );
    fireEvent.click(within(sensors).getByRole('button', { name: 'Import CSV' }));
    const dialog = screen.getByRole('dialog', { name: 'Import sensors from CSV' });
    expect(within(dialog).getByText(/sensor_key, unit, kind/)).toBeTruthy();
  });

  test('technicians export but do not import', async () => {
    assetServer('technician', [HALL, PRESS]);
    renderApp('/assets');
    await screen.findByRole('link', { name: 'P-101' });
    expect(screen.getAllByRole('link', { name: 'Export CSV' })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Import CSV' })).toBeNull();
  });
});

describe('Assets › tree', () => {
  test('one level at a time; only assets with children can be expanded', async () => {
    const requests = assetServer('technician', [HALL, PRESS]);
    renderApp('/assets');
    fireEvent.click(await screen.findByRole('button', { name: 'Tree' }));
    const expand = await screen.findByRole('button', { name: 'Show what is in HALL-1' });
    expect(assetRequests(requests)).toContain(
      `/api/v1/assets?site_id=${SITE_A.id}&parent_id=none&limit=500`,
    );
    expect(screen.queryByText('Feed pump')).toBeNull();
    fireEvent.click(expand);
    expect(await screen.findByText(/Feed pump/)).toBeTruthy();
    expect(expand.getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Show what is in P-101' })).toBeNull();
    expect(assetRequests(requests)).toContain(
      `/api/v1/assets?site_id=${SITE_A.id}&parent_id=${HALL.id}&limit=500`,
    );
  });

  test('a site without assets says so', async () => {
    assetServer('technician', []);
    renderApp('/assets?view=tree');
    expect(await screen.findByText('This site has no assets yet.')).toBeTruthy();
  });
});

describe('Assets › create', () => {
  test('a manager adds a location and lands on its page', async () => {
    const requests = assetServer('manager', [HALL]);
    const router = renderApp('/assets');
    fireEvent.click(await screen.findByRole('button', { name: 'Add asset' }));
    const dialog = screen.getByRole('dialog', { name: 'New asset' });
    // Only the manager's own site is offered.
    await waitFor(() =>
      expect(within(dialog).getAllByRole('option', { name: /ALPHA|BRAVO/ })).toHaveLength(1),
    );
    fireEvent.change(within(dialog).getByLabelText('Code'), { target: { value: 'hall-2' } });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Hall two' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/assets\/[0-9a-f-]+$/));
    expect(requests.find((r) => r.method === 'POST')?.body).toEqual({
      op_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      site_id: SITE_A.id,
      kind: 'location',
      code: 'hall-2',
      name: 'Hall two',
      parent_id: null,
      type_id: null,
      criticality_id: null,
      custom_fields: {},
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Hall two' })).toBeTruthy();
  });
});
