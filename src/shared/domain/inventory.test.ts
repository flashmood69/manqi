import { describe, expect, test } from 'vitest';
import {
  addQuantity,
  checkMovement,
  DEFAULT_INVENTORY_SETTINGS,
  hasQuantityPrecision,
  isLowStock,
  nextLowSince,
  QUANTITY_MAX,
} from './inventory.ts';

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

describe('addQuantity', () => {
  test('adds exactly to thousandths', () => {
    expect(addQuantity(0.1, 0.2)).toBe(0.3);
    expect(addQuantity(1.005, -0.005)).toBe(1);
    expect(addQuantity(2, -3.5)).toBe(-1.5);
  });
});

describe('checkMovement', () => {
  test('defaults refuse negative stock', () => {
    expect(DEFAULT_INVENTORY_SETTINGS.allow_negative).toBe(false);
  });

  test('accepts movements that keep stock at or above zero', () => {
    expect(checkMovement(5, -5)).toEqual({ ok: true, on_hand: 0 });
    expect(checkMovement(0.3, -0.1)).toEqual({ ok: true, on_hand: 0.2 });
    expect(checkMovement(0, 2.5)).toEqual({ ok: true, on_hand: 2.5 });
  });

  test('refuses taking stock below zero unless allowed', () => {
    expect(checkMovement(1, -1.001)).toEqual({ ok: false, reason: 'negative_stock' });
    expect(checkMovement(1, -2, { allow_negative: true })).toEqual({ ok: true, on_hand: -1 });
  });

  test('adding stock is accepted even when it stays negative', () => {
    expect(checkMovement(-5, 2)).toEqual({ ok: true, on_hand: -3 });
  });

  test('refuses a result outside numeric(14,3)', () => {
    expect(checkMovement(QUANTITY_MAX, 1)).toEqual({ ok: false, reason: 'out_of_range' });
    expect(checkMovement(-QUANTITY_MAX, -1, { allow_negative: true })).toEqual({
      ok: false,
      reason: 'out_of_range',
    });
    expect(checkMovement(QUANTITY_MAX - 1, 1)).toEqual({ ok: true, on_hand: QUANTITY_MAX });
  });
});

describe('nextLowSince', () => {
  const before = new Date('2026-11-10T08:00:00Z');
  const now = new Date('2026-11-16T08:00:00Z');

  test('starts a crossing when stock becomes low', () => {
    expect(nextLowSince(3, 5, null, now)).toBe(now);
  });

  test('keeps the start while stock stays low', () => {
    expect(nextLowSince(2, 5, before, now)).toBe(before);
  });

  test('clears when stock is not low or there is no reorder point', () => {
    expect(nextLowSince(6, 5, before, now)).toBeNull();
    expect(nextLowSince(0, null, before, now)).toBeNull();
  });
});
