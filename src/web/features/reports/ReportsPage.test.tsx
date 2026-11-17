// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { backlogSummary } from '../../../shared/domain/kpi.ts';
import type { UserRole } from '../../../shared/domain/permissions.ts';
import type {
  AssetHistoryReport,
  BacklogReport,
  MttrReport,
  PmTrendReport,
  WorkloadReport,
} from '../../../shared/schemas/reports.ts';
import { type FakeRequest, fakeServer, json, renderApp } from '../../testing.tsx';
import { lastTwelveMonths } from './ReportsPage.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SITE_A = '019a8c7e-0000-7000-8000-0000000000a1';
const SITE_B = '019a8c7e-0000-7000-8000-0000000000b1';
const ASSET = '019a8c7e-0000-7000-8000-0000000000d1';
const WO = '019a8c7e-0000-7000-8000-0000000000c1';
const USER = '019a8c7e-0000-7000-8000-0000000000e2';

const SITES = [
  { id: SITE_A, code: 'ALPHA', name: 'Alpha plant', time_zone: 'UTC', archived_at: null },
  { id: SITE_B, code: 'BRAVO', name: 'Bravo plant', time_zone: 'UTC', archived_at: null },
];

const counts = { due: 4, on_time: 3, late: 1, open: 0, cancelled: 0, rate: 0.75 };
const TREND: PmTrendReport = {
  from: '2025-11-01',
  to: '2026-10-31',
  grace_days: 3,
  months: [
    { month: '2026-09', ...counts },
    { month: '2026-10', due: 0, on_time: 0, late: 0, open: 0, cancelled: 0, rate: null },
  ],
  totals: counts,
};
const MTTR: MttrReport = {
  from: '2026-10-01',
  to: '2026-10-31',
  group: 'asset',
  rows: [
    {
      asset_id: ASSET,
      asset_code: 'PRESS-1',
      asset_name: 'Press 1',
      asset_kind: 'equipment',
      site_code: 'ALPHA',
      count: 2,
      mean_minutes: 90,
      median_minutes: 90,
    },
    {
      asset_id: null,
      asset_code: null,
      asset_name: null,
      asset_kind: null,
      site_code: null,
      count: 1,
      mean_minutes: 45,
      median_minutes: 45,
    },
  ],
  totals: { count: 3, mean_minutes: 75, median_minutes: 90 },
};
const WORKLOAD: WorkloadReport = {
  from: '2026-10-01',
  to: '2026-10-31',
  all_technicians: true,
  rows: [
    {
      user_id: USER,
      name: 'Tom Tech',
      disabled: false,
      assigned: 4,
      completed: 3,
      labor_minutes: 135,
      overdue_open: 1,
    },
  ],
};
const BACKLOG: BacklogReport = {
  totals: backlogSummary(
    [{ status: 'open', priority: 'high', created_on: '2026-08-01' }],
    '2026-11-17',
  ),
  sites: [],
  items: [
    {
      id: WO,
      number: 7,
      site_id: SITE_A,
      site_code: 'ALPHA',
      title: 'Fix the press',
      status: 'open',
      priority: 'high',
      created_on: '2026-08-01',
      band: 'over_90',
      assignee_name: null,
      asset_code: 'PRESS-1',
    },
  ],
  items_total: 1,
};
const HISTORY: AssetHistoryReport = {
  asset: { id: ASSET, code: 'HALL', name: 'Hall', site_code: 'ALPHA', time_zone: 'UTC' },
  include_children: true,
  assets: 2,
  total: 1,
  items: [
    {
      id: WO,
      type: 'asset_status',
      occurred_at: '2026-10-12T10:00:00.000Z',
      actor_name: 'Mia Manager',
      wo_id: null,
      wo_number: null,
      wo_title: null,
      wo_kind: null,
      wo_status: null,
      from_status: 'operational',
      to_status: 'down',
      action: null,
      note: 'Bearing noise',
      asset_id: ASSET,
      asset_code: 'PRESS-1',
      asset_name: 'Press 1',
    },
  ],
};

function server(role: UserRole) {
  return fakeServer(
    role,
    (req: FakeRequest) => {
      const url = new URL(req.url, 'http://x');
      const answers: Record<string, unknown> = {
        '/api/v1/sites': { items: SITES, total: SITES.length },
        '/api/v1/reports/pm-compliance-trend': TREND,
        '/api/v1/reports/mttr': MTTR,
        '/api/v1/reports/workload': WORKLOAD,
        '/api/v1/reports/backlog': BACKLOG,
        '/api/v1/reports/asset-history': HISTORY,
        '/api/v1/assets': {
          items: [{ id: ASSET, code: 'HALL', name: 'Hall' }],
          total: 1,
        },
      };
      const answer = answers[url.pathname];
      return answer === undefined ? undefined : json(answer);
    },
    { siteIds: [SITE_A, SITE_B] },
  );
}

const lastRequest = (requests: FakeRequest[], path: string) =>
  [...requests].reverse().find((r) => r.url.startsWith(path))?.url ?? '';

