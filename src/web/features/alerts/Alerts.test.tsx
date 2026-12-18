// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { UserRole } from '../../../shared/domain/permissions.ts';
import type { Alert, WoAlert } from '../../../shared/schemas/rules.ts';
import { Providers } from '../../Providers.tsx';
import { apiError, fakeServer, json, renderApp } from '../../testing.tsx';
import { WoAlerts } from './WoAlerts.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SITE_A = '019a8c7e-0000-7000-8000-0000000000a1';
const SITE_B = '019a8c7e-0000-7000-8000-0000000000b1';
const SITES = [
  { id: SITE_A, code: 'ALPHA', name: 'Alpha plant', time_zone: 'UTC', archived_at: null },
  { id: SITE_B, code: 'BRAVO', name: 'Bravo plant', time_zone: 'UTC', archived_at: null },
];
const ASSET = '019a8c7e-0000-7000-8000-0000000000d1';
const WO = '019a8c7e-0000-7000-8000-0000000000c1';

function alert(overrides: Partial<Alert>): Alert {
  return {
    id: crypto.randomUUID(),
    site_id: SITE_A,
    site_code: 'ALPHA',
    asset_id: ASSET,
    asset_code: 'PUMP-3',
    asset_name: 'Cooling pump 3',
    rule_id: crypto.randomUUID(),
    rule_name: 'Vibration high',
    sensor_id: crypto.randomUUID(),
    sensor_key: 'vib',
    unit: 'mm/s',
    operator: '>',
    threshold: 8.5,
    fired_at: '2026-12-18T09:30:00.000Z',
    value: 9.1,
    cleared_at: null,
    acknowledged_at: null,
    acknowledged_by: null,
    acknowledged_by_name: null,
    wo_id: null,
    wo_number: null,
    ...overrides,
  };
}

/** The alert log answering `items` (all of them, whatever the filters). */
function server(role: UserRole, items: Alert[], total = items.length) {
  return fakeServer(
    role,
    (req) => {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/api/v1/sites') return json({ items: SITES, total: SITES.length });
      if (req.method === 'GET' && url.pathname === '/api/v1/alerts') {
        const offset = Number(url.searchParams.get('offset') ?? 0);
        return json({ items: offset === 0 ? items : [alert({ rule_name: 'Older' })], total });
      }
      const ack = url.pathname.match(/^\/api\/v1\/alerts\/([^/]+)\/acknowledge$/);
      if (req.method === 'POST' && ack) {
        const found = items.find((a) => a.id === ack[1]);
        return found ? json({ ...found, acknowledged_at: '2026-12-18T10:00:00.000Z' }) : undefined;
      }
      return undefined;
    },
    { siteIds: SITES.map((s) => s.id) },
  );
}

