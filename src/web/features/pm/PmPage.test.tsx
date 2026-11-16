// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { UserRole } from '../../../shared/domain/permissions.ts';
import type { PmForecastItem, PmSchedule, PmTemplate } from '../../../shared/schemas/pm.ts';
import { apiError, type FakeRequest, json, renderApp } from '../../testing.tsx';
import { assetServer, HALL, PRESS, SITE_A } from '../assets/fake.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const STAMP = '2026-11-16T09:00:00.000Z';
const TECH = { id: '019a8c7e-0000-7000-8000-0000000000c1', name: 'Tess Tech' };

const TEMPLATE: PmTemplate = {
  id: '019a8c7e-0000-7000-8000-0000000000d1',
  name: 'Monthly pump check',
  description: '',
  checklist: [],
  estimated_minutes: 45,
  version: 1,
  archived_at: null,
  created_at: STAMP,
  updated_at: STAMP,
};

function schedule(overrides: Partial<PmSchedule> = {}): PmSchedule {
  return {
    id: crypto.randomUUID(),
    site_id: SITE_A.id,
    asset_id: PRESS.id,
    asset_code: PRESS.code,
    asset_name: PRESS.name,
    asset_active: true,
    template_id: TEMPLATE.id,
    template_name: TEMPLATE.name,
    trigger_type: 'calendar',
    recurrence: 'fixed',
    interval_count: 3,
    interval_unit: 'months',
    anchor_on: '2026-12-01',
    next_due_on: '2026-12-01',
    lead_days: 0,
    priority: 'medium',
    assignee_id: null,
    assignee_name: null,
    open_wo: null,
    version: 1,
    archived_at: null,
    created_at: STAMP,
    updated_at: STAMP,
    ...overrides,
  };
}

function forecastItem(overrides: Partial<PmForecastItem>): PmForecastItem {
  return {
    due_on: '2026-11-20',
    overdue: false,
    estimated: false,
    schedule_id: crypto.randomUUID(),
    site_id: SITE_A.id,
    asset_id: PRESS.id,
    asset_code: PRESS.code,
    asset_name: PRESS.name,
    template_name: TEMPLATE.name,
    estimated_minutes: 45,
    priority: 'medium',
    assignee_name: null,
    wo: null,
    ...overrides,
  };
}

function pmServer(
  role: UserRole,
  initial: PmSchedule[],
  options: {
    forecast?: PmForecastItem[];
    onWrite?: (req: FakeRequest) => Response | undefined;
  } = {},
) {
  let items = [...initial];
  return assetServer(role, [structuredClone(HALL), structuredClone(PRESS)], {
    siteIds: [SITE_A.id],
    onWrite: (req) => {
      const url = new URL(req.url, 'http://x');
      if (req.method === 'GET' && url.pathname === '/api/v1/pm-templates') {
        return json({ items: [TEMPLATE], total: 1 });
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/work-orders/assignees') {
        return json([TECH]);
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/pm-forecast') {
        return json({ items: options.forecast ?? [], truncated: false });
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/pm-schedules') {
        const asset = url.searchParams.get('asset_id');
        const archived = url.searchParams.get('include_archived') === 'true';
        const list = items
          .filter((s) => asset === null || s.asset_id === asset)
          .filter((s) => archived || !s.archived_at);
        return json({ items: list, total: list.length });
      }
      const custom = options.onWrite?.(req);
      if (custom) return custom;
      if (req.method === 'POST' && url.pathname === '/api/v1/pm-schedules') {
        const created = schedule(req.body as Partial<PmSchedule>);
        items = [...items, created];
        return json(created, 201);
      }
      const one = url.pathname.match(/^\/api\/v1\/pm-schedules\/([^/]+)(?:\/(archive|restore))?$/);
      if (one && req.method === 'PATCH') {
        items = items.map((s) =>
          s.id === one[1] ? { ...s, ...(req.body as object), version: s.version + 1 } : s,
        );
        return json(items.find((s) => s.id === one[1]));
      }
      if (one?.[2] && req.method === 'POST') {
        items = items.map((s) =>
          s.id === one[1] ? { ...s, archived_at: one[2] === 'archive' ? STAMP : null } : s,
        );
        return json(items.find((s) => s.id === one[1]));
      }
      return undefined;
    },
  });
}

function change(container: HTMLElement, label: string, value: string) {
  fireEvent.change(within(container).getByLabelText(label), { target: { value } });
}

