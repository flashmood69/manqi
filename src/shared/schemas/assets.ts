// Assets (ARCHITECTURE §7, PRD AST-01–06, DECISIONS B-31, B-33): enumerations, API types and
// request schemas.

import { z } from 'zod';
import {
  codeSchema,
  exportFormatSchema,
  listQuerySchema,
  textSchema,
  versionSchema,
} from './common.ts';
import type { WoKind, WoStatus } from './work-orders.ts';

/** Locations (building, floor, area) hold equipment; equipment holds components. */
export const ASSET_KINDS = ['location', 'equipment', 'component'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

/** PRD AST-03. */
export const ASSET_STATUSES = ['operational', 'degraded', 'down', 'decommissioned'] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

/** An asset as Admins, Managers and Technicians of its site see it. */
export type Asset = {
  id: string;
  site_id: string;
  parent_id: string | null;
  kind: AssetKind;
  type_id: string | null;
  code: string;
  name: string;
  status: AssetStatus;
  criticality_id: string | null;
  custom_fields: Record<string, unknown>;
  version: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
};

/** An asset named by code and name, e.g. in a breadcrumb. */
export type AssetRef = Pick<Asset, 'id' | 'code' | 'name'>;

/** A staff list row: `has_children` says whether the asset has active children (tree view). */
export type AssetListItem = Asset & { has_children: boolean };

/** `GET /assets/:id` for staff: `ancestors` from the top of the site down to the parent. */
export type AssetDetail = AssetListItem & { ancestors: AssetRef[] };

/** What a Requester sees: enough to name the asset on a request (PRD §13, B-33). */
export type AssetBasic = Pick<Asset, 'id' | 'site_id' | 'code' | 'name' | 'kind'>;

export const ASSET_SORTS = [
  'code',
  '-code',
  'name',
  '-name',
  'criticality',
  '-criticality',
] as const;
export type AssetSort = (typeof ASSET_SORTS)[number];

export const assetListQuerySchema = listQuerySchema(50, 500).extend({
  site_id: z.uuid().optional(),
  /** A parent's id, or `none` for the top level of the site. */
  parent_id: z.union([z.uuid(), z.literal('none')]).optional(),
  kind: z.enum(ASSET_KINDS).optional(),
  type_id: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
  status: z.enum(ASSET_STATUSES).optional(),
  criticality_id: z.uuid().optional(),
  /** Criticality sorts by the lookup's sort order, assets without one last (AST-06). */
  sort: z.enum(ASSET_SORTS).default('code'),
  /** `csv` or `json`: the whole filtered list as a file (B-10, B-37). */
  format: exportFormatSchema,
});
export type AssetListQuery = z.infer<typeof assetListQuerySchema>;

/** Validated against the asset type's field definitions by the server (B-32). */
const customFieldsInput = z.record(z.string(), z.unknown());

export const createAssetSchema = z.object({
  op_id: z.uuid(),
  site_id: z.uuid(),
  parent_id: z.uuid().nullable().default(null),
  kind: z.enum(ASSET_KINDS),
  code: codeSchema,
  name: textSchema(),
  type_id: z.uuid().nullable().default(null),
  /** A `criticality` lookup (AST-06, B-34). */
  criticality_id: z.uuid().nullable().default(null),
  custom_fields: customFieldsInput.default({}),
});
export type CreateAsset = z.infer<typeof createAssetSchema>;

/** The site cannot change (B-33). Status has its own command (B-34). */
export const updateAssetSchema = z
  .object({
    version: versionSchema,
    code: codeSchema.optional(),
    name: textSchema().optional(),
    kind: z.enum(ASSET_KINDS).optional(),
    parent_id: z.uuid().nullable().optional(),
    type_id: z.uuid().nullable().optional(),
    criticality_id: z.uuid().nullable().optional(),
    custom_fields: customFieldsInput.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).some((key) => key !== 'version'), 'change at least one field');
export type UpdateAsset = z.infer<typeof updateAssetSchema>;

/**
 * `POST /assets/:id/status` (AST-03, B-34). Setting the status the asset already has changes
 * nothing, so a retry is harmless without an op_id.
 */
export const assetStatusSchema = z
  .object({
    version: versionSchema,
    status: z.enum(ASSET_STATUSES),
    note: z
      .string()
      .trim()
      .max(500)
      .nullish()
      .transform((v) => (v ? v : null)),
  })
  .strict();
export type AssetStatusChange = z.infer<typeof assetStatusSchema>;

/** `GET /assets/resolve?code=`: what a scanned label `/a/<CODE>` opens (B-29). */
export const assetResolveQuerySchema = z.object({
  code: z.string().trim().toUpperCase().min(1, 'is required').max(64),
});

/**
 * - `asset`: the user may view the asset → its page;
 * - `request`: a Requester of its site → the request form with this asset (M4);
 * - `no_access`: unknown code, another site, or an archived asset for a Requester.
 */
export type AssetResolution =
  | { result: 'asset'; asset_id: string }
  | { result: 'request'; asset: AssetBasic }
  | { result: 'no_access' };

/** Labels per A4 sheet: 3 columns × 8 rows of 70 × 37 mm (B-36). */
export const LABELS_PER_SHEET = 24;
/** Most labels in one PDF (25 sheets). */
export const MAX_LABELS = 600;

/**
 * `GET /assets/labels.pdf`: the list filters (archived assets are never printed), or one `id`;
 * `start` is the first free position (1–24) on the first sheet.
 */
export const assetLabelQuerySchema = assetListQuerySchema
  .omit({ include_archived: true, limit: true, offset: true, format: true })
  .extend({
    id: z.uuid().optional(),
    start: z.coerce.number().int().min(1).max(LABELS_PER_SHEET).default(1),
  });
export type AssetLabelQuery = z.infer<typeof assetLabelQuerySchema>;

/**
 * An entry of an asset's maintenance history (PRD AST-05, DECISIONS B-54), newest first:
 * - `work_order_created`: a work order of the asset (corrective or preventive);
 * - `work_order_status`: a milestone of one — completed, verified, cancelled or reopened;
 * - `asset_status`: the asset's status changed (B-34);
 * - `asset_lifecycle`: the asset was created, archived or restored.
 */
export const ASSET_HISTORY_TYPES = [
  'work_order_created',
  'work_order_status',
  'asset_status',
  'asset_lifecycle',
] as const;
export type AssetHistoryType = (typeof ASSET_HISTORY_TYPES)[number];

export type AssetHistoryEntry = {
  id: string;
  type: AssetHistoryType;
  occurred_at: string;
  /** Who did it; null for system actions (imports, the demo seed). */
  actor_name: string | null;
  /** The work order (work-order entries only), with its current status. */
  wo_id: string | null;
  wo_number: number | null;
  wo_title: string | null;
  wo_kind: WoKind | null;
  wo_status: WoStatus | null;
  /** Work-order statuses for `work_order_status`, asset statuses for `asset_status`. */
  from_status: string | null;
  to_status: string | null;
  /** `asset_lifecycle` only. */
  action: 'create' | 'archive' | 'restore' | null;
  /** A reason, completion note or status note. */
  note: string | null;
};

export const assetHistoryQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type AssetHistoryQuery = z.infer<typeof assetHistoryQuerySchema>;
