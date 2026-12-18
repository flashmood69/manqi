// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Rule } from '../../../shared/schemas/rules.ts';
import type { Sensor } from '../../../shared/schemas/telemetry.ts';
import { apiError, type FakeRequest, json, renderApp } from '../../testing.tsx';
import { assetServer, HALL, PRESS } from '../assets/fake.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

vi.mock('./SeriesChart.tsx', () => ({ default: () => <div data-testid="chart" /> }));

const VIB: Sensor = {
  id: crypto.randomUUID(),
  site_id: PRESS.site_id,
  asset_id: PRESS.id,
  asset_code: PRESS.code,
  sensor_key: 'vib',
  unit: 'mm/s',
  kind: 'gauge',
  last_value: null,
  last_at: null,
  has_readings: false,
  version: 1,
  archived_at: null,
  created_at: '2026-12-18T09:00:00.000Z',
  updated_at: '2026-12-18T09:00:00.000Z',
};

const TEMPLATE = { id: crypto.randomUUID(), name: 'Bearing service' };

function rule(overrides: Partial<Rule>): Rule {
  return {
    id: crypto.randomUUID(),
    site_id: PRESS.site_id,
    asset_id: PRESS.id,
    sensor_id: VIB.id,
    sensor_key: 'vib',
    unit: 'mm/s',
    name: 'Vibration high',
    operator: '>',
    threshold: 8.5,
    duration_s: 0,
    hysteresis: 0,
    action: 'alert',
    wo_priority: null,
    pm_template_id: null,
    pm_template_name: null,
    is_active: true,
    state: 'normal',
    pending_since: null,
    evaluated_at: null,
    version: 1,
    archived_at: null,
    created_at: '2026-12-18T09:00:00.000Z',
    updated_at: '2026-12-18T09:00:00.000Z',
    ...overrides,
  };
}

/** The asset page with the `vib` sensor and `rules`; `onRuleWrite` answers rule writes. */
function serve(
  role: 'technician' | 'manager',
  rules: Rule[],
  onRuleWrite: (req: FakeRequest) => Response = (req) => json(req.body, 201),
  sensor: Sensor = VIB,
) {
  return assetServer(role, [structuredClone(HALL), structuredClone(PRESS)], {
    onWrite: (req) => {
      const url = new URL(req.url, 'http://x');
      if (req.method === 'GET' && url.pathname === `/api/v1/assets/${PRESS.id}/sensors`) {
        return json({ items: [sensor], total: 1 });
      }
      if (req.method === 'GET' && url.pathname === `/api/v1/assets/${PRESS.id}/rules`) {
        const all = url.searchParams.get('include_archived') === 'true';
        const items = rules.filter((r) => all || !r.archived_at);
        return json({ items, total: items.length });
      }
      if (req.method === 'GET' && /\/readings$/.test(url.pathname)) {
        return json({
          sensor_id: sensor.id,
          unit: 'x',
          range: '24h',
          from: '',
          to: '',
          points: [],
        });
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/pm-templates') {
        return json({ items: [TEMPLATE], total: 1 });
      }
      if (req.method !== 'GET' && /rules/.test(url.pathname)) return onRuleWrite(req);
      return undefined;
    },
  });
}

async function rulesBox() {
  const heading = await screen.findByRole('heading', { name: 'Rules on vib' });
  return heading.closest('section') as HTMLElement;
}

