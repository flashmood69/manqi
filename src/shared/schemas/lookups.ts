// /api/v1/lookups: global configurable codes (ARCHITECTURE §7, DECISIONS A-24, B-23).

import { z } from 'zod';
import {
  codeSchema,
  exportFormatSchema,
  listQuerySchema,
  textSchema,
  versionSchema,
} from './common.ts';

export const LOOKUP_CATEGORIES = [
  'criticality',
  'failure_problem',
  'failure_cause',
  'failure_remedy',
  'labor_category',
  'unit',
  'work_category',
] as const;
export type LookupCategory = (typeof LOOKUP_CATEGORIES)[number];

export type Lookup = {
  id: string;
  category: LookupCategory;
  code: string;
  label: string;
  sort_order: number;
  version: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
};

export const lookupListQuerySchema = listQuerySchema(500, 1000).extend({
  category: z.enum(LOOKUP_CATEGORIES).optional(),
  format: exportFormatSchema,
});

const sortOrderSchema = z.number().int().min(0).max(1_000_000);

export const createLookupSchema = z.object({
  op_id: z.uuid(),
  category: z.enum(LOOKUP_CATEGORIES),
  code: codeSchema,
  label: textSchema(),
  sort_order: sortOrderSchema.default(0),
});
export type CreateLookup = z.infer<typeof createLookupSchema>;

/** The code cannot change (DECISIONS B-23): archive and create a new entry instead. */
export const updateLookupSchema = z
  .object({
    version: versionSchema,
    label: textSchema().optional(),
    sort_order: sortOrderSchema.optional(),
  })
  .strict()
  .refine((v) => v.label !== undefined || v.sort_order !== undefined, 'change at least one field');
export type UpdateLookup = z.infer<typeof updateLookupSchema>;
