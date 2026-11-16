// Parts and inventory (ARCHITECTURE §7, PRD INV-01–04, DECISIONS B-15, B-61, B-62, B-63):
// enumerations, API types and request schemas.

import { z } from 'zod';
import { hasQuantityPrecision, QUANTITY_MAX } from '../domain/inventory.ts';
import {
  codeSchema,
  exportFormatSchema,
  listQuerySchema,
  textSchema,
  versionSchema,
} from './common.ts';

/** Ledger movements: `quantity` is the signed change of `on_hand` (B-15). */
export const STOCK_MOVEMENT_TYPES = ['receive', 'adjust', 'consume', 'return'] as const;
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

export { QUANTITY_MAX };

/** A quantity of 0 or more with at most 3 decimals (B-15). */
export const quantitySchema = z
  .number()
  .min(0)
  .max(QUANTITY_MAX)
  .refine(hasQuantityPrecision, 'must have at most 3 decimals');

/** A quantity greater than 0 with at most 3 decimals: what is received, used or returned. */
export const positiveQuantitySchema = quantitySchema.refine((v) => v > 0, 'must be greater than 0');

// /api/v1/parts: the global catalog with the stock of the user's sites (B-61, B-62).

/** Stock of a part in one site. `is_low`: at or below the reorder point (INV-02). */
export type PartStock = {
  id: string;
  site_id: string;
  site_code: string;
  on_hand: number;
  reorder_point: number | null;
  is_low: boolean;
  low_since: string | null;
  version: number;
  updated_at: string;
};

export type Part = {
  id: string;
  code: string;
  name: string;
  unit_id: string;
  unit_code: string;
  unit_label: string;
  version: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  /** Stock rows of the sites the user may see, by site code. */
  stock: PartStock[];
};

/** An asset the part is linked to (INV-01). */
export type LinkedAsset = {
  id: string;
  site_id: string;
  code: string;
  name: string;
  archived_at: string | null;
};

/** A part with the assets it fits, in the sites the user may see. */
export type PartDetail = Part & { assets: LinkedAsset[] };

/** `site_id`: only parts stocked in that site, with that site's stock. */
export const partListQuerySchema = listQuerySchema(100, 500).extend({
  q: z.string().trim().max(100).optional(),
  site_id: z.uuid().optional(),
  format: exportFormatSchema,
});
export type PartListQuery = z.infer<typeof partListQuerySchema>;

export const createPartSchema = z.object({
  op_id: z.uuid(),
  code: codeSchema,
  name: textSchema(),
  unit_id: z.uuid(),
});
export type CreatePart = z.infer<typeof createPartSchema>;

/** The code cannot change: imports and links match parts by code (B-62). */
export const updatePartSchema = z
  .object({
    version: versionSchema,
    name: textSchema().optional(),
    unit_id: z.uuid().optional(),
  })
  .strict()
  .refine((v) => v.name !== undefined || v.unit_id !== undefined, 'change at least one field');
export type UpdatePart = z.infer<typeof updatePartSchema>;

/**
 * `PUT /parts/:id/stock/:site_id`: stocks the part in the site (first call, without `version`)
 * or changes its reorder point (with the `version` last seen). Null: no threshold.
 */
export const setPartStockSchema = z
  .object({
    version: versionSchema.optional(),
    reorder_point: quantitySchema.nullable(),
  })
  .strict();
export type SetPartStock = z.infer<typeof setPartStockSchema>;

export const partStockParamsSchema = z.object({ id: z.uuid(), site_id: z.uuid() });

// /api/v1/assets/:id/parts: the parts that fit an asset (INV-01, B-03 required parts).

/** A part linked to an asset, with its stock in the asset's site (null: not stocked there). */
export type AssetPart = {
  part_id: string;
  code: string;
  name: string;
  unit_code: string;
  unit_label: string;
  archived_at: string | null;
  stock: PartStock | null;
};

export const assetPartParamsSchema = z.object({ id: z.uuid(), part_id: z.uuid() });

/** Links (`true`) or unlinks the part; repeating it changes nothing. */
export const setAssetPartSchema = z.object({ linked: z.boolean() }).strict();
export type SetAssetPart = z.infer<typeof setAssetPartSchema>;

// Stock movements (INV-02, INV-03, B-15, B-61, B-63): the append-only ledger.

/** A ledger row with the names the screens show. `quantity` is the signed change. */
export type StockMovement = {
  id: string;
  part_id: string;
  part_code: string;
  part_name: string;
  unit_code: string;
  site_id: string;
  site_code: string;
  movement_type: StockMovementType;
  quantity: number;
  reason: string | null;
  wo_id: string | null;
  wo_number: number | null;
  user_id: string;
  user_name: string;
  occurred_at: string;
  created_at: string;
};

/** What a movement command answers: the ledger row and the stock row it changed. */
export type StockMovementResult = { movement: StockMovement; stock: PartStock };

/**
 * `POST /parts/:id/movements` (Admins and Managers of the site): `receive` adds a positive
 * quantity; `adjust` applies a signed, non-zero correction with a reason (B-15).
 */
export const createStockMovementSchema = z.discriminatedUnion('movement_type', [
  z
    .object({
      op_id: z.uuid(),
      site_id: z.uuid(),
      movement_type: z.literal('receive'),
      quantity: positiveQuantitySchema,
    })
    .strict(),
  z
    .object({
      op_id: z.uuid(),
      site_id: z.uuid(),
      movement_type: z.literal('adjust'),
      quantity: z
        .number()
        .min(-QUANTITY_MAX)
        .max(QUANTITY_MAX)
        .refine((v) => v !== 0, 'must not be 0')
        .refine(hasQuantityPrecision, 'must have at most 3 decimals'),
      reason: textSchema(500),
    })
    .strict(),
]);
export type CreateStockMovement = z.infer<typeof createStockMovementSchema>;

/** `GET /parts/:id/movements`: newest first; `site_id` narrows to one site. */
export const movementListQuerySchema = z.object({
  site_id: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type MovementListQuery = z.infer<typeof movementListQuerySchema>;

/**
 * `POST /work-orders/:id/parts` (those who execute the WO): parts used on the WO (`consume`)
 * or brought back to stock (`return`), in the WO's site. `quantity` is positive; the ledger
 * stores consumption as negative.
 */
export const woPartMovementSchema = z
  .object({
    op_id: z.uuid(),
    part_id: z.uuid(),
    movement_type: z.enum(['consume', 'return']),
    quantity: positiveQuantitySchema,
  })
  .strict();
export type WoPartMovement = z.infer<typeof woPartMovementSchema>;

// /api/v1/parts/stock (B-65) and /api/v1/parts/low-stock (INV-02, INV-04, B-64): stock rows
// of the user's sites; the low-stock list has only those at or below their reorder point.

/** A part's stock in one site. */
export type StockItem = {
  part_id: string;
  code: string;
  name: string;
  unit_code: string;
  stock: PartStock;
};

/**
 * `site_id` narrows to one site; ordered by site code, then part code. Rows of archived parts
 * and sites only with `include_archived` (never in the low-stock list).
 */
export const stockListQuerySchema = listQuerySchema(100, 500).extend({
  site_id: z.uuid().optional(),
  format: exportFormatSchema,
});
export type StockListQuery = z.infer<typeof stockListQuerySchema>;
