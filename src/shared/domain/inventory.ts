// Inventory rules (PRD INV-02, INV-03, DECISIONS B-15, B-61, B-63). Pure: shared by the
// server, the low-stock job and the browser.

/** The largest value of `numeric(14,3)`. */
export const QUANTITY_MAX = 99_999_999_999.999;

/** Admin settings of B-15; the defaults apply until an admin screen stores them. */
export type InventorySettings = {
  /** `inventory.allow_negative`: a movement may take `on_hand` below zero. */
  allow_negative: boolean;
};

export const DEFAULT_INVENTORY_SETTINGS: InventorySettings = {
  allow_negative: false,
};

/**
 * Whether stock is low (INV-02): at or below a configured reorder point. Without a reorder
 * point a part is never low.
 */
export function isLowStock(onHand: number, reorderPoint: number | null): boolean {
  return reorderPoint !== null && onHand <= reorderPoint;
}

/** Whether `value` has at most 3 decimals, the precision of `numeric(14,3)` (B-15). */
export function hasQuantityPrecision(value: number): boolean {
  const thousandths = value * 1000;
  return Math.abs(thousandths - Math.round(thousandths)) < 1e-6;
}

/** `a + b` rounded to thousandths, as `numeric(14,3)` adds them (no binary drift). */
export function addQuantity(a: number, b: number): number {
  return Math.round((a + b) * 1000) / 1000;
}

/**
 * Checks a movement of `quantity` (the signed change) against the current `on_hand` (B-15,
 * B-63): the result must fit `numeric(14,3)`, and a movement that takes stock away may not
 * leave it below zero unless `inventory.allow_negative` is on. A movement that adds stock is
 * always accepted, even when stock stays negative.
 */
export function checkMovement(
  onHand: number,
  quantity: number,
  settings: InventorySettings = DEFAULT_INVENTORY_SETTINGS,
): { ok: true; on_hand: number } | { ok: false; reason: 'out_of_range' | 'negative_stock' } {
  const after = addQuantity(onHand, quantity);
  if (Math.abs(after) > QUANTITY_MAX) return { ok: false, reason: 'out_of_range' };
  if (quantity < 0 && after < 0 && !settings.allow_negative) {
    return { ok: false, reason: 'negative_stock' };
  }
  return { ok: true, on_hand: after };
}

/**
 * The start of the current low-stock crossing (B-61, B-63): kept while stock stays low, set to
 * `now` when it becomes low, cleared when it is not low.
 */
export function nextLowSince(
  onHand: number,
  reorderPoint: number | null,
  previous: Date | null,
  now: Date,
): Date | null {
  if (!isLowStock(onHand, reorderPoint)) return null;
  return previous ?? now;
}
