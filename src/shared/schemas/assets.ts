// Assets (ARCHITECTURE §7, PRD AST-01–06, DECISIONS B-31, B-33): enumerations, API types and
// request schemas.

import { z } from 'zod';
import { codeSchema, listQuerySchema, textSchema, versionSchema } from './common.ts';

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
