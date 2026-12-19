// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { SeriesPoint } from '../../../shared/domain/telemetry.ts';
import type { Sensor } from '../../../shared/schemas/telemetry.ts';
import { apiError, type FakeRequest, json, renderApp } from '../../testing.tsx';
import { assetServer, HALL, PRESS } from '../assets/fake.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// jsdom cannot measure a chart; the chart's props are what matters here (B-93).
vi.mock('./SeriesChart.tsx', () => ({
  default: (props: { points: unknown[]; range: string }) => (
    <div data-testid="chart">
      {props.range}: {props.points.length} points
    </div>
  ),
}));

function sensor(overrides: Partial<Sensor>): Sensor {
  return {
    id: crypto.randomUUID(),
    site_id: PRESS.site_id,
    asset_id: PRESS.id,
    asset_code: PRESS.code,
    sensor_key: 'pressure',
    unit: 'bar',
    kind: 'gauge',
    last_value: null,
    last_at: null,
    has_readings: false,
    version: 1,
    archived_at: null,
    created_at: '2026-11-20T09:00:00.000Z',
    updated_at: '2026-11-20T09:00:00.000Z',
    ...overrides,
  };
}

const TEMP = sensor({
  sensor_key: 'temp',
  unit: '°C',
  last_value: 61.5,
  last_at: '2026-11-20T09:00:00.000Z',
  has_readings: true,
});
const AMPS = sensor({ sensor_key: 'amps', unit: 'A', kind: 'counter' });

/** History per sensor id and range; none: an empty period. */
type Histories = Record<string, Partial<Record<string, SeriesPoint[]>>>;

/** Serves the asset page with `sensors`; `onSensorWrite` answers sensor writes. */
function serve(
  role: 'technician' | 'manager',
  sensors: Sensor[],
  onSensorWrite: (req: FakeRequest) => Response = (req) => json(req.body, 201),
  histories: Histories = {},
) {
  return assetServer(role, [structuredClone(HALL), structuredClone(PRESS)], {
    onWrite: (req) => {
      const url = new URL(req.url, 'http://x');
      if (req.method === 'GET' && url.pathname === `/api/v1/assets/${PRESS.id}/sensors`) {
        const all = url.searchParams.get('include_archived') === 'true';
        const items = sensors.filter((s) => all || !s.archived_at);
        return json({ items, total: items.length });
      }
      const readings = url.pathname.match(/^\/api\/v1\/sensors\/([^/]+)\/readings$/);
      if (req.method === 'GET' && readings) {
        const id = readings[1] as string;
        const range = url.searchParams.get('range') ?? '24h';
        return json({
          sensor_id: id,
          unit: 'x',
          range,
          from: '',
          to: '',
          points: histories[id]?.[range] ?? [],
        });
      }
      if (req.method !== 'GET' && /sensors/.test(url.pathname)) return onSensorWrite(req);
      return undefined;
    },
  });
}

async function panel() {
  const heading = await screen.findByRole('heading', { name: 'Sensors' });
  return heading.closest('section') as HTMLElement;
}