describe('the alert log', () => {
  test('lists alerts with asset, rule, value, clearing, work order and acknowledgement', async () => {
    server('technician', [
      alert({ wo_id: WO, wo_number: 12 }),
      alert({
        rule_name: 'Hot bearing',
        sensor_key: 'temp',
        unit: '°C',
        operator: '>=',
        threshold: 85,
        value: 86.5,
        cleared_at: '2026-12-18T09:45:00.000Z',
        acknowledged_at: '2026-12-18T09:40:00.000Z',
        acknowledged_by: crypto.randomUUID(),
        acknowledged_by_name: 'Tess Tech',
      }),
    ]);
    renderApp('/alerts');
    expect(await screen.findByRole('heading', { level: 1, name: 'Alerts' })).toBeTruthy();
    expect(await screen.findByText('2 alerts')).toBeTruthy();
    const [, first, second] = screen.getAllByRole('row');
    const one = within(first as HTMLElement);
    expect(one.getByRole('link', { name: 'PUMP-3' }).getAttribute('href')).toBe(`/assets/${ASSET}`);
    expect(one.getByText('vib > 8.5 mm/s')).toBeTruthy();
    expect(one.getByText('9.1 mm/s')).toBeTruthy();
    expect(one.getByText('Active')).toBeTruthy();
    expect(one.getByRole('link', { name: 'WO-000012' }).getAttribute('href')).toBe(
      `/work-orders/${WO}`,
    );
    expect(one.getByRole('button', { name: 'Acknowledge Vibration high on PUMP-3' })).toBeTruthy();
    const two = within(second as HTMLElement);
    expect(two.getByText('temp ≥ 85 °C')).toBeTruthy();
    expect(two.getByText('Tess Tech')).toBeTruthy();
    expect(two.queryByRole('button')).toBeNull();
    expect(two.queryByText('Active')).toBeNull();
  });

  test('views and the site filter go to the server and to the export', async () => {
    const requests = server('manager', [alert({})]);
    renderApp('/alerts');
    await screen.findByText('1 alert');
    expect(requests.some((r) => r.url.startsWith('/api/v1/alerts?view=unacknowledged&'))).toBe(
      true,
    );
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Active' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Active' }));
    await waitFor(() =>
      expect(requests.some((r) => r.url.startsWith('/api/v1/alerts?view=active&'))).toBe(true),
    );
    fireEvent.change(screen.getByLabelText('Site'), { target: { value: SITE_B } });
    await waitFor(() =>
      expect(
        requests.some((r) => r.url.startsWith(`/api/v1/alerts?view=active&site_id=${SITE_B}&`)),
      ).toBe(true),
    );
    expect(screen.getByRole('link', { name: 'Export CSV' }).getAttribute('href')).toBe(
      `/api/v1/alerts?view=active&site_id=${SITE_B}&format=csv`,
    );
  });

  test('acknowledging sends the alert and refreshes the log', async () => {
    const target = alert({});
    const requests = server('technician', [target]);
    renderApp('/alerts');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Acknowledge Vibration high on PUMP-3' }),
    );
    await waitFor(() =>
      expect(
        requests.some(
          (r) => r.method === 'POST' && r.url === `/api/v1/alerts/${target.id}/acknowledge`,
        ),
      ).toBe(true),
    );
    // The log is read again.
    await waitFor(() =>
      expect(requests.filter((r) => r.url.startsWith('/api/v1/alerts?')).length).toBe(2),
    );
  });

  test('a refused acknowledgement is explained', async () => {
    fakeServer(
      'technician',
      (req) => {
        const url = new URL(req.url, 'http://x');
        if (url.pathname === '/api/v1/sites') return json({ items: SITES, total: 2 });
        if (req.method === 'GET' && url.pathname === '/api/v1/alerts') {
          return json({ items: [alert({})], total: 1 });
        }
        return apiError(404, 'NOT_FOUND');
      },
      { siteIds: [SITE_A, SITE_B] },
    );
    renderApp('/alerts');
    fireEvent.click(await screen.findByRole('button', { name: /^Acknowledge/ }));
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  test('more alerts load on demand; an empty view says so', async () => {
    server('manager', [alert({})], 2);
    renderApp('/alerts');
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Older')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    cleanup();
    server('manager', []);
    renderApp('/alerts?view=all');
    expect(await screen.findByText('No alerts yet.')).toBeTruthy();
  });

  test('requesters have no Alerts menu item', async () => {
    fakeServer('requester', (req) => {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/api/v1/sites') return json({ items: SITES, total: 2 });
      if (url.pathname === '/api/v1/work-requests') return json({ items: [], total: 0 });
      return undefined;
    });
    renderApp('/requests');
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('link', { name: 'Alerts' })).toBeNull();
  });
});

describe('the alerts of a work order', () => {
  function renderWoAlerts() {
    const router = createMemoryRouter(
      [
        {
          element: <Providers />,
          children: [{ path: '/', element: <WoAlerts woId={WO} timeZone="UTC" /> }],
        },
      ],
      { initialEntries: ['/'] },
    );
    render(<RouterProvider router={router} />);
  }

  function woAlert(overrides: Partial<WoAlert>): WoAlert {
    return {
      id: crypto.randomUUID(),
      rule_id: crypto.randomUUID(),
      rule_name: 'Vibration high',
      sensor_id: crypto.randomUUID(),
      sensor_key: 'vib',
      unit: 'mm/s',
      operator: '>',
      threshold: 8.5,
      fired_at: '2026-12-18T09:30:00.000Z',
      value: 9.1,
      cleared_at: '2026-12-18T09:40:00.000Z',
      acknowledged_at: null,
      is_origin: true,
      ...overrides,
    };
  }

  test('the alert that created it and later firings, read-only', async () => {
    fakeServer('technician', (req) =>
      req.url === `/api/v1/work-orders/${WO}/alerts`
        ? json([
            woAlert({}),
            woAlert({
              is_origin: false,
              fired_at: '2026-12-18T11:00:00.000Z',
              value: 9.6,
              cleared_at: null,
              acknowledged_at: '2026-12-18T11:05:00.000Z',
            }),
          ])
        : undefined,
    );
    renderWoAlerts();
    const section = (await screen.findByRole('heading', { name: 'Alerts' })).closest(
      'section',
    ) as HTMLElement;
    const [origin, repeat] = within(section).getAllByRole('listitem');
    expect(origin?.textContent).toBe(
      'Created by: Dec 18, 2026, 9:30 AM · Vibration high (vib > 8.5 mm/s): 9.1 mm/s · cleared Dec 18, 2026, 9:40 AM · not acknowledged',
    );
    expect(repeat?.textContent).toMatch(/^Fired again: .*9\.6 mm\/s · Active · acknowledged$/);
    expect(within(section).queryByRole('button')).toBeNull();
    expect(
      within(section).getByRole('link', { name: 'Open the alert log' }).getAttribute('href'),
    ).toBe('/alerts?view=all');
  });

  test('nothing for a work order without alerts', async () => {
    const requests = fakeServer('technician', (req) =>
      req.url === `/api/v1/work-orders/${WO}/alerts` ? json([]) : undefined,
    );
    renderWoAlerts();
    await waitFor(() => expect(requests.some((r) => r.url.endsWith('/alerts'))).toBe(true));
    expect(screen.queryByRole('heading', { name: 'Alerts' })).toBeNull();
  });
});
