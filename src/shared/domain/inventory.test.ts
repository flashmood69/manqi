import { describe, expect, test } from 'vitest';
import { hasQuantityPrecision, isLowStock } from './inventory.ts';

describe('isLowStock', () => {
  test('low at or below the reorder point', () => {
    expect(isLowStock(4, 5)).toBe(true);
    expect(isLowStock(5, 5)).toBe(true);
    expect(isLowStock(5.001, 5)).toBe(false);
    expect(isLowStock(-1, 0)).toBe(true);
    expect(isLowStock(0, 0)).toBe(true);
  });

  test('never low without a reorder point', () => {
    expect(isLowStock(0, null)).toBe(false);
    expect(isLowStock(-3, null)).toBe(false);
  });
});

describe('hasQuantityPrecision', () => {
  test('accepts up to 3 decimals, including values that are inexact in binary', () => {
    for (const value of [0, 1, -2, 0.1, 1.005, 12.345, 99_999_999_999.999, -0.001]) {
      expect(hasQuantityPrecision(value), String(value)).toBe(true);
    }
  });

  test('refuses more than 3 decimals', () => {
    for (const value of [0.0001, 1.2345, -0.0005]) {
      expect(hasQuantityPrecision(value), String(value)).toBe(false);
    }
  });
});
