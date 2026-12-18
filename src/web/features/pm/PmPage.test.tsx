// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { UserRole } from '../../../shared/domain/permissions.ts';
import type {
  PmForecastItem,
  PmForecastMeterItem,
  PmSchedule,
  PmTemplate,
} from '../../../shared/schemas/pm.ts';
import type { Rule } from '../../../shared/schemas/rules.ts';
import type { Sensor } from '../../../shared/schemas/telemetry.ts';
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
    meter: null,
    version: 1,
    archived_at: null,
    created_at: STAMP,
    updated_at: STAMP,
    ...overrides,
  };
}

const HOURS_ID = '019a8c7e-0000-7000-8000-0000000000f1';

/** A meter schedule on the `hours` counter: every 500 h, due at 1,500 h (B-99). */
function meterSchedule(overrides: Partial<PmSchedule> = {}): PmSchedule {
  return schedule({
    trigger_type: 'meter',
    interval_count: null,
    interval_unit: null,
    anchor_on: null,
    next_due_on: null,
    meter: {
      sensor_id: HOURS_ID,
      sensor_key: 'hours',
      unit: 'h',
      interval: 500,
      next_due_value: 1500,
      value: 1320,
      value_at: STAMP,
    },
    ...overrides,
  });
}

function sensorOf(overrides: Partial<Sensor>): Sensor {
  return {
    id: crypto.randomUUID(),
    site_id: SITE_A.id,
    asset_id: PRESS.id,
    asset_code: PRESS.code,
    sensor_key: 'hours',
    unit: 'h',
    kind: 'counter',
    last_value: null,
    last_at: null,
    has_readings: false,
    version: 1,
    archived_at: null,
    created_at: STAMP,
    updated_at: STAMP,
    ...overrides,
  };
}

