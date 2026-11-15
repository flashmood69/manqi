// /api/v1/asset-types: global asset classifications with custom field definitions
// (PRD AST-02, DECISIONS A-24, B-30, B-31, B-32).

import { z } from 'zod';
import { type FieldDef, fieldDefsSchema } from '../domain/custom-fields.ts';
import {
  codeSchema,
  exportFormatSchema,
  listQuerySchema,
  textSchema,
  versionSchema,
} from './common.ts';

export type AssetType = {
  id: string;
  code: string;
  name: string;
  field_defs: FieldDef[];
  /** A `work_category` lookup preselected on requests for assets of this type (B-30). */
  default_work_category_id: string | null;
  version: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
};

export const assetTypeListQuerySchema = listQuerySchema(500, 1000).extend({
  q: z.string().trim().max(100).optional(),
  format: exportFormatSchema,
});

export const createAssetTypeSchema = z.object({
  op_id: z.uuid(),
  code: codeSchema,
  name: textSchema(),
  field_defs: fieldDefsSchema.default([]),
  default_work_category_id: z.uuid().nullable().default(null),
});
export type CreateAssetType = z.infer<typeof createAssetTypeSchema>;

/**
 * The code cannot change (B-31). A field's key and type cannot change once saved, and a field
 * or select option still used by an asset cannot be removed (B-32); the server checks both.
 */
export const updateAssetTypeSchema = z
  .object({
    version: versionSchema,
    name: textSchema().optional(),
    field_defs: fieldDefsSchema.optional(),
    default_work_category_id: z.uuid().nullable().optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.name !== undefined ||
      v.field_defs !== undefined ||
      v.default_work_category_id !== undefined,
    'change at least one field',
  );
export type UpdateAssetType = z.infer<typeof updateAssetTypeSchema>;
