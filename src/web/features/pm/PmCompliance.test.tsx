// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { UserRole } from '../../../shared/domain/permissions.ts';
import type { PmComplianceItem, PmComplianceReport } from '../../../shared/schemas/pm.ts';
import { json, renderApp } from '../../testing.tsx';
import { assetServer, HALL, PRESS, SITE_A, SITE_B } from '../assets/fake.ts';
import { previousMonth } from './PmCompliance.tsx';

beforeEach(() => {
  // 16 November 2026: the default period is October.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-16T09:00:00Z'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const counts = { due: 8, on_time: 4, late: 2, open: 2, cancelled: 1, rate: 0.5 };
const REPORT: PmComplianceReport = {
  from: '2026-10-01',
  to: '2026-10-31',
  grace_days: 3,
  totals: counts,
  sites: [
    { site_id: SITE_A.id, site_code: 'ALPHA', site_name: 'Alpha plant', ...counts },
    {
      site_id: SITE_B.id,
      site_code: 'BRAVO',
      site_name: 'Bravo plant',
      due: 0,
      on_time: 0,
      late: 0,
      open: 0,
      cancelled: 1,
      rate: null,
    },
  ],
};

function item(overrides: Partial<PmComplianceItem>): PmComplianceItem {
  return {
    wo_id: crypto.randomUUID(),
    number: 12,
    site_id: SITE_A.id,
    site_code: 'ALPHA',
    asset_code: PRESS.code,
    asset_name: PRESS.name,
    title: 'Monthly pump check',
    status: 'completed',
    due_on: '2026-10-10',
    deadline_on: '2026-10-13',
    completed_on: '2026-10-14',
    compliance: 'late',
    ...overrides,
  };
}

function complianceServer(role: UserRole, report: PmComplianceReport = REPORT) {
  return assetServer(role, [structuredClone(HALL), structuredClone(PRESS)], {
    siteIds: [SITE_A.id, SITE_B.id],
    onWrite: (req) => {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/api/v1/pm-compliance') return json(report);
      if (url.pathname === '/api/v1/pm-compliance/work-orders') {
        const late = item({});
        const onTime = item({
          number: 13,
          title: 'Weekly fan check',
          completed_on: '2026-10-11',
          compliance: 'on_time',
        });
        const all = [late, onTime];
        const wanted = url.searchParams.get('compliance');
        const list = all.filter((i) => !wanted || i.compliance === wanted);
        return json({ items: list, total: wanted ? list.length : 250 });
      }
      if (url.pathname === '/api/v1/pm-schedules') return json({ items: [], total: 0 });
      return undefined;
    },
  });
}

test('the default period is the previous calendar month', () => {
  expect(previousMonth('2026-11-16')).toEqual({ from: '2026-10-01', to: '2026-10-31' });
  expect(previousMonth('2026-01-05')).toEqual({ from: '2025-12-01', to: '2025-12-31' });
  expect(previousMonth('2028-03-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
});

describe('Preventive maintenance › Compliance', () => {
  test('rate, how it is computed, populations, sites and the work orders', async () => {
    const requests = complianceServer('manager');
    renderApp('/pm?view=compliance');
    expect(await screen.findByRole('heading', { name: 'PM compliance 50%' })).toBeTruthy();
    expect(
      screen.getByText(/4 of 8 PM work orders due in the period were completed on time/),
    ).toBeTruthy();
    expect(screen.getByText(/plus 3 grace days/)).toBeTruthy();
    expect(
      requests.some((r) => r.url === '/api/v1/pm-compliance?from=2026-10-01&to=2026-10-31'),
    ).toBe(true);
    const late = screen.getByRole('button', { name: /^2\s*Late$/ });
    expect(screen.getByRole('button', { name: /^1\s*Cancelled$/ })).toBeTruthy();

    const bySite = screen
      .getByRole('heading', { name: 'By site' })
      .closest('section') as HTMLElement;
    const bravo = within(bySite).getByText('BRAVO').closest('tr') as HTMLElement;
    expect(within(bravo).getByText('—')).toBeTruthy();
    expect(within(bySite).getByText('50%')).toBeTruthy();

    const list = screen
      .getByRole('heading', { name: 'PM work orders due in the period' })
      .closest('section') as HTMLElement;
    expect(
      await within(list).findByText('Showing 2 of 250. Export the list to see all of them.'),
    ).toBeTruthy();
    const row = within(list).getByRole('link', { name: 'WO-000012' }).closest('tr') as HTMLElement;
    expect(within(row).getByText('Oct 13, 2026')).toBeTruthy();
    expect(within(row).getByText('Oct 14, 2026')).toBeTruthy();
    expect(within(row).getByText('Late')).toBeTruthy();

    fireEvent.click(late);
    expect(await screen.findByRole('heading', { name: 'PM work orders: Late' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Weekly fan check')).toBeNull());
    expect(
      requests.some(
        (r) => r.url.includes('/pm-compliance/work-orders?') && r.url.includes('compliance=late'),
      ),
    ).toBe(true);
  });

  test('changing the period asks again; an inverted period is explained', async () => {
    const requests = complianceServer('admin');
    renderApp('/pm?view=compliance');
    await screen.findByRole('heading', { name: 'PM compliance 50%' });
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-07-01' } });
    await waitFor(() =>
      expect(
        requests.some((r) => r.url === '/api/v1/pm-compliance?from=2026-07-01&to=2026-10-31'),
      ).toBe(true),
    );
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-06-30' } });
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Choose a period whose start is not after its end.',
    );
  });

  test('a period without PM work has no rate', async () => {
    complianceServer('manager', {
      ...REPORT,
      totals: { due: 0, on_time: 0, late: 0, open: 0, cancelled: 0, rate: null },
      sites: [],
    });
    renderApp('/pm?view=compliance');
    expect(
      await screen.findByRole('heading', { name: 'No PM work was due in this period.' }),
    ).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'By site' })).toBeNull();
  });

  test('technicians have no Compliance view', async () => {
    complianceServer('technician');
    renderApp('/pm?view=compliance');
    expect(await screen.findByRole('button', { name: 'Schedules' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Compliance' })).toBeNull();
    expect(screen.queryByRole('heading', { name: /PM compliance/ })).toBeNull();
  });
});