describe('/reports', () => {
  test('the default period of trends: the last 12 full months', () => {
    expect(lastTwelveMonths('2026-11-17')).toEqual({ from: '2025-11-01', to: '2026-10-31' });
    expect(lastTwelveMonths('2027-01-05')).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  });

  test('managers get every report; the PM trend shows months, rates and totals', async () => {
    const requests = server('manager');
    renderApp('/reports');
    expect(await screen.findByRole('heading', { level: 1, name: 'Reports' })).toBeTruthy();
    for (const name of [
      'PM compliance trend',
      'MTTR',
      'Workload',
      'Backlog aging',
      'Asset history',
    ]) {
      expect(screen.getByRole('button', { name })).toBeTruthy();
    }
    const september = (await screen.findByText('2026-09')).closest('tr') as HTMLElement;
    expect(within(september).getByText('75%')).toBeTruthy();
    const october = screen.getByText('2026-10').closest('tr') as HTMLElement;
    expect(within(october).getAllByRole('cell')[1]?.textContent).toBe('—');
    // B-16 has no PDF of the trend.
    expect(screen.queryByRole('link', { name: 'Export PDF' })).toBeNull();
    expect(lastRequest(requests, '/api/v1/reports/pm-compliance-trend')).toMatch(
      /^\/api\/v1\/reports\/pm-compliance-trend\?from=\d{4}-\d{2}-01&to=\d{4}-\d{2}-\d{2}$/,
    );
  });

  test('MTTR by asset, then by location; the period and site go to the server', async () => {
    const requests = server('manager');
    renderApp('/reports?view=mttr&from=2026-10-01&to=2026-10-31');
    const press = (await screen.findByRole('link', { name: 'PRESS-1' })).closest(
      'tr',
    ) as HTMLElement;
    expect(
      within(press)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['PRESS-1 Press 1', '2', '90 min', '90 min']);
    expect(screen.getByText('No asset')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Export CSV' }).getAttribute('href')).toBe(
      '/api/v1/reports/mttr?from=2026-10-01&to=2026-10-31&group=asset&format=csv',
    );
    expect(screen.getByRole('link', { name: 'Export PDF' }).getAttribute('href')).toBe(
      '/api/v1/reports/mttr?from=2026-10-01&to=2026-10-31&group=asset&format=pdf',
    );
    fireEvent.click(screen.getByRole('button', { name: 'By location' }));
    await waitFor(() =>
      expect(lastRequest(requests, '/api/v1/reports/mttr')).toBe(
        '/api/v1/reports/mttr?from=2026-10-01&to=2026-10-31&group=location',
      ),
    );
    fireEvent.change(screen.getByLabelText('Site'), { target: { value: SITE_B } });
    await waitFor(() =>
      expect(lastRequest(requests, '/api/v1/reports/mttr')).toContain(`site_id=${SITE_B}`),
    );
  });

  test('a period that ends before it starts is refused before asking the server', async () => {
    const requests = server('manager');
    renderApp('/reports?view=workload&from=2026-10-31&to=2026-10-01');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Choose a period/);
    expect(lastRequest(requests, '/api/v1/reports/workload')).toBe('');
  });

  test('workload per technician', async () => {
    server('manager');
    renderApp('/reports?view=workload');
    const row = (await screen.findByText('Tom Tech')).closest('tr') as HTMLElement;
    expect(
      within(row)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['Tom Tech', '4', '3', '135 min', '1']);
  });

  test('technicians see only their workload, without report tabs', async () => {
    server('technician');
    renderApp('/reports?view=mttr');
    expect(await screen.findByText('Tom Tech')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'MTTR' })).toBeNull();
  });

  test('backlog aging: the table and the oldest work orders, without a period', async () => {
    server('manager');
    renderApp('/reports?view=backlog');
    const link = await screen.findByRole('link', { name: 'WO-000007' });
    expect(within(link.closest('tr') as HTMLElement).getByText('Over 90 days')).toBeTruthy();
    // The export has every open work order, not the page.
    expect(screen.getByRole('link', { name: 'Export JSON' }).getAttribute('href')).toBe(
      '/api/v1/reports/backlog?format=json',
    );
    expect(screen.queryByLabelText('From')).toBeNull();
  });

  test('asset history: find an asset, include what is below it', async () => {
    const requests = server('manager');
    renderApp('/reports?view=asset-history&from=2026-10-01&to=2026-10-31');
    fireEvent.change(await screen.findByLabelText('Find an asset (code or name)'), {
      target: { value: 'hall' },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'HALL Hall' }));
    fireEvent.click(await screen.findByLabelText('Include everything below this asset'));
    await waitFor(() =>
      expect(lastRequest(requests, '/api/v1/reports/asset-history')).toBe(
        `/api/v1/reports/asset-history?asset_id=${ASSET}&include_children=true&from=2026-10-01&to=2026-10-31&limit=50`,
      ),
    );
    expect(await screen.findByText('Status Operational → Down')).toBeTruthy();
    expect(screen.getByText(/· PRESS-1/)).toBeTruthy();
    expect(screen.getByText('1 entry · 2 assets')).toBeTruthy();
  });

  test('requesters have no reports', async () => {
    server('requester');
    renderApp('/reports');
    expect(await screen.findByText('You do not have access to this page.')).toBeTruthy();
  });
});
