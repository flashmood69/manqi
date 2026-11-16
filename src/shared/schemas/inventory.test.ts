import { describe, expect, test } from 'vitest';
import {
  createPartSchema,
  createStockMovementSchema,
  movementListQuerySchema,
  partListQuerySchema,
  positiveQuantitySchema,
  QUANTITY_MAX,
  quantitySchema,
  STOCK_MOVEMENT_TYPES,
  setAssetPartSchema,
  setPartStockSchema,
  updatePartSchema,
  woPartMovementSchema,
} from './inventory.ts';

const OP_ID = '019a8c7e-0000-7000-8000-000000000001';
const UNIT_ID = '019a8c7e-0000-7000-8000-000000000002';

test('the movement types match the stock_movements_type_check of migration 0014', () => {
  expect(STOCK_MOVEMENT_TYPES).toEqual(['receive', 'adjust', 'consume', 'return']);
});

describe('quantitySchema', () => {
  test('0 up to the numeric(14,3) maximum, with at most 3 decimals', () => {
    for (const value of [0, 0.001, 12.5, QUANTITY_MAX]) {
      expect(quantitySchema.parse(value)).toBe(value);
    }
    for (const value of [-0.001, QUANTITY_MAX + 1, 1.0001, Number.NaN, '1']) {
      expect(quantitySchema.safeParse(value).success, String(value)).toBe(false);
    }
  });
});

describe('parts', () => {
  test('create: code upper-cased, name trimmed', () => {
    expect(
      createPartSchema.parse({
        op_id: OP_ID,
        code: 'brg-6204',
        name: ' Bearing ',
        unit_id: UNIT_ID,
      }),
    ).toEqual({ op_id: OP_ID, code: 'BRG-6204', name: 'Bearing', unit_id: UNIT_ID });
    expect(
      createPartSchema.safeParse({ op_id: OP_ID, code: 'a b', name: 'x', unit_id: UNIT_ID })
        .success,
    ).toBe(false);
  });

  test('update: name or unit, never the code', () => {
    expect(updatePartSchema.parse({ version: 1, name: 'New' })).toEqual({
      version: 1,
      name: 'New',
    });
    expect(updatePartSchema.safeParse({ version: 1 }).success).toBe(false);
    expect(updatePartSchema.safeParse({ version: 1, code: 'X' }).success).toBe(false);
  });

  test('list query: search, site and paging', () => {
    expect(partListQuerySchema.parse({ q: ' seal ', site_id: UNIT_ID })).toEqual({
      q: 'seal',
      site_id: UNIT_ID,
      include_archived: false,
      limit: 100,
      offset: 0,
    });
    expect(partListQuerySchema.safeParse({ limit: '501' }).success).toBe(false);
  });

  test('stock: a reorder point or null, with an optional version', () => {
    expect(setPartStockSchema.parse({ reorder_point: null })).toEqual({ reorder_point: null });
    expect(setPartStockSchema.parse({ version: 2, reorder_point: 1.5 })).toEqual({
      version: 2,
      reorder_point: 1.5,
    });
    expect(setPartStockSchema.safeParse({}).success).toBe(false);
    expect(setPartStockSchema.safeParse({ reorder_point: 1, on_hand: 3 }).success).toBe(false);
  });

  test('asset link: linked true or false', () => {
    expect(setAssetPartSchema.parse({ linked: false })).toEqual({ linked: false });
    expect(setAssetPartSchema.safeParse({ linked: 'true' }).success).toBe(false);
  });
});

describe('stock movements', () => {
  const SITE_ID = '019a8c7e-0000-7000-8000-000000000003';

  test('positive quantities: more than 0, at most 3 decimals', () => {
    expect(positiveQuantitySchema.parse(0.001)).toBe(0.001);
    for (const value of [0, -1, 1.0001]) {
      expect(positiveQuantitySchema.safeParse(value).success, String(value)).toBe(false);
    }
  });

  test('receive takes a positive quantity and no reason', () => {
    const receive = { op_id: OP_ID, site_id: SITE_ID, movement_type: 'receive', quantity: 4 };
    expect(createStockMovementSchema.parse(receive)).toEqual(receive);
    expect(createStockMovementSchema.safeParse({ ...receive, quantity: -4 }).success).toBe(false);
    expect(createStockMovementSchema.safeParse({ ...receive, reason: 'x' }).success).toBe(false);
  });

  test('adjust takes a signed, non-zero quantity and a reason', () => {
    const adjust = {
      op_id: OP_ID,
      site_id: SITE_ID,
      movement_type: 'adjust',
      quantity: -2.5,
      reason: ' Stock count ',
    };
    expect(createStockMovementSchema.parse(adjust)).toEqual({ ...adjust, reason: 'Stock count' });
    for (const quantity of [0, 1.0001, QUANTITY_MAX + 1, -QUANTITY_MAX - 1]) {
      expect(
        createStockMovementSchema.safeParse({ ...adjust, quantity }).success,
        String(quantity),
      ).toBe(false);
    }
    expect(createStockMovementSchema.safeParse({ ...adjust, reason: ' ' }).success).toBe(false);
    expect(
      createStockMovementSchema.safeParse({ ...adjust, movement_type: 'consume' }).success,
    ).toBe(false);
  });

  test('work-order movements: consume or return a positive quantity', () => {
    const body = { op_id: OP_ID, part_id: UNIT_ID, movement_type: 'return', quantity: 1 };
    expect(woPartMovementSchema.parse(body)).toEqual(body);
    expect(woPartMovementSchema.safeParse({ ...body, movement_type: 'receive' }).success).toBe(
      false,
    );
    expect(woPartMovementSchema.safeParse({ ...body, quantity: 0 }).success).toBe(false);
    expect(woPartMovementSchema.safeParse({ ...body, wo_id: OP_ID }).success).toBe(false);
  });

  test('ledger paging defaults to 50', () => {
    expect(movementListQuerySchema.parse({})).toEqual({ limit: 50, offset: 0 });
    expect(movementListQuerySchema.safeParse({ limit: '501' }).success).toBe(false);
  });
});
