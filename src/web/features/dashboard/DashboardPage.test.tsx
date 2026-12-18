// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { backlogSummary } from '../../../shared/domain/kpi.ts';
import type { UserRole } from '../../../shared/domain/permissions.ts';
import type { Dashboard } from '../../../shared/schemas/dashboard.ts';
import { fakeServer, json, renderApp } from '../../testing.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SITE_A = '019a8c7e-0000-7000-8000-0000000000a1';
const SITE_B = '019a8c7e-0000-7000-8000-0000000000b1';
const WO = '019a8c7e-0000-7000-8000-0000000000c1';
const ASSET = '019a8c7e-0000-7000-8000-0000000000d1';

const SITES = [
  { id: SITE_A, code: 'ALPHA', name: 'Alpha plant', time_zone: 'UTC', archived_at: null },
  { id: SITE_B, code: 'BRAVO', name: 'Bravo plant', time_zone: 'UTC', archived_at: null },
];

const DASHBOARD: Dashboard = {
  open_work: backlogSummary(
    [
      { status: 'open', priority: 'critical', created_on: '2026-11-16' },
      { status: 'on_hold', priority: 'high', created_on: '2026-10-01' },
      { status: 'open', priority: 'high', created_on: '2026-11-10' },
    ],
    '2026-11-17',
  ),
  overdue_pm: {
    total: 12,
    items: [
      {
        id: WO,
        number: 42,
        site_id: SITE_A,
        site_code: 'ALPHA',
        title: 'Grease the conveyor',
        status: 'open',
        priority: 'low',
        due_on: '2026-11-10',
        asset_id: null,
        asset_code: 'CONV-1',
        asset_name: 'Conveyor 1',
      },
    ],
  },
  asset_health: {
    by_status: { operational: 7, degraded: 2, down: 1, decommissioned: 0 },
    at_risk_total: 1,
    at_risk: [
      {
        id: ASSET,
        site_id: SITE_A,
        site_code: 'ALPHA',
        code: 'PRESS-1',
        name: 'Press 1',
        status: 'down',
        critical: 1,
        high: 2,
      },
    ],
  },
  alerts: {
    unacknowledged: 3,
    active: 1,
    items: [
      {
        id: '019a8c7e-0000-7000-8000-0000000000e1',
        site_id: SITE_A,
        site_code: 'ALPHA',
        asset_id: ASSET,
        asset_code: 'PRESS-1',
        asset_name: 'Press 1',
        rule_id: '019a8c7e-0000-7000-8000-0000000000e2',
        rule_name: 'Vibration high',
        sensor_id: '019a8c7e-0000-7000-8000-0000000000e3',
        sensor_key: 'vib',
        unit: 'mm/s',
        operator: '>',
        threshold: 8.5,
        fired_at: '2026-11-17T08:30:00.000Z',
        value: 9.1,
        cleared_at: null,
        acknowledged_at: null,
        acknowledged_by: null,
        acknowledged_by_name: null,
        wo_id: null,
        wo_number: null,
      },
    ],
  },
};

function server(role: UserRole, sites = SITES) {
  return fakeServer(
    role,
    (req) => {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/api/v1/sites') return json({ items: sites, total: sites.length });
      if (url.pathname === '/api/v1/dashboard') return json(DASHBOARD);
      return undefined;
    },
    { siteIds: sites.map((s) => s.id) },
  );
}

describe('the operations dashboard', () => {
  test('shows open work by priority and age, overdue PM, asset health and alerts', async () => {
    server('technician');
    renderApp('/');
    expect(await screen.findByRole('heading', { level: 1, name: 'Dashboard' })).toBeTruthy();

    const open = await screen.findByRole('region', { name: 'Open work: 3 work orders' });
    const high = within(open).getByRole('link', { name: 'High' }).closest('tr') as HTMLElement;
    // 0–7, 8–30, 31–90, over 90, total.
    expect(
      within(high)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['High', '1', '0', '1', '0', '2']);
    expect(within(open).getByRole('link', { name: 'Critical' }).getAttribute('href')).toBe(
      '/work-orders?priority=critical',
    );

    const pm = screen.getByRole('region', { name: 'Overdue PM: 12' });
    expect(within(pm).getByRole('link', { name: 'WO-000042' }).getAttribute('href')).toBe(
      `/work-orders/${WO}`,
    );
    expect(within(pm).getByText(/Grease the conveyor · CONV-1 · due/)).toBeTruthy();
    expect(within(pm).getByRole('link', { name: 'View all 12 in the PM forecast' })).toBeTruthy();

    const health = screen.getByRole('region', { name: 'Asset health' });
    expect(within(health).getByText('Degraded').nextSibling?.textContent).toBe('2');
    expect(within(health).getByText('1 asset with open Critical or High work')).toBeTruthy();
    expect(within(health).getByRole('link', { name: 'PRESS-1' }).getAttribute('href')).toBe(
      `/assets/${ASSET}`,
    );
    expect(within(health).getByText(/1 Critical, 2 High/)).toBeTruthy();

    const alerts = screen.getByRole('region', { name: 'Alerts' });
    expect(within(alerts).getByText('Not acknowledged').nextSibling?.textContent).toBe('3');
    expect(within(alerts).getByText('Still active').nextSibling?.textContent).toBe('1');
    expect(within(alerts).getByText(/Vibration high · 9\.1 mm\/s · .* · Active/)).toBeTruthy();
    expect(within(alerts).getByRole('link', { name: 'PRESS-1' }).getAttribute('href')).toBe(
      `/assets/${ASSET}`,
    );
    expect(
      within(alerts).getByRole('link', { name: 'Open the alert log' }).getAttribute('href'),
    ).toBe('/alerts');
  });

  test('the site filter goes to the server and to the links', async () => {
    const requests = server('manager');
    renderApp('/');
    fireEvent.change(await screen.findByLabelText('Site'), { target: { value: SITE_B } });
    await waitFor(() =>
      expect(requests.some((r) => r.url === `/api/v1/dashboard?site_id=${SITE_B}`)).toBe(true),
    );
    const open = await screen.findByRole('region', { name: /Open work/ });
    expect(within(open).getByRole('link', { name: 'Low' }).getAttribute('href')).toBe(
      `/work-orders?priority=low&site_id=${SITE_B}`,
    );
  });

  test('one site: no site filter', async () => {
    server('manager', [SITES[0] as (typeof SITES)[number]]);
    renderApp('/');
    await screen.findByRole('region', { name: /Open work/ });
    expect(screen.queryByLabelText('Site')).toBeNull();
  });

  test('a load error is shown', async () => {
    fakeServer('manager', (req) =>
      req.url === '/api/v1/sites' ? json({ items: [], total: 0 }) : undefined,
    );
    renderApp('/');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The data could not be loaded. Try again.',
    );
  });

  test('requesters have no dashboard: / opens their requests, and the menu has no Dashboard', async () => {
    server('requester');
    const router = renderApp('/');
    await waitFor(() => expect(router.state.location.pathname).toBe('/requests'));
    const sidebar = await screen.findByRole('navigation', { name: 'Main navigation' });
    expect(within(sidebar).queryByRole('link', { name: 'Dashboard' })).toBeNull();
  });
});
