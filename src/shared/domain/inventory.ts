// Inventory rules (PRD INV-02, DECISIONS B-15, B-61). Pure: shared by the server, the
// low-stock job and the browser.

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