describe('Asset sensors panel', () => {
  test('technicians see sensors with the latest reading in the site’s time zone, no actions', async () => {
    serve('technician', [AMPS, TEMP]);
    renderApp(`/assets/${PRESS.id}`);
    const section = await panel();
    // 09:00 UTC is 10:00 in Europe/Rome.
    expect(
      await within(section).findByText('Latest: 61.5 °C, Nov 20, 2026, 10:00 AM'),
    ).toBeTruthy();
    expect(within(section).getByText('No readings yet')).toBeTruthy();
    expect(within(section).getByText('A · Counter')).toBeTruthy();
    expect(within(section).queryByRole('button', { name: 'Add sensor' })).toBeNull();
    expect(within(section).queryByRole('button', { name: /^Edit/ })).toBeNull();
  });

  test('an empty panel says so; archived sensors are shown on request', async () => {
    serve('technician', [sensor({ sensor_key: 'old', archived_at: '2026-11-19T09:00:00.000Z' })]);
    renderApp(`/assets/${PRESS.id}`);
    const section = await panel();
    expect(
      await within(section).findByText('No sensors are configured on this asset.'),
    ).toBeTruthy();
    fireEvent.click(within(section).getByLabelText('Show archived'));
    expect(await within(section).findByText('old')).toBeTruthy();
    expect(within(section).getByText('Archived')).toBeTruthy();
  });

  test('a manager adds a sensor with an op_id', async () => {
    const requests = serve('manager', []);
    renderApp(`/assets/${PRESS.id}`);
    const section = await panel();
    fireEvent.click(await within(section).findByRole('button', { name: 'Add sensor' }));
    const dialog = screen.getByRole('dialog', { name: `New sensor on ${PRESS.code}` });
    fireEvent.change(within(dialog).getByLabelText('Key'), { target: { value: 'vibration' } });
    fireEvent.change(within(dialog).getByLabelText('Unit'), { target: { value: 'mm/s' } });
    fireEvent.change(within(dialog).getByLabelText('Kind'), { target: { value: 'gauge' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const post = requests.find((r) => r.method === 'POST');
    expect(post?.url).toBe(`/api/v1/assets/${PRESS.id}/sensors`);
    expect(post?.body).toMatchObject({ sensor_key: 'vibration', unit: 'mm/s', kind: 'gauge' });
    expect((post?.body as { op_id?: string } | undefined)?.op_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('a used key is explained', async () => {
    serve('manager', [], () => apiError(409, 'CODE_TAKEN'));
    renderApp(`/assets/${PRESS.id}`);
    const section = await panel();
    fireEvent.click(await within(section).findByRole('button', { name: 'Add sensor' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Key'), { target: { value: 'temp' } });
    fireEvent.change(within(dialog).getByLabelText('Unit'), { target: { value: 'C' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(
      await within(dialog).findByText(
        'This asset already has a sensor with this key (possibly an archived one).',
      ),
    ).toBeTruthy();
  });

  test('unit and kind change only while a sensor has no readings; the key never', async () => {
    const requests = serve('manager', [AMPS, TEMP], (req) => json(req.body));
    renderApp(`/assets/${PRESS.id}`);
    const section = await panel();
    fireEvent.click(await within(section).findByRole('button', { name: 'Edit temp' }));
    let dialog = screen.getByRole('dialog', { name: `Sensor temp on ${PRESS.code}` });
    expect((within(dialog).getByLabelText('Key') as HTMLInputElement).disabled).toBe(true);
    expect((within(dialog).getByLabelText('Unit') as HTMLInputElement).disabled).toBe(true);
    expect(
      within(dialog).getByText(/has readings, so its unit and kind cannot change/),
    ).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    fireEvent.click(within(section).getByRole('button', { name: 'Edit amps' }));
    dialog = screen.getByRole('dialog', { name: `Sensor amps on ${PRESS.code}` });
    fireEvent.change(within(dialog).getByLabelText('Unit'), { target: { value: 'mA' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const patch = requests.find((r) => r.method === 'PATCH');
    expect(patch?.url).toBe(`/api/v1/sensors/${AMPS.id}`);
    expect(patch?.body).toEqual({ version: 1, unit: 'mA' });
  });

  test('a manager archives a sensor', async () => {
    const requests = serve('manager', [AMPS], (req) => json(req.body ?? {}));
    renderApp(`/assets/${PRESS.id}`);
    const section = await panel();
    fireEvent.click(await within(section).findByRole('button', { name: 'Archive amps' }));
    await waitFor(() =>
      expect(requests.some((r) => r.url === `/api/v1/sensors/${AMPS.id}/archive`)).toBe(true),
    );
  });
});

describe('Asset sensors panel › meter readings (B-99)', () => {
  const HOURS = sensor({
    sensor_key: 'hours',
    unit: 'h',
    kind: 'counter',
    last_value: 1320,
    last_at: '2026-11-20T09:00:00.000Z',
    has_readings: true,
  });

  test('a technician enters a counter reading; gauges have no such action', async () => {
    const requests = serve('technician', [HOURS, TEMP], (_req) =>
      json({ ...HOURS, last_value: 1400 }),
    );
    renderApp(`/assets/${PRESS.id}`);
    const section = await panel();
    expect(within(section).queryByRole('button', { name: 'Enter a reading of temp' })).toBeNull();
    fireEvent.click(
      await within(section).findByRole('button', { name: 'Enter a reading of hours' }),
    );
    const dialog = screen.getByRole('dialog', { name: 'Reading of hours' });
    expect(within(dialog).getByText(/Its latest reading is 1,320 h\./)).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Reading (h)'), { target: { value: '1400' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const post = requests.find((r) => r.method === 'POST');
    expect(post?.url).toBe(`/api/v1/sensors/${HOURS.id}/readings`);
    expect(post?.body).toEqual({ value: 1400, at: expect.stringMatching(/Z$/) });
  });

  test('a lower reading is explained; an empty one is refused before sending', async () => {
    const requests = serve('technician', [HOURS], () =>
      apiError(409, 'METER_DECREASED', { latest: 1320 }),
    );
    renderApp(`/assets/${PRESS.id}`);
    const section = await panel();
    fireEvent.click(
      await within(section).findByRole('button', { name: 'Enter a reading of hours' }),
    );
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(requests.some((r) => r.method === 'POST')).toBe(false);
    fireEvent.change(within(dialog).getByLabelText('Reading (h)'), { target: { value: '12' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('alert').textContent).toContain(
        "lower than the meter's latest (1,320)",
      ),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('Asset sensors panel › history (B-93)', () => {
  const point = (at: string, min: number, max: number, avg: number, count: number) => ({
    at,
    min,
    max,
    avg,
    count,
  });

  test('a chart and a text summary per sensor; the period switch changes every chart', async () => {
    const requests = serve('technician', [TEMP], undefined, {
      [TEMP.id]: {
        '24h': [
          point('2026-11-20T08:00:00.000Z', 60, 60, 60, 1),
          point('2026-11-20T08:01:00.000Z', 58, 64, 61, 3),
        ],
        '7d': [point('2026-11-19T00:00:00.000Z', 40, 80, 55.5, 1)],
      },
    });
    renderApp(`/assets/${PRESS.id}`);
    const section = await panel();
    expect(await within(section).findByTestId('chart')).toBeTruthy();
    expect(within(section).getByTestId('chart').textContent).toBe('24h: 2 points');
    expect(
      within(section).getByText(
        'Last 24 hours: min 58 °C, average 60.75 °C, max 64 °C (4 readings).',
      ),
    ).toBeTruthy();
    const day = within(section).getByRole('button', { name: '24 hours' });
    expect(day.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(within(section).getByRole('button', { name: '7 days' }));
    expect(
      await within(section).findByText(
        'Last 7 days: min 40 °C, average 55.5 °C, max 80 °C (1 reading).',
      ),
    ).toBeTruthy();
    expect(
      within(section).getByRole('button', { name: '7 days' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(requests.some((r) => r.url === `/api/v1/sensors/${TEMP.id}/readings?range=7d`)).toBe(
      true,
    );

    fireEvent.click(within(section).getByRole('button', { name: '90 days' }));
    expect(await within(section).findByText('No readings in this period.')).toBeTruthy();
  });

  test('no period switch without sensors', async () => {
    serve('technician', []);
    renderApp(`/assets/${PRESS.id}`);
    const section = await panel();
    await within(section).findByText('No sensors are configured on this asset.');
    expect(within(section).queryByRole('button', { name: '24 hours' })).toBeNull();
  });
});
