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
  /** Takes reports through the public portal (B-05, B-45). */
  is_portal_enabled: boolean;
  /** Also takes portal reports without a scanned label (B-28). */
  is_portal_without_qr: boolean;
  /** A site PIN is set for portal reports without a label; the PIN itself is never returned. */
  has_portal_pin: boolean;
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

/** A site PIN for portal reports without a label: 4 to 8 digits (B-45). */
export const portalPinSchema = z
  .string()
  .trim()
  .regex(/^\d{4,8}$/, 'must be 4 to 8 digits');

export const updateSiteSchema = z
  .object({
    version: versionSchema,
    code: codeSchema.optional(),
    name: textSchema().optional(),
    time_zone: timeZoneSchema.optional(),
    is_portal_enabled: z.boolean().optional(),
    is_portal_without_qr: z.boolean().optional(),
    /** A new PIN, or null to remove it. */
    portal_pin: portalPinSchema.nullable().optional(),
  })
  .refine((v) => Object.keys(v).some((key) => key !== 'version'), 'change at least one field');
export type UpdateSite = z.infer<typeof updateSiteSchema>;
