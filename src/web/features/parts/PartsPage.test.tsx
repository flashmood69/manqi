// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { UserRole } from '../../../shared/domain/permissions.ts';
import type {
  AssetPart,
  Part,
  PartDetail,
  PartStock,
  StockItem,
  StockMovement,
} from '../../../shared/schemas/inventory.ts';
import { apiError, type FakeRequest, fakeServer, json, renderApp } from '../../testing.tsx';
import { assetServer, SITE_A as FAKE_SITE_A, HALL, PRESS } from '../assets/fake.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const STAMP = '2026-11-17T09:00:00.000Z';
const SITE_A = '019a8c7e-0000-7000-8000-0000000000a1';
const SITE_B = '019a8c7e-0000-7000-8000-0000000000b1';
const PCS = '019a8c7e-0000-7000-8000-0000000000c1';
const ASSET = '019a8c7e-0000-7000-8000-0000000000d1';

const SITES = [
  { id: SITE_A, code: 'ALPHA', name: 'Alpha plant', time_zone: 'UTC', archived_at: null },
  { id: SITE_B, code: 'BRAVO', name: 'Bravo plant', time_zone: 'UTC', archived_at: null },
];
const UNITS = [
  { id: PCS, category: 'unit', code: 'PCS', label: 'Pieces', sort_order: 0, archived_at: null },
];

function stock(overrides: Partial<PartStock> = {}): PartStock {
  return {
    id: crypto.randomUUID(),
    site_id: SITE_A,
    site_code: 'ALPHA',
    on_hand: 3,
    reorder_point: 5,
    is_low: true,
    low_since: null,
    version: 1,
    updated_at: STAMP,
    ...overrides,
  };
}

function part(overrides: Partial<PartDetail> = {}): PartDetail {
  return {
    id: crypto.randomUUID(),
    code: 'BRG-6204',
    name: 'Bearing 6204',
    unit_id: PCS,
    unit_code: 'PCS',
    unit_label: 'Pieces',
    version: 1,
    archived_at: null,
    created_at: STAMP,
    updated_at: STAMP,
    stock: [stock()],
    assets: [],
    ...overrides,
  };
}

/** A fake API around `parts`; `onWrite` may answer writes first. */
function partsServer(
  role: UserRole,
  parts: PartDetail[],
  options: {
    onWrite?: (req: FakeRequest) => Response | undefined;
    assetParts?: AssetPart[];
    movements?: StockMovement[];
    lowStock?: StockItem[];
  } = {},
) {
  let assetParts = options.assetParts ?? [];
  return fakeServer(
    role,
    (req) => {
      const url = new URL(req.url, 'http://x');
      if (req.method === 'GET' && url.pathname === '/api/v1/sites') {
        return json({ items: SITES, total: SITES.length });
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/lookups') {
        return json({ items: UNITS, total: UNITS.length });
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/parts') {
        const q = (url.searchParams.get('q') ?? '').toLowerCase();
        const list: Part[] = parts.filter((p) => `${p.code} ${p.name}`.toLowerCase().includes(q));
        return json({ items: list, total: list.length });
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/parts/low-stock') {
        const site = url.searchParams.get('site_id');
        const list = (options.lowStock ?? []).filter((i) => !site || i.stock.site_id === site);
        return json({ items: list, total: list.length });
      }
      const one = url.pathname.match(/^\/api\/v1\/parts\/([^/]+)$/);
      if (req.method === 'GET' && one) {
        const found = parts.find((p) => p.id === one[1]);
        return found ? json(found) : apiError(404, 'NOT_FOUND');
      }
      if (req.method === 'GET' && /^\/api\/v1\/assets\/[^/]+\/parts$/.test(url.pathname)) {
        return json({ items: assetParts, total: assetParts.length });
      }
      if (req.method === 'GET' && /^\/api\/v1\/parts\/[^/]+\/movements$/.test(url.pathname)) {
        const movements = options.movements ?? [];
        return json({ items: movements, total: movements.length });
      }
      const custom = options.onWrite?.(req);
      if (custom) return custom;
      if (req.method === 'POST' && url.pathname === '/api/v1/parts') {
        const body = req.body as { code: string; name: string };
        const created = part({ code: body.code.toUpperCase(), name: body.name, stock: [] });
        parts.push(created);
        return json(created, 201);
      }
      const link = url.pathname.match(/^\/api\/v1\/assets\/[^/]+\/parts\/([^/]+)$/);
      if (req.method === 'PUT' && link) {
        const target = parts.find((p) => p.id === link[1]) as PartDetail;
        assetParts = (req.body as { linked: boolean }).linked
          ? [
              ...assetParts,
              {
                part_id: target.id,
                code: target.code,
                name: target.name,
                unit_code: 'PCS',
                unit_label: 'Pieces',
                archived_at: null,
                stock: null,
              },
            ]
          : assetParts.filter((p) => p.part_id !== link[1]);
        return json({ items: assetParts, total: assetParts.length });
      }
      if (req.method === 'PUT' && /\/stock\//.test(url.pathname)) {
        return json(stock(req.body as Partial<PartStock>));
      }
      return undefined;
    },
    { siteIds: [SITE_A] },
  );
}

