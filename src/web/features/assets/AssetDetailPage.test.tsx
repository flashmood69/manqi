// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { AssetHistoryEntry } from '../../../shared/schemas/assets.ts';
import { apiError, json, renderApp } from '../../testing.tsx';
import { asset, assetServer, HALL, PRESS, PUMP_TYPE, SITE_A } from './fake.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Fresh copies: the fake server changes the assets it is given. */
function plant() {
  return [structuredClone(HALL), structuredClone(PRESS)];
}

describe('Asset detail', () => {
  test('where it sits, its fields formatted, children and the history section', async () => {
    assetServer('technician', plant());
    renderApp(`/assets/${PRESS.id}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Feed pump' })).toBeTruthy();
    const crumbs = screen.getByRole('navigation', { name: 'Location in the site' });
    expect(within(crumbs).getByRole('link', { name: 'HALL-1' }).getAttribute('href')).toBe(
      `/assets/${HALL.id}`,
    );
    expect(await within(crumbs).findByRole('link', { name: 'Alpha plant' })).toBeTruthy();
    expect(screen.getByText('Down')).toBeTruthy();
    expect(await screen.findByText('High')).toBeTruthy();
    expect(await screen.findByText('SN-77')).toBeTruthy();
    expect(screen.getByText('7.5')).toBeTruthy();
    expect(screen.getByText('Mar 1, 2024')).toBeTruthy();
    // 09:00 UTC is 10:00 in the site's zone (Europe/Rome).
    expect(screen.getAllByText('Nov 15, 2026, 10:00 AM')).toHaveLength(2);
    expect(screen.getByText('Nothing is registered below this asset.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Maintenance history' })).toBeTruthy();
    expect(await screen.findByText('No history yet.')).toBeTruthy();
    // Technicians only look, and can report a problem (B-29).
    expect(screen.getByRole('link', { name: 'Report a problem' }).getAttribute('href')).toBe(
      `/requests/new?asset=${PRESS.id}`,
    );
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change status' })).toBeNull();
  });

  test('children link to their pages; a component cannot hold new assets', async () => {
    assetServer('manager', plant());
    renderApp(`/assets/${HALL.id}`);
    const child = await screen.findByRole('link', { name: /P-101/ });
    expect(child.getAttribute('href')).toBe(`/assets/${PRESS.id}`);
    expect(screen.getByRole('button', { name: 'Add asset here' })).toBeTruthy();
    cleanup();
    assetServer('manager', [
      structuredClone(HALL),
      asset({ id: 'c1', kind: 'component', code: 'C-1', name: 'Seal' }),
    ]);
    renderApp('/assets/c1');
    await screen.findByRole('heading', { level: 1, name: 'Seal' });
    expect(screen.queryByRole('button', { name: 'Add asset here' })).toBeNull();
  });

  test('a manager edits name and fields: numbers converted, empty fields sent as null', async () => {
    const requests = assetServer('manager', plant());
    renderApp(`/assets/${PRESS.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit P-101' });
    expect(within(dialog).getByText(/Labels printed with the old code stop working/)).toBeTruthy();
    expect(within(dialog).getByText('HALL-1 · Hall one')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Name'), {
      target: { value: 'Main feed pump' },
    });
    await within(dialog).findByLabelText('Power (kW)');
    fireEvent.change(within(dialog).getByLabelText('Power (kW)'), { target: { value: '11' } });
    fireEvent.change(within(dialog).getByLabelText('Purchased'), { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Main feed pump' })).toBeTruthy();
    expect(requests.find((r) => r.method === 'PATCH')?.body).toEqual({
      version: 1,
      kind: 'equipment',
      code: 'P-101',
      name: 'Main feed pump',
      parent_id: HALL.id,
      type_id: PUMP_TYPE.id,
      criticality_id: PRESS.criticality_id,
      custom_fields: { serial_no: 'SN-77', power_kw: 11, purchased_on: null },
    });
  });

  test('server validation is shown next to the field', async () => {
    assetServer('manager', plant(), {
      onWrite: (req) =>
        req.method === 'PATCH'
          ? apiError(400, 'VALIDATION_FAILED', {
              issues: [
                {
                  path: 'parent_id',
                  message: 'cannot be the asset itself or one of its descendants',
                },
                { path: 'custom_fields.serial_no', message: 'is required' },
              ],
            })
          : undefined,
    });
    renderApp(`/assets/${PRESS.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(
      await within(dialog).findByText('cannot be the asset itself or one of its descendants'),
    ).toBeTruthy();
    const serial = within(dialog).getByLabelText(/Serial number/);
    expect(serial.getAttribute('aria-invalid')).toBe('true');
    expect(within(dialog).getByText('is required')).toBeTruthy();
    expect(within(dialog).getByRole('alert').textContent).toContain('Some fields are not valid');
  });

  test('"Add asset here" opens the form below this asset; the parent search offers fitting kinds', async () => {
    const motor = asset({ code: 'M-1', name: 'Motor', site_id: SITE_A.id });
    const requests = assetServer('manager', [...plant(), motor]);
    renderApp(`/assets/${HALL.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Add asset here' }));
    const dialog = screen.getByRole('dialog', { name: 'New asset' });
    expect(within(dialog).getByText('HALL-1 · Hall one')).toBeTruthy();
    expect((within(dialog).getByLabelText('Kind') as HTMLSelectElement).value).toBe('equipment');

    // A location cannot sit under equipment: only locations are offered.
    fireEvent.change(within(dialog).getByLabelText('Kind'), { target: { value: 'location' } });
    fireEvent.change(within(dialog).getByLabelText('Located in / part of'), {
      target: { value: '1' },
    });
    const results = await within(dialog).findByRole('list', { name: 'Matching assets' });
    expect(
      within(results)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['HALL-1 · Hall one']);
    expect(requests.some((r) => r.url === `/api/v1/assets?site_id=${SITE_A.id}&q=1&limit=20`)).toBe(
      true,
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move to top level' }));
    expect(within(dialog).getByText('Top level of the site')).toBeTruthy();
  });

  test('status change with a note', async () => {
    const requests = assetServer('manager', plant());
    renderApp(`/assets/${PRESS.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Change status' }));
    const dialog = screen.getByRole('dialog', { name: 'Status of P-101' });
    const save = within(dialog).getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    // Nothing to save until the status differs.
    expect(save.disabled).toBe(true);
    fireEvent.click(within(dialog).getByLabelText('Operational'));
    fireEvent.change(within(dialog).getByLabelText('Note (optional)'), {
      target: { value: 'Seal replaced' },
    });
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requests.find((r) => r.url.endsWith('/status'))?.body).toEqual({
      version: 1,
      status: 'operational',
      note: 'Seal replaced',
    });
    expect(await screen.findByText('Operational')).toBeTruthy();
  });

  test('archiving an asset with active children is explained', async () => {
    assetServer('manager', plant(), {
      onWrite: (req) =>
        req.url.endsWith('/archive')
          ? apiError(409, 'HAS_ACTIVE_CHILDREN', { children: 2 })
          : undefined,
    });
    renderApp(`/assets/${HALL.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Archive' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Archive or move the 2 assets below this one first.',
    );
  });

  test('restoring under an archived parent is explained', async () => {
    const archived = { ...structuredClone(PRESS), archived_at: '2026-11-15T09:00:00.000Z' };
    assetServer('manager', [structuredClone(HALL), archived], {
      onWrite: (req) =>
        req.url.endsWith('/restore') ? apiError(409, 'PARENT_ARCHIVED') : undefined,
    });
    renderApp(`/assets/${PRESS.id}`);
    expect(await screen.findByText('Archived')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Change status' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Restore it first');
  });

  test('an unknown asset, or one of another site, is "not found"', async () => {
    assetServer('technician', [], {
      onWrite: (req) =>
        req.url.startsWith('/api/v1/assets/')
          ? json({ error: { code: 'NOT_FOUND', message: 'x', details: {} } }, 404)
          : undefined,
    });
    renderApp(`/assets/${PRESS.id}`);
    expect(await screen.findByRole('heading', { name: 'Asset not found' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to assets' })).toBeTruthy();
  });
});

describe('Asset history', () => {
  const STAMP = '2026-11-15T09:00:00.000Z';
  function entry(overrides: Partial<AssetHistoryEntry>): AssetHistoryEntry {
    return {
      id: crypto.randomUUID(),
      type: 'asset_lifecycle',
      occurred_at: STAMP,
      actor_name: null,
      wo_id: null,
      wo_number: null,
      wo_title: null,
      wo_kind: null,
      wo_status: null,
      from_status: null,
      to_status: null,
      action: null,
      note: null,
      ...overrides,
    };
  }

  test('work orders link to their pages; status changes and lifecycle read as sentences; more pages load', async () => {
    const first = [
      entry({
        type: 'asset_status',
        from_status: 'operational',
        to_status: 'down',
        note: 'Bearing noise',
        actor_name: 'Mia Manager',
      }),
      entry({
        type: 'work_order_status',
        wo_id: 'w1',
        wo_number: 7,
        wo_title: 'Replace seal',
        wo_kind: 'corrective',
        wo_status: 'completed',
        from_status: 'completed',
        to_status: 'in_progress',
        note: 'Still drips',
        actor_name: 'Mia Manager',
      }),
      entry({
        type: 'work_order_created',
        wo_id: 'w2',
        wo_number: 8,
        wo_title: 'Monthly check',
        wo_kind: 'preventive',
        wo_status: 'open',
      }),
    ];
    const requests = assetServer('technician', plant(), {
      onWrite: (req) => {
        if (!req.url.includes('/history')) return undefined;
        return req.url.includes('offset=0')
          ? json({ items: first, total: 4 })
          : json({ items: [entry({ action: 'create' })], total: 4 });
      },
    });
    renderApp(`/assets/${PRESS.id}`);
    expect(await screen.findByText('Status Operational → Down')).toBeTruthy();
    expect(screen.getByText('Bearing noise')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'WO-000007' }).getAttribute('href')).toBe(
      '/work-orders/w1',
    );
    expect(screen.getByText('reopened')).toBeTruthy();
    expect(screen.getByText('created (Preventive)')).toBeTruthy();
    expect(screen.getAllByText(/· System$/)).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('Asset created')).toBeTruthy();
    expect(requests.some((r) => r.url.endsWith('/history?limit=50&offset=3'))).toBe(true);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull());
  });
});
