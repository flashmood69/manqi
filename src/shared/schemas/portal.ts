// The public request portal (PRD WO-06, WO-12, DECISIONS B-05, B-27, B-28, B-45): what an
// unauthenticated reporter sends and sees. Every endpoint is under /api/v1/public/.

import { z } from 'zod';
import type { PublicRequestStatus } from '../domain/requests.ts';
import { textSchema } from './common.ts';
import { REQUEST_DESCRIPTION_MAX } from './requests.ts';

/** A site that takes portal reports without a scanned label. */
export type PublicSite = { id: string; name: string; needs_pin: boolean };

/** A work category as reporters see it (plain words, B-30). */
export type PublicCategory = { id: string; label: string };

/** `GET /public/form`: what the form without a label offers. */
export type PortalForm = { sites: PublicSite[]; categories: PublicCategory[] };

/**
 * `GET /public/labels/:code?k=`: what a scanned label opens for someone without a session.
 * - `form`: a valid label of an active asset whose site takes portal reports;
 * - `unsigned`: no, wrong or unknown label (also an unknown code, so codes cannot be probed):
 *   the form without a label, if a site offers it (B-28);
 * - `closed`: a valid label, but its site does not take portal reports.
 * `staff_url` opens the asset in ManQI for staff, through sign-in (B-27 "Staff: open in ManQI").
 */
export type LabelResolution =
  | {
      result: 'form';
      site: { id: string; name: string };
      asset: { id: string; code: string; name: string };
      categories: PublicCategory[];
      staff_url: string;
    }
  | { result: 'unsigned'; staff_url: string }
  | { result: 'closed'; staff_url: string };

export const labelQuerySchema = z.object({ k: z.string().max(64).optional() });
export const labelParamsSchema = z.object({
  code: z.string().trim().toUpperCase().min(1).max(64),
});

/** A site PIN as typed by a reporter. */
const pinSchema = z.string().trim().max(16);

/** `POST /public/assets/search`: assets of a site that takes reports without a label. */
export const portalAssetSearchSchema = z
  .object({
    site_id: z.uuid(),
    pin: pinSchema.optional(),
    q: z.string().trim().min(2).max(100),
  })
  .strict();
export type PortalAssetSearch = z.infer<typeof portalAssetSearchSchema>;

export type PortalAsset = { id: string; code: string; name: string };

/**
 * `POST /public/requests`: a report without an account. Either a scanned `label` (asset id and
 * its `k` token: site and asset follow, no PIN), or a `site_id` that takes reports without a
 * label, with its PIN when one is set and an optional asset from the search. `website` is the
 * honeypot: people never see it, so a value means a bot (B-05).
 */
export const portalRequestSchema = z
  .object({
    op_id: z.uuid(),
    label: z.object({ asset_id: z.uuid(), k: z.string().max(64) }).optional(),
    site_id: z.uuid().optional(),
    pin: pinSchema.optional(),
    asset_id: z.uuid().nullable().default(null),
    category_id: z.uuid().nullable().default(null),
    reporter_name: textSchema(100),
    reporter_contact: z
      .string()
      .trim()
      .max(200)
      .nullish()
      .transform((v) => (v ? v : null)),
    description: textSchema(REQUEST_DESCRIPTION_MAX),
    website: z.string().max(200).default(''),
  })
  .strict()
  .refine((v) => (v.label === undefined) !== (v.site_id === undefined), {
    message: 'give either a scanned label or a site',
    path: ['site_id'],
  });
export type PortalRequest = z.infer<typeof portalRequestSchema>;

/** The answer to a report: its reference number and the status link (shown once). */
export type PortalRequestCreated = { number: number; status_url: string };

/** Status tokens: 22 characters of base64url (132 bits). */
export const statusTokenParamsSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
});

/** `GET /public/requests/:token`: the status page; never internal notes (B-05). */
export type PortalRequestStatus = {
  number: number;
  status: PublicRequestStatus;
  site_name: string;
  time_zone: string;
  created_at: string;
};