describe('Preventive maintenance › Schedules', () => {
  test('lists schedules with recurrence, next due and open work', async () => {
    pmServer('technician', [
      schedule({
        lead_days: 5,
        assignee_id: TECH.id,
        assignee_name: TECH.name,
        open_wo: { id: 'wo-1', number: 42 },
      }),
      schedule({
        asset_active: false,
        recurrence: 'floating',
        interval_count: 1,
        interval_unit: 'weeks',
        next_due_on: '2027-01-04',
      }),
    ]);
    renderApp('/pm');
    const [first, second] = (await screen.findAllByRole('link', { name: 'P-101' })).map(
      (link) => link.closest('tr') as HTMLElement,
    );
    expect(within(first as HTMLElement).getByText('Every 3 months · fixed dates')).toBeTruthy();
    expect(within(first as HTMLElement).getByText('created 5 days ahead')).toBeTruthy();
    expect(within(first as HTMLElement).getByText('Dec 1, 2026')).toBeTruthy();
    expect(within(first as HTMLElement).getByText('Tess Tech')).toBeTruthy();
    expect(
      within(first as HTMLElement)
        .getByRole('link', { name: 'WO-000042' })
        .getAttribute('href'),
    ).toBe('/work-orders/wo-1');
    expect(
      within(second as HTMLElement).getByText('Every week · after the last completion'),
    ).toBeTruthy();
    expect(within(second as HTMLElement).getByText(/Asset out of service/)).toBeTruthy();
    // Technicians only read.
    expect(screen.queryByRole('button', { name: 'Add schedule' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Edit/ })).toBeNull();
    expect(screen.getByRole('link', { name: 'PM templates' })).toBeTruthy();
  });

  test('a manager adds a schedule: asset search, template, recurrence, lead days', async () => {
    const requests = pmServer('manager', []);
    renderApp('/pm');
    fireEvent.click(await screen.findByRole('button', { name: 'Add schedule' }));
    const dialog = screen.getByRole('dialog');
    change(dialog, 'Asset', 'P-1');
    fireEvent.click(
      await within(dialog).findByRole('button', { name: 'Choose P-101 · Feed pump' }),
    );
    await within(dialog).findByRole('option', { name: TEMPLATE.name });
    change(dialog, 'Template', TEMPLATE.id);
    fireEvent.click(within(dialog).getByLabelText(/after the last completion/));
    change(dialog, 'Every', '2');
    change(dialog, 'Unit', 'weeks');
    change(dialog, 'First due date', '2026-12-07');
    // At most 13 lead days for every 2 weeks.
    change(dialog, 'Lead days', '14');
    const save = within(dialog).getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(within(dialog).getByText(/at most 13/)).toBeTruthy();
    change(dialog, 'Lead days', '3');
    change(dialog, 'Priority', 'high');
    await within(dialog).findByRole('option', { name: TECH.name });
    change(dialog, 'Assignee', TECH.id);
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const post = requests.find((r) => r.method === 'POST');
    expect(post?.body).toEqual({
      op_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      asset_id: PRESS.id,
      template_id: TEMPLATE.id,
      recurrence: 'floating',
      interval_count: 2,
      interval_unit: 'weeks',
      anchor_on: '2026-12-07',
      lead_days: 3,
      priority: 'high',
      assignee_id: TECH.id,
    });
    expect(await screen.findByRole('link', { name: 'P-101' })).toBeTruthy();
  });

  test('editing sends only the changed fields; the asset is fixed', async () => {
    const existing = schedule();
    const requests = pmServer('manager', [existing]);
    renderApp('/pm');
    fireEvent.click(await screen.findByRole('button', { name: `Edit P-101 ${TEMPLATE.name}` }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/The asset cannot be changed/)).toBeTruthy();
    expect(within(dialog).queryByLabelText('Asset')).toBeNull();
    await within(dialog).findByRole('option', { name: TEMPLATE.name });
    change(dialog, 'Every', '6');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requests.find((r) => r.method === 'PATCH')?.body).toEqual({
      version: 1,
      interval_count: 6,
    });
  });

  test('a lead-days refusal from the server is explained', async () => {
    pmServer('manager', [schedule()], {
      onWrite: (req) =>
        req.method === 'PATCH'
          ? apiError(400, 'VALIDATION_FAILED', { issues: [{ path: 'lead_days', message: 'x' }] })
          : undefined,
    });
    renderApp('/pm');
    fireEvent.click(await screen.findByRole('button', { name: `Edit P-101 ${TEMPLATE.name}` }));
    const dialog = screen.getByRole('dialog');
    change(dialog, 'Priority', 'low');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'The lead days must be shorter than the interval.',
    );
  });

  test('archive, and a restore refused while the template is archived', async () => {
    pmServer('manager', [schedule()], {
      onWrite: (req) =>
        req.url.endsWith('/restore') ? apiError(409, 'TEMPLATE_ARCHIVED') : undefined,
    });
    renderApp('/pm');
    fireEvent.click(await screen.findByRole('button', { name: `Archive P-101 ${TEMPLATE.name}` }));
    expect(await screen.findByText('No PM schedules yet.')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Show archived'));
    fireEvent.click(await screen.findByRole('button', { name: `Restore P-101 ${TEMPLATE.name}` }));
    expect((await screen.findByRole('alert')).textContent).toContain('Restore the template first');
  });

  test('requesters are told the page is not for them', async () => {
    pmServer('requester', []);
    renderApp('/pm');
    expect(await screen.findByText('You do not have access to this page.')).toBeTruthy();
  });
});

