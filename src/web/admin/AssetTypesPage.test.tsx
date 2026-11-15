// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { UserRole } from '../../shared/domain/permissions.ts';
import type { AssetType } from '../../shared/schemas/asset-types.ts';
import type { Lookup } from '../../shared/schemas/lookups.ts';
import { apiError, type FakeRequest, fakeServer, json, renderApp } from '../testing.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const STAMP = '2026-11-15T09:00:00.000Z';

function category(code: string, label: string, archived = false): Lookup {
  return {
    id: crypto.randomUUID(),
    category: 'work_category',
    code,
    label,
    sort_order: 0,
    version: 1,
    archived_at: archived ? STAMP : null,
    created_at: STAMP,
    updated_at: STAMP,
  };
}

const MECH = category('MECH', 'Mechanical');
const ELEC = category('ELEC', 'Electrical');
const OLD = category('OLD', 'Old category', true);

function assetType(overrides: Partial<AssetType> = {}): AssetType {
  return {
    id: crypto.randomUUID(),
    code: 'PUMP',
    name: 'Pump',
    field_defs: [
      { key: 'serial_no', label: 'Serial number', type: 'text', required: true },
      {
        key: 'maker',
        label: 'Manufacturer',
        type: 'select',
        required: false,
        options: ['ACME', 'Globex'],
      },
    ],
    default_work_category_id: MECH.id,
    version: 1,
    archived_at: null,
    created_at: STAMP,
    updated_at: STAMP,
    ...overrides,
  };
}

function typesServer(
  role: UserRole,
  initial: AssetType[],
  onWrite?: (req: FakeRequest) => Response | undefined,
) {
  let items = [...initial];
  return fakeServer(role, (req) => {
    if (req.method === 'GET' && req.url.startsWith('/api/v1/lookups?')) {
      const list = [MECH, ELEC, OLD];
      return json({ items: list, total: list.length });
    }
    if (req.method === 'GET' && req.url.startsWith('/api/v1/asset-types?')) {
      const params = new URL(req.url, 'http://x').searchParams;
      const list = items.filter((a) => params.get('include_archived') === 'true' || !a.archived_at);
      return json({ items: list, total: list.length });
    }
    const custom = onWrite?.(req);
    if (custom) return custom;
    if (req.method === 'POST' && req.url === '/api/v1/asset-types') {
      const created = assetType(req.body as Partial<AssetType>);
      items = [...items, created];
      return json(created, 201);
    }
    if (req.method === 'PATCH') {
      const id = req.url.split('/').pop();
      items = items.map((a) =>
        a.id === id ? { ...a, ...(req.body as object), version: a.version + 1 } : a,
      );
      return json(items.find((a) => a.id === id));
    }
    const archive = req.url.match(/^\/api\/v1\/asset-types\/(.+)\/(archive|restore)$/);
    if (req.method === 'POST' && archive) {
      items = items.map((a) =>
        a.id === archive[1] ? { ...a, archived_at: archive[2] === 'archive' ? STAMP : null } : a,
      );
      return json(items.find((a) => a.id === archive[1]));
    }
    return undefined;
  });
}

function change(container: HTMLElement, label: string, value: string) {
  fireEvent.change(within(container).getByLabelText(label), { target: { value } });
}