describe('Parts', () => {
  test('the catalog with stock of the user’s sites; low stock is marked in words', async () => {
    partsServer('technician', [part(), part({ code: 'SEAL-1', name: 'Shaft seal', stock: [] })]);
    renderApp('/parts');
    expect(await screen.findByRole('heading', { level: 1, name: 'Parts' })).toBeTruthy();
    const row = (await screen.findByRole('link', { name: 'BRG-6204' })).closest(
      'tr',
    ) as HTMLElement;
    expect(within(row).getByText('ALPHA: 3 PCS')).toBeTruthy();
    expect(within(row).getByText('Low')).toBeTruthy();
    const seal = screen.getByRole('link', { name: 'SEAL-1' }).closest('tr') as HTMLElement;
    expect(within(seal).getByText('Not stocked')).toBeTruthy();
    // Technicians only look.
    expect(screen.queryByRole('button', { name: 'Add part' })).toBeNull();
  });

  test('search and the site filter go to the server', async () => {
    const requests = partsServer('manager', [part()]);
    renderApp('/parts');
    await screen.findByRole('link', { name: 'BRG-6204' });
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'seal' } });
    fireEvent.change(screen.getByLabelText('Stocked at'), { target: { value: SITE_A } });
    await waitFor(() =>
      expect(
        requests.some((r) => r.url.includes('q=seal') && r.url.includes(`site_id=${SITE_A}`)),
      ).toBe(true),
    );
    expect(await screen.findByText('No parts found.')).toBeTruthy();
  });

  test('managers add a part with a unit and land on its page', async () => {
    const requests = partsServer('manager', [part()]);
    renderApp('/parts');
    fireEvent.click(await screen.findByRole('button', { name: 'Add part' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Code'), { target: { value: 'flt-1' } });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Filter' } });
    await within(dialog).findByRole('option', { name: 'Pieces (PCS)' });
    fireEvent.change(within(dialog).getByLabelText('Unit'), { target: { value: PCS } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Filter' })).toBeTruthy();
    const post = requests.find((r) => r.method === 'POST');
    expect(post?.body).toMatchObject({ code: 'flt-1', name: 'Filter', unit_id: PCS });
  });

  test('a taken code is explained', async () => {
    partsServer('admin', [part()], {
      onWrite: (req) => (req.method === 'POST' ? apiError(409, 'CODE_TAKEN') : undefined),
    });
    renderApp('/parts');
    fireEvent.click(await screen.findByRole('button', { name: 'Add part' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Code'), { target: { value: 'BRG-6204' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      'Another part already has this code',
    );
  });

  test('requesters are not shown the catalog', async () => {
    partsServer('requester', []);
    renderApp('/parts');
    expect(await screen.findByText('You do not have access to this page.')).toBeTruthy();
  });
});

describe('Part page', () => {
  test('stock per site with the reorder point; linked assets', async () => {
    const p = part({
      assets: [{ id: ASSET, site_id: SITE_A, code: 'P-101', name: 'Feed pump', archived_at: null }],
    });
    partsServer('technician', [p]);
    renderApp(`/parts/${p.id}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Bearing 6204' })).toBeTruthy();
    const row = (await screen.findByText('Alpha plant (ALPHA)')).closest('tr') as HTMLElement;
    expect(within(row).getByText('3 PCS')).toBeTruthy();
    expect(within(row).getByText('5')).toBeTruthy();
    expect(within(row).getByText('Low')).toBeTruthy();
    // Only the user's site; technicians change nothing.
    expect(screen.queryByText('Bravo plant (BRAVO)')).toBeNull();
    expect(screen.queryByRole('button', { name: /Reorder point/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.getByRole('link', { name: 'P-101 — Feed pump' }).getAttribute('href')).toBe(
      `/assets/${ASSET}`,
    );
  });

  test('a manager stocks the part in a site and sets the reorder point', async () => {
    const p = part({ stock: [] });
    const requests = partsServer('manager', [p]);
    renderApp(`/parts/${p.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Stock here ALPHA' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Reorder point (PCS)'), {
      target: { value: '2.5' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const put = requests.find((r) => r.method === 'PUT');
    expect(put?.url).toBe(`/api/v1/parts/${p.id}/stock/${SITE_A}`);
    expect(put?.body).toEqual({ reorder_point: 2.5 });
  });

  test('changing a reorder point sends the version; empty clears it', async () => {
    const p = part({ stock: [stock({ version: 4 })] });
    const requests = partsServer('manager', [p]);
    renderApp(`/parts/${p.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Reorder point ALPHA' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Reorder point (PCS)'), {
      target: { value: '' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(requests.some((r) => r.method === 'PUT')).toBe(true));
    expect(requests.find((r) => r.method === 'PUT')?.body).toEqual({
      version: 4,
      reorder_point: null,
    });
  });

  test('a unit locked by movements is explained', async () => {
    const p = part();
    partsServer('manager', [p], {
      onWrite: (req) => (req.method === 'PATCH' ? apiError(409, 'UNIT_IN_USE') : undefined),
    });
    renderApp(`/parts/${p.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Renamed' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      'the unit cannot change',
    );
  });

  test('an unknown part says so', async () => {
    partsServer('manager', []);
    renderApp(`/parts/${crypto.randomUUID()}`);
    expect(await screen.findByText('This part does not exist.')).toBeTruthy();
  });
});

describe('Asset spare parts panel', () => {
  test('staff see linked parts with stock of the asset’s site; managers link and unlink', async () => {
    const bearing = part();
    const seal = part({ code: 'SEAL-1', name: 'Shaft seal', stock: [] });
    let linked: AssetPart[] = [
      {
        part_id: bearing.id,
        code: bearing.code,
        name: bearing.name,
        unit_code: 'PCS',
        unit_label: 'Pieces',
        archived_at: null,
        stock: stock({ site_id: FAKE_SITE_A.id }),
      },
    ];
    const requests = assetServer('manager', [structuredClone(HALL), structuredClone(PRESS)], {
      onWrite: (req) => {
        const url = new URL(req.url, 'http://x');
        if (url.pathname === `/api/v1/assets/${PRESS.id}/parts` && req.method === 'GET') {
          return json({ items: linked, total: linked.length });
        }
        if (url.pathname === '/api/v1/parts' && req.method === 'GET') {
          return json({ items: [bearing, seal], total: 2 });
        }
        const link = url.pathname.match(/^\/api\/v1\/assets\/[^/]+\/parts\/([^/]+)$/);
        if (link && req.method === 'PUT') {
          linked = (req.body as { linked: boolean }).linked
            ? [
                ...linked,
                {
                  part_id: seal.id,
                  code: seal.code,
                  name: seal.name,
                  unit_code: 'PCS',
                  unit_label: 'Pieces',
                  archived_at: null,
                  stock: null,
                },
              ]
            : linked.filter((p) => p.part_id !== link[1]);
          return json({ items: linked, total: linked.length });
        }
        return undefined;
      },
    });
    renderApp(`/assets/${PRESS.id}`);
    const panel = (await screen.findByRole('heading', { name: 'Spare parts' })).closest(
      'section',
    ) as HTMLElement;
    expect(await within(panel).findByText('3 PCS on hand')).toBeTruthy();
    expect(within(panel).getByText('Low')).toBeTruthy();

    fireEvent.click(within(panel).getByRole('button', { name: 'Link part' }));
    const dialog = await screen.findByRole('dialog');
    // Parts already linked are not offered again.
    expect(within(dialog).queryByRole('button', { name: 'Link BRG-6204' })).toBeNull();
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Link SEAL-1' }));
    await waitFor(() =>
      expect(within(dialog).queryByRole('button', { name: 'Link SEAL-1' })).toBeNull(),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(await within(panel).findByText('Not stocked')).toBeTruthy();

    fireEvent.click(within(panel).getByRole('button', { name: 'Unlink BRG-6204' }));
    await waitFor(() => expect(within(panel).queryByText('3 PCS on hand')).toBeNull());
    expect(requests.filter((r) => r.method === 'PUT').map((r) => [r.url, r.body])).toEqual([
      [`/api/v1/assets/${PRESS.id}/parts/${seal.id}`, { linked: true }],
      [`/api/v1/assets/${PRESS.id}/parts/${bearing.id}`, { linked: false }],
    ]);
  });

  test('technicians see the panel without link buttons', async () => {
    assetServer('technician', [structuredClone(HALL), structuredClone(PRESS)], {
      onWrite: (req) =>
        req.url === `/api/v1/assets/${PRESS.id}/parts` ? json({ items: [], total: 0 }) : undefined,
    });
    renderApp(`/assets/${PRESS.id}`);
    expect(await screen.findByText('No spare parts are linked to this asset.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Link part' })).toBeNull();
  });
});

function movement(overrides: Partial<StockMovement> = {}): StockMovement {
  return {
    id: crypto.randomUUID(),
    part_id: 'p',
    part_code: 'BRG-6204',
    part_name: 'Bearing 6204',
    unit_code: 'PCS',
    site_id: SITE_A,
    site_code: 'ALPHA',
    movement_type: 'receive',
    quantity: 10,
    reason: null,
    wo_id: null,
    wo_number: null,
    user_id: 'u',
    user_name: 'Mia Manager',
    occurred_at: STAMP,
    created_at: STAMP,
    ...overrides,
  };
}

describe('stock movements on the part page', () => {
  test('the ledger shows each movement with its work order or reason', async () => {
    const p = part();
    partsServer('technician', [p], {
      movements: [
        movement({ movement_type: 'consume', quantity: -2, wo_id: 'w1', wo_number: 12 }),
        movement({ movement_type: 'adjust', quantity: -1.5, reason: 'Stock count' }),
        movement(),
      ],
    });
    renderApp(`/parts/${p.id}`);
    const ledger = (await screen.findByRole('heading', { name: 'Stock movements' })).closest(
      'section',
    ) as HTMLElement;
    const rows = await within(ledger).findAllByRole('row');
    expect(rows).toHaveLength(4);
    const [, used, adjusted, received] = rows as HTMLElement[];
    expect(within(used as HTMLElement).getByText('Used')).toBeTruthy();
    expect(within(used as HTMLElement).getByText('−2 PCS')).toBeTruthy();
    expect(
      within(used as HTMLElement)
        .getByRole('link', { name: 'WO-000012' })
        .getAttribute('href'),
    ).toBe('/work-orders/w1');
    expect(within(adjusted as HTMLElement).getByText('Stock count')).toBeTruthy();
    expect(within(received as HTMLElement).getByText('+10 PCS')).toBeTruthy();
    // Technicians receive and adjust nothing.
    expect(screen.queryByRole('button', { name: /^Receive/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Adjust/ })).toBeNull();
  });

  test('a part without movements says so', async () => {
    const p = part();
    partsServer('technician', [p]);
    renderApp(`/parts/${p.id}`);
    expect(await screen.findByText('No stock movements in your sites yet.')).toBeTruthy();
  });

  test('a manager receives stock; Save again after a failure reuses the op_id', async () => {
    const p = part();
    let fail = true;
    const requests = partsServer('manager', [p], {
      onWrite: (req) => {
        if (req.method !== 'POST' || !req.url.endsWith('/movements')) return undefined;
        if (fail) {
          fail = false;
          return apiError(500, 'INTERNAL_ERROR');
        }
        return json({}, 201);
      },
    });
    renderApp(`/parts/${p.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Receive ALPHA' }));
    const dialog = await screen.findByRole('dialog', { name: 'Receive stock at ALPHA' });
    const save = within(dialog).getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    const quantity = within(dialog).getByLabelText('Quantity (PCS)');
    fireEvent.change(quantity, { target: { value: '1.0001' } });
    expect(save.disabled).toBe(true);
    fireEvent.change(quantity, { target: { value: '12.5' } });
    fireEvent.click(save);
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const posts = requests.filter((r) => r.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(posts[0]?.url).toBe(`/api/v1/parts/${p.id}/movements`);
    expect(posts[0]?.body).toEqual({
      op_id: expect.any(String),
      site_id: SITE_A,
      movement_type: 'receive',
      quantity: 12.5,
    });
    const [first, second] = posts.map((r) => (r.body as { op_id: string }).op_id);
    expect(second).toBe(first);
  });

  test('an adjustment needs a reason and removes stock; too much is explained', async () => {
    const p = part();
    let refuse = true;
    const requests = partsServer('manager', [p], {
      onWrite: (req) => {
        if (req.method !== 'POST') return undefined;
        if (refuse) {
          refuse = false;
          return apiError(409, 'INSUFFICIENT_STOCK', { on_hand: 3 });
        }
        return json({}, 201);
      },
    });
    renderApp(`/parts/${p.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Adjust ALPHA' }));
    const dialog = await screen.findByRole('dialog', { name: 'Adjust stock at ALPHA' });
    const save = within(dialog).getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    fireEvent.change(within(dialog).getByLabelText('Quantity (PCS)'), { target: { value: '4' } });
    expect(save.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Count' } });
    fireEvent.click(save);
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'Not enough stock: 3 on hand.',
    );
    expect(requests.find((r) => r.method === 'POST')?.body).toMatchObject({
      movement_type: 'adjust',
      quantity: -4,
      reason: 'Count',
    });
    fireEvent.change(within(dialog).getByLabelText('Change'), { target: { value: 'add' } });
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requests.filter((r) => r.method === 'POST').at(-1)?.body).toMatchObject({
      quantity: 4,
    });
  });

  test('an archived part can be adjusted but not received; not stocked: no adjust', async () => {
    const p = part({ archived_at: STAMP });
    partsServer('manager', [p]);
    renderApp(`/parts/${p.id}`);
    expect(await screen.findByRole('button', { name: 'Adjust ALPHA' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Receive ALPHA' })).toBeNull();
    cleanup();
    const fresh = part({ stock: [] });
    partsServer('manager', [fresh]);
    renderApp(`/parts/${fresh.id}`);
    expect(await screen.findByRole('button', { name: 'Receive ALPHA' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Adjust ALPHA' })).toBeNull();
  });
});

describe('low stock', () => {
  const lowItem = (overrides: Partial<PartStock> = {}): StockItem => ({
    part_id: 'p1',
    code: 'BRG-6204',
    name: 'Bearing 6204',
    unit_code: 'PCS',
    stock: stock({ low_since: STAMP, ...overrides }),
  });

  test('reached from the catalog; lists low parts with on hand, reorder point and since when', async () => {
    partsServer('technician', [], { lowStock: [lowItem()] });
    const router = renderApp('/parts');
    fireEvent.click(await screen.findByRole('link', { name: 'Low stock' }));
    expect(router.state.location.pathname).toBe('/parts/low-stock');
    expect(await screen.findByRole('heading', { level: 1, name: 'Low stock' })).toBeTruthy();
    const row = (await screen.findByRole('link', { name: 'BRG-6204' })).closest(
      'tr',
    ) as HTMLElement;
    expect(within(row).getByText('ALPHA')).toBeTruthy();
    expect(within(row).getByText('3 PCS')).toBeTruthy();
    expect(within(row).getByText('5')).toBeTruthy();
    expect(within(row).getByText(/2026/)).toBeTruthy();
    // One site: no site filter.
    expect(screen.queryByLabelText('Site')).toBeNull();
  });

  test('nothing low says so; the site filter goes to the server', async () => {
    const requests = fakeServer(
      'admin',
      (req) => {
        const url = new URL(req.url, 'http://x');
        if (url.pathname === '/api/v1/sites') return json({ items: SITES, total: 2 });
        if (url.pathname === '/api/v1/parts/low-stock') return json({ items: [], total: 0 });
        return undefined;
      },
      {},
    );
    renderApp('/parts/low-stock');
    expect(
      await screen.findByText('Nothing is low. Every part is above its reorder point.'),
    ).toBeTruthy();
    fireEvent.change(await screen.findByLabelText('Site'), { target: { value: SITE_B } });
    await waitFor(() =>
      expect(requests.some((r) => r.url.includes(`site_id=${SITE_B}`))).toBe(true),
    );
  });

  test('requesters have no access', async () => {
    fakeServer('requester', () => undefined, { siteIds: [SITE_A] });
    renderApp('/parts/low-stock');
    expect(await screen.findByText('You do not have access to this page.')).toBeTruthy();
  });
});

describe('parts and stock files', () => {
  test('staff export the filtered catalog and the stock; only managers import', async () => {
    partsServer('technician', [part()]);
    renderApp(`/parts?q=brg&site_id=${SITE_A}`);
    const catalog = await screen.findByRole('group', { name: 'Catalog' });
    expect(within(catalog).getByRole('link', { name: 'Export CSV' }).getAttribute('href')).toBe(
      `/api/v1/parts?include_archived=false&q=brg&site_id=${SITE_A}&format=csv`,
    );
    const stockGroup = screen.getByRole('group', { name: 'Stock' });
    expect(within(stockGroup).getByRole('link', { name: 'Export JSON' }).getAttribute('href')).toBe(
      `/api/v1/parts/stock?site_id=${SITE_A}&format=json`,
    );
    expect(screen.queryByRole('button', { name: 'Import CSV' })).toBeNull();
  });

  test('a manager checks and imports a stock file', async () => {
    const requests = partsServer('manager', [part()], {
      onWrite: (req) =>
        req.url === '/api/v1/parts/stock/import'
          ? json({
              dry_run: (req.body as { dry_run: boolean }).dry_run,
              applied: !(req.body as { dry_run: boolean }).dry_run,
              rows: 1,
              errors: [],
              plan: { create: 0, update: 1, unchanged: 0 },
            })
          : undefined,
    });
    renderApp('/parts');
    const stockGroup = await screen.findByRole('group', { name: 'Stock' });
    fireEvent.click(within(stockGroup).getByRole('button', { name: 'Import CSV' }));
    const dialog = await screen.findByRole('dialog', { name: 'Import stock from CSV' });
    expect(within(dialog).getByText(/reason "CSV import"/)).toBeTruthy();
    const file = new File(['site,part,on_hand\nALPHA,BRG-6204,4'], 'stock.csv', {
      type: 'text/csv',
    });
    fireEvent.change(within(dialog).getByLabelText('CSV file'), { target: { files: [file] } });
    const check = within(dialog).getByRole('button', { name: 'Check file' }) as HTMLButtonElement;
    await waitFor(() => expect(check.disabled).toBe(false));
    fireEvent.click(check);
    expect(await within(dialog).findByText(/1 changed/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Import' }));
    expect(await within(dialog).findByRole('status')).toBeTruthy();
    const posts = requests.filter((r) => r.url === '/api/v1/parts/stock/import');
    expect(posts.map((r) => (r.body as { dry_run: boolean }).dry_run)).toEqual([true, false]);
  });

  test('the low-stock list exports what it shows', async () => {
    partsServer('technician', []);
    renderApp('/parts/low-stock');
    const link = await screen.findByRole('link', { name: 'Export CSV' });
    expect(link.getAttribute('href')).toBe('/api/v1/parts/low-stock?format=csv');
  });
});
