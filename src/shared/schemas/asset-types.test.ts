import { expect, test } from 'vitest';
import {
  assetTypeListQuerySchema,
  createAssetTypeSchema,
  updateAssetTypeSchema,
} from './asset-types.ts';

const OP_ID = '019a8c7e-0000-7000-8000-0000000000e1';
const CATEGORY_ID = '019a8c7e-0000-7000-8000-0000000000e2';
const FIELD = { key: 'serial_no', label: 'Serial number', type: 'text', required: true };

test('create: code upper-cased; fields and default category optional', () => {
  expect(createAssetTypeSchema.parse({ op_id: OP_ID, code: ' pump ', name: ' Pump ' })).toEqual({
    op_id: OP_ID,
    code: 'PUMP',
    name: 'Pump',
    field_defs: [],
    default_work_category_id: null,
  });
  expect(
    createAssetTypeSchema.parse({
      op_id: OP_ID,
      code: 'PUMP',
      name: 'Pump',
      field_defs: [FIELD],
      default_work_category_id: CATEGORY_ID,
    }),
  ).toMatchObject({ field_defs: [FIELD], default_work_category_id: CATEGORY_ID });
  const bad = createAssetTypeSchema.safeParse({
    code: 'a b',
    name: '',
    field_defs: [{ ...FIELD, key: 'Serial' }],
    default_work_category_id: 'x',
  });
  expect(bad.error?.issues.map((i) => i.path.join('.')).sort()).toEqual([
    'code',
    'default_work_category_id',
    'field_defs.0.key',
    'name',
    'op_id',
  ]);
});

test('update: version plus at least one change; code cannot be sent', () => {
  expect(updateAssetTypeSchema.parse({ version: 2, default_work_category_id: null })).toEqual({
    version: 2,
    default_work_category_id: null,
  });
  expect(updateAssetTypeSchema.parse({ version: 1, field_defs: [] })).toEqual({
    version: 1,
    field_defs: [],
  });
  expect(updateAssetTypeSchema.safeParse({ version: 1 }).success).toBe(false);
  expect(updateAssetTypeSchema.safeParse({ version: 1, code: 'X', name: 'X' }).success).toBe(false);
  expect(updateAssetTypeSchema.safeParse({ name: 'X' }).success).toBe(false);
});

test('list query: search and export format', () => {
  expect(assetTypeListQuerySchema.parse({ q: ' pump ', format: 'csv' })).toEqual({
    include_archived: false,
    limit: 500,
    offset: 0,
    q: 'pump',
    format: 'csv',
  });
});
