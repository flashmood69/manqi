// Parts and inventory (ARCHITECTURE §7, PRD INV-01–04, DECISIONS B-15, B-61): enumerations.

/** Ledger movements: `quantity` is the signed change of `on_hand` (B-15). */
export const STOCK_MOVEMENT_TYPES = ['receive', 'adjust', 'consume', 'return'] as const;
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];
