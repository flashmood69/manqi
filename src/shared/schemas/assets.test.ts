import { describe, expect, test } from 'vitest';
import {
  ASSET_KINDS,
  ASSET_STATUSES,
  assetListQuerySchema,
  assetStatusSchema,
  createAssetSchema,
  updateAssetSchema,
} from './assets.ts';

const ID = '019a8c7e-0000-7000-8000-0000000000e1';

describe('asset enumerations', () => {
  // Must match assets_kind_check and assets_status_check in 0005_assets.
  test('kinds, from container to part', () => {
    expect(ASSET_KINDS).toEqual(['location', 'equipment', 'component']);
  });

  test('statuses of PRD AST-03', () => {
    expect(ASSET_STATUSES).toEqual(['operational', 'degraded', 'down', 'decommissioned']);
  });
});

describe('asset request schemas', () => {
  test('create: defaults; code upper-cased', () => {
    expect(
      createAssetSchema.parse({
        op_id: ID,
        site_id: ID,
        kind: 'location',
        code: ' hall-1 ',
        name: 'Hall',
      }),
    ).toEqual({
      op_id: ID,
      site_id: ID,
      parent_id: null,
      kind: 'location',
      code: 'HALL-1',
      name: 'Hall',
      type_id: null,
      criticality_id: null,
      custom_fields: {},
    });
    const bad = createAssetSchema.safeParse({
      kind: 'building',
      code: 'P.1',
      name: '',
      custom_fields: [],
    });
    expect(bad.error?.issues.map((i) => i.path.join('.')).sort()).toEqual([
      'code',
      'custom_fields',
      'kind',
      'name',
      'op_id',
      'site_id',
    ]);
  });

  test('update: version plus at least one change; the site cannot be sent', () => {
    expect(updateAssetSchema.parse({ version: 3, parent_id: null })).toEqual({
      version: 3,
      parent_id: null,
    });
    expect(updateAssetSchema.safeParse({ version: 3 }).success).toBe(false);
    expect(updateAssetSchema.safeParse({ version: 3, site_id: ID }).success).toBe(false);
    expect(updateAssetSchema.safeParse({ version: 3, status: 'down' }).success).toBe(false);
  });

  test('criticality is an ordinary field of create and edit (B-34)', () => {
    expect(
      createAssetSchema.parse({ op_id: ID, site_id: ID, kind: 'location', code: 'H', name: 'H' })
        .criticality_id,
    ).toBeNull();
    expect(updateAssetSchema.parse({ version: 1, criticality_id: ID })).toEqual({
      version: 1,
      criticality_id: ID,
    });
    expect(updateAssetSchema.parse({ version: 1, criticality_id: null }).criticality_id).toBeNull();
  });

  test('status command: a known status, an optional note up to 500 characters', () => {
    expect(
      assetStatusSchema.parse({ version: 2, status: 'down', note: ' Bearing noise ' }),
    ).toEqual({ version: 2, status: 'down', note: 'Bearing noise' });
    expect(assetStatusSchema.parse({ version: 2, status: 'operational', note: '  ' })).toEqual({
      version: 2,
      status: 'operational',
      note: null,
    });
    expect(assetStatusSchema.parse({ version: 2, status: 'degraded' }).note).toBeNull();
    for (const bad of [
      { version: 2, status: 'broken' },
      { status: 'down' },
      { version: 2, status: 'down', note: 'x'.repeat(501) },
      { version: 2, status: 'down', reason: 'x' },
    ]) {
      expect(assetStatusSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  test('list query: status and criticality filters; sort by code, name or criticality', () => {
    expect(assetListQuerySchema.parse({}).sort).toBe('code');
    for (const sort of ['code', '-code', 'name', '-name', 'criticality', '-criticality']) {
      expect(assetListQuerySchema.parse({ sort }).sort).toBe(sort);
    }
    expect(assetListQuerySchema.safeParse({ sort: 'status' }).success).toBe(false);
    expect(assetListQuerySchema.parse({ status: 'down', criticality_id: ID })).toMatchObject({
      status: 'down',
      criticality_id: ID,
    });
    expect(assetListQuerySchema.safeParse({ status: 'broken' }).success).toBe(false);
  });

  test('list query: filters, top level as parent_id=none', () => {
    expect(
      assetListQuerySchema.parse({ parent_id: 'none', kind: 'equipment', q: ' pump ' }),
    ).toEqual({
      include_archived: false,
      limit: 50,
      offset: 0,
      sort: 'code',
      parent_id: 'none',
      kind: 'equipment',
      q: 'pump',
    });
    expect(assetListQuerySchema.safeParse({ parent_id: 'top' }).success).toBe(false);
  });
});
