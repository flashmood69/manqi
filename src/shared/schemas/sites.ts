// /api/v1/sites (ARCHITECTURE §7: code, name, IANA time zone).

import { z } from 'zod';
import {
  codeSchema,
  exportFormatSchema,
  listQuerySchema,
  textSchema,
  timeZoneSchema,
  versionSchema,
} from './common.ts';

/** A site as the API returns it; instants are ISO strings. */
export type Site = {
  id: string;
  code: string;
  name: string;
  time_zone: string;
  version: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
};

export const siteListQuerySchema = listQuerySchema(100, 500).extend({ format: exportFormatSchema });

export const createSiteSchema = z.object({
  op_id: z.uuid(),
  code: codeSchema,
  name: textSchema(),
  time_zone: timeZoneSchema,
});
export type CreateSite = z.infer<typeof createSiteSchema>;

export const updateSiteSchema = z
  .object({
    version: versionSchema,
    code: codeSchema.optional(),
    name: textSchema().optional(),
    time_zone: timeZoneSchema.optional(),
  })
  .refine((v) => v.code ?? v.name ?? v.time_zone, 'change at least one field');
export type UpdateSite = z.infer<typeof updateSiteSchema>;
