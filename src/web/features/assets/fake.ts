// A small fake of the asset API for component tests (imported by *.test.tsx files only).

import type { FieldDef } from '../../../shared/domain/custom-fields.ts';
import type { UserRole } from '../../../shared/domain/permissions.ts';
import type { AssetType } from '../../../shared/schemas/asset-types.ts';
import type { AssetDetail, AssetListItem } from '../../../shared/schemas/assets.ts';
import type { Lookup } from '../../../shared/schemas/lookups.ts';
import type { Site } from '../../../shared/schemas/sites.ts';
import { type FakeRequest, fakeServer, json } from '../../testing.tsx';

const STAMP = '2026-11-15T09:00:00.000Z';

export const SITE_A: Site = {
  id: '019a8c7e-0000-7000-8000-00000000a001',
  code: 'ALPHA',
  name: 'Alpha plant',
  time_zone: 'Europe/Rome',
  is_portal_enabled: false,
  is_portal_without_qr: false,
  has_portal_pin: false,
  version: 1,
  archived_at: null,
  created_at: STAMP,
  updated_at: STAMP,
};
export const SITE_B: Site = {
  ...SITE_A,
  id: '019a8c7e-0000-7000-8000-00000000b001',
  code: 'BRAVO',
  name: 'Bravo plant',
};

export const HIGH: Lookup = {
  id: '019a8c7e-0000-7000-8000-00000000c001',
  category: 'criticality',
  code: 'HIGH',
  label: 'High',
  sort_order: 1,
  version: 1,
  archived_at: null,
  created_at: STAMP,
  updated_at: STAMP,
};

export const PUMP_FIELDS: FieldDef[] = [
  { key: 'serial_no', label: 'Serial number', type: 'text', required: true },
  { key: 'power_kw', label: 'Power (kW)', type: 'number', required: false },
  { key: 'purchased_on', label: 'Purchased', type: 'date', required: false },
];
export const PUMP_TYPE: AssetType = {
  id: '019a8c7e-0000-7000-8000-00000000d001',
  code: 'PUMP',
  name: 'Pump',
  field_defs: PUMP_FIELDS,
  default_work_category_id: null,
  version: 1,
  archived_at: null,
  created_at: STAMP,
  updated_at: STAMP,
};

export function asset(overrides: Partial<AssetDetail> = {}): AssetDetail {
  return {
    id: crypto.randomUUID(),
    site_id: SITE_A.id,
    parent_id: null,
    kind: 'equipment',
    type_id: null,
    code: 'X',
    name: 'X',
    status: 'operational',
    criticality_id: null,
    custom_fields: {},
    version: 1,
    archived_at: null,
    created_at: STAMP,
    updated_at: STAMP,
    has_children: false,
    ancestors: [],
    ...overrides,
  };
}

export const HALL = asset({
  id: '019a8c7e-0000-7000-8000-0000000000a1',
  kind: 'location',
  code: 'HALL-1',
  name: 'Hall one',
  has_children: true,
});
export const PRESS = asset({
  id: '019a8c7e-0000-7000-8000-0000000000a2',
  parent_id: HALL.id,
  code: 'P-101',
  name: 'Feed pump',
  type_id: PUMP_TYPE.id,
  criticality_id: HIGH.id,
  status: 'down',
  custom_fields: { serial_no: 'SN-77', power_kw: 7.5, purchased_on: '2024-03-01' },
  ancestors: [{ id: HALL.id, code: HALL.code, name: HALL.name }],
});

/**
 * Serves sites, asset types, criticality and the given assets. `onWrite` may answer writes
 * (and anything else) first; unhandled writes echo the body back as the saved asset.
 */
export function assetServer(
  role: UserRole,
  assets: AssetDetail[],
  options: { siteIds?: string[]; onWrite?: (req: FakeRequest) => Response | undefined } = {},
) {
  return fakeServer(
    role,
    (req) => {
      const url = new URL(req.url, 'http://x');
      if (req.method === 'GET' && url.pathname === '/api/v1/sites') {
        return json({ items: [SITE_A, SITE_B], total: 2 });
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/asset-types') {
        return json({ items: [PUMP_TYPE], total: 1 });
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/lookups') {
        return json({ items: [HIGH], total: 1 });
      }
      const custom = options.onWrite?.(req);
      if (custom) return custom;
      if (req.method === 'GET' && url.pathname === '/api/v1/assets') {
        const parent = url.searchParams.get('parent_id');
        const q = (url.searchParams.get('q') ?? '').toLowerCase();
        const site = url.searchParams.get('site_id');
        const list: AssetListItem[] = assets
          .filter((a) => (parent === null ? true : (a.parent_id ?? 'none') === parent))
          .filter((a) => (site === null ? true : a.site_id === site))
          .filter((a) => `${a.code} ${a.name}`.toLowerCase().includes(q))
          .map(({ ancestors: _ancestors, ...a }) => a);
        return json({ items: list, total: list.length });
      }
      if (req.method === 'GET' && /^\/api\/v1\/assets\/[^/]+\/history$/.test(url.pathname)) {
        return json({ items: [], total: 0 });
      }
      // The asset page's PM panel (M6).
      if (req.method === 'GET' && url.pathname === '/api/v1/pm-schedules') {
        return json({ items: [], total: 0 });
      }
      // The asset page's Spare parts panel (M7).
      if (req.method === 'GET' && /^\/api\/v1\/assets\/[^/]+\/parts$/.test(url.pathname)) {
        return json({ items: [], total: 0 });
      }
      // The asset page's Sensors panel (M12).
      if (req.method === 'GET' && /^\/api\/v1\/assets\/[^/]+\/sensors$/.test(url.pathname)) {
        return json({ items: [], total: 0 });
      }
      // The rules of its sensors (M13).
      if (req.method === 'GET' && /^\/api\/v1\/assets\/[^/]+\/rules$/.test(url.pathname)) {
        return json({ items: [], total: 0 });
      }
      const one = url.pathname.match(/^\/api\/v1\/assets\/([^/]+)$/);
      if (req.method === 'GET' && one) {
        const found = assets.find((a) => a.id === one[1]);
        return found
          ? json(found)
          : json({ error: { code: 'NOT_FOUND', message: 'x', details: {} } }, 404);
      }
      if (req.method === 'POST' && url.pathname === '/api/v1/assets') {
        const created = asset({ ...(req.body as Partial<AssetDetail>), id: crypto.randomUUID() });
        assets.push(created);
        return json(created, 201);
      }
      const write = url.pathname.match(/^\/api\/v1\/assets\/([^/]+)(\/status)?$/);
      if ((req.method === 'PATCH' || req.method === 'POST') && write) {
        const current = assets.find((a) => a.id === write[1]) as AssetDetail;
        Object.assign(current, req.body as object, { version: current.version + 1 });
        return json(current);
      }
      return undefined;
    },
    { siteIds: options.siteIds ?? [SITE_A.id] },
  );
}