describe('Preventive maintenance › Forecast', () => {
  test('overdue first, then by week with task count and hours; work and estimates marked', async () => {
    pmServer('technician', [], {
      forecast: [
        forecastItem({ due_on: '2026-11-10', overdue: true }),
        forecastItem({ due_on: '2026-11-18', wo: { id: 'wo-7', number: 7 } }),
        forecastItem({ due_on: '2026-11-20', estimated_minutes: 75 }),
        forecastItem({ due_on: '2026-11-30', estimated: true, estimated_minutes: null }),
      ],
    });
    renderApp('/pm?view=forecast');
    const overdue = await screen.findByRole('region', { name: 'Overdue' });
    expect(within(overdue).getByText('1 task, 0.8 h')).toBeTruthy();
    expect(within(overdue).getByText('Not generated yet')).toBeTruthy();
    const week = screen.getByRole('region', { name: 'Week of Nov 16, 2026' });
    expect(within(week).getByText('2 tasks, 2 h')).toBeTruthy();
    expect(within(week).getByRole('link', { name: 'WO-000007' }).getAttribute('href')).toBe(
      '/work-orders/wo-7',
    );
    const next = screen.getByRole('region', { name: 'Week of Nov 30, 2026' });
    expect(within(next).getByText('Estimated')).toBeTruthy();
    expect(within(next).getByText('1 task, 0 h')).toBeTruthy();
    // Back to the schedules.
    fireEvent.click(screen.getByRole('button', { name: 'Schedules' }));
    expect(await screen.findByText('No PM schedules yet.')).toBeTruthy();
  });

  test('an empty forecast says so', async () => {
    pmServer('manager', []);
    renderApp('/pm?view=forecast');
    expect(await screen.findByText('No PM work due in the next 90 days.')).toBeTruthy();
  });
});

describe('Asset page › Preventive maintenance', () => {
  test("shows the asset's schedules; a manager adds one for this asset", async () => {
    const requests = pmServer('manager', [schedule({ next_due_on: '2027-03-01' })]);
    renderApp(`/assets/${PRESS.id}`);
    const panel = (await screen.findByRole('heading', { name: 'Preventive maintenance' })).closest(
      'section',
    ) as HTMLElement;
    expect(await within(panel).findByText('Mar 1, 2027')).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Add schedule' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('P-101')).toBeTruthy();
    expect(within(dialog).queryByLabelText('Asset')).toBeNull();
    await within(dialog).findByRole('option', { name: TEMPLATE.name });
    change(dialog, 'Template', TEMPLATE.id);
    change(dialog, 'First due date', '2026-12-15');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requests.find((r) => r.method === 'POST')?.body).toMatchObject({
      asset_id: PRESS.id,
      recurrence: 'fixed',
      interval_count: 1,
      interval_unit: 'months',
      anchor_on: '2026-12-15',
      lead_days: 0,
      priority: 'medium',
      assignee_id: null,
    });
  });

  test('technicians see the panel without Add; an empty panel says so', async () => {
    pmServer('technician', []);
    renderApp(`/assets/${PRESS.id}`);
    const panel = (await screen.findByRole('heading', { name: 'Preventive maintenance' })).closest(
      'section',
    ) as HTMLElement;
    expect(await within(panel).findByText('No PM schedules for this asset.')).toBeTruthy();
    expect(within(panel).queryByRole('button', { name: 'Add schedule' })).toBeNull();
  });
});
