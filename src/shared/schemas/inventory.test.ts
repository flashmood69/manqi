import { expect, test } from 'vitest';
import { STOCK_MOVEMENT_TYPES } from './inventory.ts';

test('the movement types match the stock_movements_type_check of migration 0014', () => {
  expect(STOCK_MOVEMENT_TYPES).toEqual(['receive', 'adjust', 'consume', 'return']);
});