function ruleOf(overrides: Partial<Rule>): Rule {
  return {
    id: crypto.randomUUID(),
    site_id: SITE_A.id,
    asset_id: PRESS.id,
    sensor_id: HOURS_ID,
    sensor_key: 'hours',
    unit: 'h',
    name: 'Rule',
    operator: '>=',
    threshold: 1000,
    duration_s: 0,
    hysteresis: 0,
    action: 'alert_wo',
    wo_priority: 'medium',
    pm_template_id: TEMPLATE.id,
    pm_template_name: null,
    is_active: true,
    state: 'normal',
    pending_since: null,
    evaluated_at: null,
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
    meterForecast?: PmForecastMeterItem[];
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
        return json({
          items: options.forecast ?? [],
          truncated: false,
          meter: options.meterForecast ?? [],
        });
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
      trigger_type: 'calendar',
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

  test('meter schedules show their interval and the due reading against the meter (B-99)', async () => {
    pmServer('technician', [
      meterSchedule(),
      meterSchedule({
        recurrence: 'floating',
        meter: {
          sensor_id: HOURS_ID,
          sensor_key: 'hours',
          unit: 'h',
          interval: 250.5,
          next_due_value: 2000,
          value: null,
          value_at: null,
        },
      }),
    ]);
    renderApp('/pm');
    const [fixed, floating] = (await screen.findAllByRole('link', { name: 'P-101' })).map(
      (link) => link.closest('tr') as HTMLElement,
    );
    expect(within(fixed as HTMLElement).getByText('Every 500 h · fixed readings')).toBeTruthy();
    expect(within(fixed as HTMLElement).getByText('at 1,500 h (now 1,320 h)')).toBeTruthy();
    expect(
      within(floating as HTMLElement).getByText('Every 250.5 h · after the last completion'),
    ).toBeTruthy();
    expect(within(floating as HTMLElement).getByText('at 2,000 h (no reading yet)')).toBeTruthy();
  });

  test('editing a meter schedule: trigger and meter fixed, the next due reading editable', async () => {
    const requests = pmServer('manager', [meterSchedule()]);
    renderApp('/pm');
    fireEvent.click(await screen.findByRole('button', { name: `Edit P-101 ${TEMPLATE.name}` }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/Meter · hours · The trigger and the meter/)).toBeTruthy();
    expect(within(dialog).queryByLabelText('First due date')).toBeNull();
    expect(within(dialog).getByText(/The meter reads 1,320 h now\./)).toBeTruthy();
    await within(dialog).findByRole('option', { name: TEMPLATE.name });
    change(dialog, 'Next due reading (h)', '100');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requests.find((r) => r.method === 'PATCH')?.body).toEqual({
      version: 1,
      next_due_value: 100,
    });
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

  test('meter-based PM is listed apart, nearest to due first (B-99)', async () => {
    pmServer('technician', [], {
      meterForecast: [
        {
          schedule_id: crypto.randomUUID(),
          site_id: SITE_A.id,
          asset_id: PRESS.id,
          asset_code: PRESS.code,
          asset_name: PRESS.name,
          template_name: TEMPLATE.name,
          estimated_minutes: 90,
          priority: 'medium',
          assignee_name: null,
          sensor_key: 'hours',
          unit: 'h',
          due_value: 1500,
          value: 1320,
        },
      ],
    });
    renderApp('/pm?view=forecast');
    const meter = await screen.findByRole('region', { name: 'Meter-based PM' });
    expect(
      within(meter).getByText(`· ${TEMPLATE.name} · due at 1,500 h · now 1,320 h`, {
        exact: false,
      }),
    ).toBeTruthy();
    expect(within(meter).getByRole('link', { name: 'P-101' }).getAttribute('href')).toBe(
      `/assets/${PRESS.id}`,
    );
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

  test('a manager adds a meter schedule on one of the asset\u2019s counters (B-99)', async () => {
    const requests = pmServer('manager', [], {
      onWrite: (req) => {
        const url = new URL(req.url, 'http://x');
        if (req.method === 'GET' && url.pathname === `/api/v1/assets/${PRESS.id}/sensors`) {
          return json({
            items: [
              sensorOf({ id: HOURS_ID, sensor_key: 'hours', unit: 'h', last_value: 1320 }),
              sensorOf({ sensor_key: 'temp', unit: '°C', kind: 'gauge' }),
            ],
            total: 2,
          });
        }
        return undefined;
      },
    });
    renderApp(`/assets/${PRESS.id}`);
    const panel = (await screen.findByRole('heading', { name: 'Preventive maintenance' })).closest(
      'section',
    ) as HTMLElement;
    fireEvent.click(await within(panel).findByRole('button', { name: 'Add schedule' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByLabelText(/^Meter/));
    expect(within(dialog).queryByLabelText('First due date')).toBeNull();
    // Until a meter is chosen, the labels have no unit.
    expect(within(dialog).getByLabelText('First due reading')).toBeTruthy();
    // Only counters can drive meter PM.
    await within(dialog).findByRole('option', { name: 'hours (h)' });
    expect(within(dialog).queryByRole('option', { name: /temp/ })).toBeNull();
    await within(dialog).findByRole('option', { name: TEMPLATE.name });
    change(dialog, 'Template', TEMPLATE.id);
    change(dialog, 'Meter', HOURS_ID);
    expect(within(dialog).getByText(/The meter reads 1,320 h now\./)).toBeTruthy();
    const save = within(dialog).getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    change(dialog, 'Every (h)', '500');
    change(dialog, 'First due reading (h)', '1500');
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requests.find((r) => r.method === 'POST')?.body).toEqual({
      op_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      trigger_type: 'meter',
      asset_id: PRESS.id,
      sensor_id: HOURS_ID,
      template_id: TEMPLATE.id,
      recurrence: 'fixed',
      meter_interval: 500,
      next_due_value: 1500,
      priority: 'medium',
      assignee_id: null,
    });
  });

  test('an asset without counters says so in the meter choice', async () => {
    pmServer('manager', []);
    renderApp(`/assets/${PRESS.id}`);
    const panel = (await screen.findByRole('heading', { name: 'Preventive maintenance' })).closest(
      'section',
    ) as HTMLElement;
    fireEvent.click(await within(panel).findByRole('button', { name: 'Add schedule' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByLabelText(/^Meter/));
    expect(await within(dialog).findByText(/has no counter sensor/)).toBeTruthy();
  });

  test('condition-based PM: rules with a template are listed read-only', async () => {
    pmServer('technician', [], {
      onWrite: (req) => {
        const url = new URL(req.url, 'http://x');
        if (req.method === 'GET' && url.pathname === `/api/v1/assets/${PRESS.id}/rules`) {
          return json({
            items: [
              ruleOf({ name: 'Oil hours', pm_template_name: TEMPLATE.name }),
              ruleOf({ name: 'Idle check', pm_template_name: TEMPLATE.name, is_active: false }),
              ruleOf({ name: 'Alert only', action: 'alert', wo_priority: null }),
            ],
            total: 3,
          });
        }
        return undefined;
      },
    });
    renderApp(`/assets/${PRESS.id}`);
    const panel = (await screen.findByRole('heading', { name: 'Preventive maintenance' })).closest(
      'section',
    ) as HTMLElement;
    expect(await within(panel).findByText('Condition-based PM')).toBeTruthy();
    expect(within(panel).getByText(`Oil hours: hours ≥ 1,000 h → ${TEMPLATE.name}`)).toBeTruthy();
    expect(within(panel).getByText(/Idle check/).parentElement?.textContent).toContain('inactive');
    expect(within(panel).queryByText(/Alert only/)).toBeNull();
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