describe('Sensor rules (B-97)', () => {
  test('technicians read rules: condition, action and state; no controls', async () => {
    serve('technician', [
      rule({ duration_s: 300, state: 'firing' }),
      rule({
        name: 'Hot bearing',
        operator: '>=',
        threshold: 85,
        action: 'alert_wo',
        wo_priority: 'high',
        pm_template_id: TEMPLATE.id,
        pm_template_name: TEMPLATE.name,
        is_active: false,
      }),
    ]);
    renderApp(`/assets/${PRESS.id}`);
    const box = await rulesBox();
    expect(within(box).getByText('> 8.5 mm/s for 300 s')).toBeTruthy();
    expect(within(box).getByText('Firing')).toBeTruthy();
    expect(within(box).getByText('≥ 85 mm/s')).toBeTruthy();
    expect(within(box).getByText('Alert and High work order from Bearing service')).toBeTruthy();
    expect(within(box).getByText('Inactive')).toBeTruthy();
    expect(within(box).queryByRole('button')).toBeNull();
  });

  test('technicians see nothing for a sensor without rules', async () => {
    serve('technician', []);
    renderApp(`/assets/${PRESS.id}`);
    await screen.findByText('vib');
    expect(screen.queryByRole('heading', { name: 'Rules on vib' })).toBeNull();
  });

  test('a manager adds a work-order rule with a template and an op_id', async () => {
    const requests = serve('manager', []);
    renderApp(`/assets/${PRESS.id}`);
    const box = await rulesBox();
    expect(within(box).getByText('No rules on this sensor.')).toBeTruthy();
    fireEvent.click(within(box).getByRole('button', { name: 'Add rule to vib' }));
    const dialog = screen.getByRole('dialog', { name: 'New rule on vib' });
    fireEvent.change(within(dialog).getByLabelText('Name'), {
      target: { value: ' Vibration high ' },
    });
    fireEvent.change(within(dialog).getByLabelText('Condition'), { target: { value: '>=' } });
    fireEvent.change(within(dialog).getByLabelText('Threshold (mm/s)'), {
      target: { value: '8.5' },
    });
    fireEvent.change(within(dialog).getByLabelText('Duration (seconds)'), {
      target: { value: '300' },
    });
    fireEvent.change(within(dialog).getByLabelText('Action'), { target: { value: 'alert_wo' } });
    fireEvent.change(within(dialog).getByLabelText('Work order priority'), {
      target: { value: 'critical' },
    });
    const template = within(dialog).getByLabelText('PM template');
    await within(dialog).findByRole('option', { name: TEMPLATE.name });
    fireEvent.change(template, { target: { value: TEMPLATE.id } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const post = requests.find((r) => r.method === 'POST');
    expect(post?.url).toBe(`/api/v1/sensors/${VIB.id}/rules`);
    expect(post?.body).toEqual({
      op_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      name: 'Vibration high',
      operator: '>=',
      threshold: 8.5,
      duration_s: 300,
      hysteresis: 0,
      action: 'alert_wo',
      wo_priority: 'critical',
      pm_template_id: TEMPLATE.id,
      is_active: true,
    });
  });

  test('a missing threshold is refused before sending', async () => {
    const requests = serve('manager', []);
    renderApp(`/assets/${PRESS.id}`);
    const box = await rulesBox();
    fireEvent.click(within(box).getByRole('button', { name: 'Add rule to vib' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'R' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(
      await within(dialog).findByText('Some fields are not valid. Check them and try again.'),
    ).toBeTruthy();
    expect(requests.some((r) => r.method === 'POST')).toBe(false);
  });

  test('editing sends only the changes with the version; the reset is explained', async () => {
    const current = rule({ version: 3, action: 'alert_wo', wo_priority: 'low' });
    const requests = serve('manager', [current], (req) => json(req.body));
    renderApp(`/assets/${PRESS.id}`);
    const box = await rulesBox();
    fireEvent.click(within(box).getByRole('button', { name: 'Edit Vibration high' }));
    const dialog = screen.getByRole('dialog', { name: 'Rule Vibration high' });
    expect(within(dialog).getByText(/puts the rule back to Normal/)).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Threshold (mm/s)'), {
      target: { value: '9' },
    });
    fireEvent.change(within(dialog).getByLabelText('Action'), { target: { value: 'alert' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const patch = requests.find((r) => r.method === 'PATCH');
    expect(patch?.url).toBe(`/api/v1/rules/${current.id}`);
    expect(patch?.body).toEqual({ version: 3, threshold: 9, action: 'alert', wo_priority: null });
  });

  test('saving without changes sends nothing', async () => {
    const requests = serve('manager', [rule({})]);
    renderApp(`/assets/${PRESS.id}`);
    const box = await rulesBox();
    fireEvent.click(within(box).getByRole('button', { name: 'Edit Vibration high' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requests.some((r) => r.method === 'PATCH')).toBe(false);
  });

  test('deactivate, archive and restore', async () => {
    const active = rule({ version: 2 });
    const archived = rule({ name: 'Old rule', archived_at: '2026-12-17T09:00:00.000Z' });
    const requests = serve('manager', [active, archived], (req) => json(req.body ?? {}));
    renderApp(`/assets/${PRESS.id}`);
    const box = await rulesBox();
    fireEvent.click(within(box).getByRole('button', { name: 'Deactivate Vibration high' }));
    await waitFor(() =>
      expect(requests.find((r) => r.method === 'PATCH')?.body).toEqual({
        version: 2,
        is_active: false,
      }),
    );
    fireEvent.click(within(box).getByRole('button', { name: 'Archive Vibration high' }));
    await waitFor(() =>
      expect(requests.some((r) => r.url === `/api/v1/rules/${active.id}/archive`)).toBe(true),
    );

    fireEvent.click(screen.getByLabelText('Show archived'));
    // The list reloads with archived rows; the box is drawn again.
    const restore = await screen.findByRole('button', { name: 'Restore Old rule' });
    expect(screen.queryByRole('button', { name: 'Edit Old rule' })).toBeNull();
    fireEvent.click(restore);
    await waitFor(() =>
      expect(requests.some((r) => r.url === `/api/v1/rules/${archived.id}/restore`)).toBe(true),
    );
  });

  test('an archived sensor takes no new rules', async () => {
    serve('manager', [rule({})], undefined, { ...VIB, archived_at: '2026-12-17T09:00:00.000Z' });
    renderApp(`/assets/${PRESS.id}`);
    fireEvent.click(await screen.findByLabelText('Show archived'));
    const box = await rulesBox();
    expect(within(box).queryByRole('button', { name: 'Add rule to vib' })).toBeNull();
  });

  test('errors are explained', async () => {
    serve('manager', [], () => apiError(409, 'SENSOR_ARCHIVED'));
    renderApp(`/assets/${PRESS.id}`);
    const box = await rulesBox();
    fireEvent.click(within(box).getByRole('button', { name: 'Add rule to vib' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'R' } });
    fireEvent.change(within(dialog).getByLabelText('Threshold (mm/s)'), {
      target: { value: '1' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(
      await within(dialog).findByText('This sensor is archived, so it takes no new rules.'),
    ).toBeTruthy();
  });
});