describe('Admin › Asset types', () => {
  test('lists types with field count and default category', async () => {
    typesServer('manager', [
      assetType(),
      assetType({ code: 'FAN', name: 'Fan', field_defs: [], default_work_category_id: null }),
    ]);
    renderApp('/admin/asset-types');
    const row = (await screen.findByText('PUMP')).closest('tr') as HTMLElement;
    expect(within(row).getByText('Pump')).toBeTruthy();
    expect(within(row).getByText('2')).toBeTruthy();
    expect(await within(row).findByText('Mechanical')).toBeTruthy();
    const fan = screen.getByText('FAN').closest('tr') as HTMLElement;
    expect(within(fan).getByText('0')).toBeTruthy();
    expect(within(fan).getByText('—')).toBeTruthy();
  });

  test('creates a type with fields of each kind and a default category', async () => {
    const requests = typesServer('admin', []);
    renderApp('/admin/asset-types');
    fireEvent.click(await screen.findByRole('button', { name: 'Add asset type' }));
    const dialog = screen.getByRole('dialog', { name: 'New asset type' });
    change(dialog, 'Code', 'motor');
    change(dialog, 'Name', 'Electric motor');
    change(dialog, 'Default work category', ELEC.id);
    // Archived categories are not offered for a new choice.
    expect(within(dialog).queryByRole('option', { name: 'Old category' })).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Add field' }));
    const first = within(dialog).getByRole('group', { name: 'Field 1' });
    change(first, 'Key', 'power_kw');
    change(first, 'Label', 'Power (kW)');
    change(first, 'Type', 'number');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add field' }));
    const second = within(dialog).getByRole('group', { name: 'Field 2' });
    change(second, 'Key', 'maker');
    change(second, 'Label', 'Manufacturer');
    change(second, 'Type', 'select');
    change(second, 'Options (one per line)', 'ACME\n\n Globex \n');
    fireEvent.click(within(second).getByLabelText('Required'));
    // The second field goes first.
    fireEvent.click(within(second).getByRole('button', { name: 'Move up' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const post = requests.find((r) => r.method === 'POST');
    expect(post?.body).toEqual({
      op_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      code: 'motor',
      name: 'Electric motor',
      default_work_category_id: ELEC.id,
      field_defs: [
        {
          key: 'maker',
          label: 'Manufacturer',
          type: 'select',
          required: true,
          options: ['ACME', 'Globex'],
        },
        { key: 'power_kw', label: 'Power (kW)', type: 'number', required: false },
      ],
    });
  });

  test('editing: code, saved keys and types are fixed; fields can be removed', async () => {
    const pump = assetType();
    const requests = typesServer('admin', [pump]);
    renderApp('/admin/asset-types');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit PUMP' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit PUMP' });
    expect((within(dialog).getByLabelText('Code') as HTMLInputElement).readOnly).toBe(true);
    const first = within(dialog).getByRole('group', { name: 'Field 1' });
    expect((within(first).getByLabelText('Key') as HTMLInputElement).readOnly).toBe(true);
    expect((within(first).getByLabelText('Type') as HTMLSelectElement).disabled).toBe(true);
    // The first field cannot move up, the last cannot move down.
    expect(
      (within(first).getByRole('button', { name: 'Move up' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.click(within(first).getByRole('button', { name: 'Remove' }));
    change(dialog, 'Name', 'Centrifugal pump');
    change(dialog, 'Default work category', '');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Centrifugal pump')).toBeTruthy();
    expect(requests.find((r) => r.method === 'PATCH')?.body).toEqual({
      version: 1,
      name: 'Centrifugal pump',
      default_work_category_id: null,
      field_defs: [pump.field_defs[1]],
    });
  });

  test('an archived default category stays selectable on its type', async () => {
    typesServer('admin', [assetType({ default_work_category_id: OLD.id })]);
    renderApp('/admin/asset-types');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit PUMP' }));
    const dialog = screen.getByRole('dialog');
    const select = within(dialog).getByLabelText('Default work category') as HTMLSelectElement;
    expect(select.value).toBe(OLD.id);
    expect(within(dialog).getByRole('option', { name: 'Old category (archived)' })).toBeTruthy();
  });

  test('FIELD_IN_USE names the fields and options that still have values', async () => {
    typesServer('admin', [assetType()], (req) =>
      req.method === 'PATCH'
        ? apiError(409, 'FIELD_IN_USE', {
            fields: ['serial_no'],
            options: [{ key: 'maker', option: 'Globex' }],
          })
        : undefined,
    );
    renderApp('/admin/asset-types');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit PUMP' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(
      within(within(dialog).getByRole('group', { name: 'Field 1' })).getByRole('button', {
        name: 'Remove',
      }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('Some assets still have values');
    expect(alert.textContent).toContain('serial_no');
    expect(alert.textContent).toContain('maker: Globex');
  });

  test('a code used by an archived type is explained', async () => {
    typesServer('admin', [], (req) =>
      req.method === 'POST' ? apiError(409, 'CODE_TAKEN') : undefined,
    );
    renderApp('/admin/asset-types');
    fireEvent.click(await screen.findByRole('button', { name: 'Add asset type' }));
    const dialog = screen.getByRole('dialog');
    change(dialog, 'Code', 'OLD');
    change(dialog, 'Name', 'Old');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      'possibly by an archived type',
    );
  });

  test('archive hides the type until "Show archived"', async () => {
    typesServer('admin', [assetType()]);
    renderApp('/admin/asset-types');
    fireEvent.click(await screen.findByRole('button', { name: 'Archive PUMP' }));
    expect(await screen.findByText('No asset types yet.')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Show archived'));
    expect(await screen.findByRole('button', { name: 'Restore PUMP' })).toBeTruthy();
  });

  test('technicians and requesters are told the page is not for them', async () => {
    for (const role of ['technician', 'requester'] as const) {
      fakeServer(role);
      renderApp('/admin/asset-types');
      expect(await screen.findByText('You do not have access to this page.')).toBeTruthy();
      cleanup();
    }
  });

  test('the admin hub links to asset types for admins and managers', async () => {
    for (const role of ['admin', 'manager'] as const) {
      fakeServer(role);
      renderApp('/admin');
      expect(await screen.findByRole('link', { name: /Asset types/ })).toBeTruthy();
      cleanup();
    }
  });
});
