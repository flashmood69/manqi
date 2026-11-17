// Work requests (ARCHITECTURE §7, PRD WO-06, WO-11, DECISIONS B-02, B-05, B-30, B-38, B-43):
// enumerations, API types and request schemas.

import { z } from 'zod';
import type { UserRole } from '../domain/permissions.ts';
import { exportFormatSchema, listQuerySchema, textSchema, versionSchema } from './common.ts';
import { WO_PRIORITIES } from './work-orders.ts';

/** B-02: `new → converted` (creates a WO) or `new → rejected` (reason required). */
export const REQUEST_STATUSES = ['new', 'converted', 'rejected'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

/** `portal`: public form without an account (B-05); `app`: a signed-in user. */
export const REQUEST_SOURCES = ['portal', 'app'] as const;
export type RequestSource = (typeof REQUEST_SOURCES)[number];

/** Longest request description (B-05). */
export const REQUEST_DESCRIPTION_MAX = 2000;

/** A work request as the API returns it; names are joined for lists. */
export type WorkRequest = {
  id: string;
  number: number;
  site_id: string;
  asset_id: string | null;
  asset_code: string | null;
  asset_name: string | null;
  category_id: string | null;
  description: string;
  source: RequestSource;
  requested_by: string | null;
  /** The signed-in submitter's name, or the name a portal reporter typed. */
  requester_name: string;
  reporter_contact: string | null;
  status: RequestStatus;
  decided_by: string | null;
  decided_at: string | null;
  reject_reason: string | null;
  /** The WO it was converted into. */
  work_order_id: string | null;
  work_order_number: number | null;
  version: number;
  created_at: string;
  updated_at: string;
};

/** `POST /work-requests`: in-app submission by any signed-in user of the site (B-43). */
export const createRequestSchema = z
  .object({
    op_id: z.uuid(),
    site_id: z.uuid(),
    asset_id: z.uuid().nullable().default(null),
    /** Required whenever an active work category exists (B-30). */
    category_id: z.uuid().nullable().default(null),
    description: textSchema(REQUEST_DESCRIPTION_MAX),
  })
  .strict();
export type CreateRequest = z.infer<typeof createRequestSchema>;

/** `GET /work-requests`: requesters see their own, staff the requests of their sites. */
export const requestListQuerySchema = listQuerySchema(50, 500)
  .omit({ include_archived: true })
  .extend({
    status: z.enum(REQUEST_STATUSES).optional(),
    site_id: z.uuid().optional(),
    category_id: z.uuid().optional(),
    /** `me`: only requests routed to the signed-in user (B-30 review queue). */
    routed: z.literal('me').optional(),
    format: exportFormatSchema,
  });
export type RequestListQuery = z.infer<typeof requestListQuerySchema>;

/** `GET /work-requests/defaults?asset_id=`: what the form preselects for an asset. */
export const requestDefaultsQuerySchema = z.object({ asset_id: z.uuid() });
export type RequestDefaults = { category_id: string | null };

/** `PATCH /work-requests/:id`: recategorize a new request (B-30). */
export const recategorizeRequestSchema = z
  .object({ version: versionSchema, category_id: z.uuid().nullable() })
  .strict();
export type RecategorizeRequest = z.infer<typeof recategorizeRequestSchema>;

/**
 * `POST /work-requests/:id/convert`: creates the WO (category, site, asset and description
 * inherited). The title defaults to the start of the description (B-38).
 */
export const convertRequestSchema = z
  .object({
    op_id: z.uuid(),
    title: textSchema().optional(),
    priority: z.enum(WO_PRIORITIES).default('medium'),
  })
  .strict();
export type ConvertRequest = z.infer<typeof convertRequestSchema>;

/** `POST /work-requests/:id/reject` (B-02: reason required). */
export const rejectRequestSchema = z
  .object({ reason: textSchema(REQUEST_DESCRIPTION_MAX) })
  .strict();
export type RejectRequest = z.infer<typeof rejectRequestSchema>;

/** `RQ-000123`: how a request reference number is shown (B-38). */
export function requestNumber(n: number): string {
  return `RQ-${String(n).padStart(6, '0')}`;
}

/** Longest WO title made from a request description. */
const TITLE_FROM_DESCRIPTION_MAX = 80;

/**
 * The WO title a converted request starts with (B-38): the first non-blank line of the
 * description, shortened to 80 characters with an ellipsis.
 */
export function titleFromDescription(description: string): string {
  const line =
    description
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l !== '') ?? '';
  if (line.length <= TITLE_FROM_DESCRIPTION_MAX) return line;
  return `${line.slice(0, TITLE_FROM_DESCRIPTION_MAX - 1).trimEnd()}…`;
}

/** A user who can be, or is, routed requests of a site (B-30, B-44). */
export type RoutingCandidate = {
  id: string;
  name: string;
  role: UserRole;
  /** False for a routed user who is disabled, lost the site or the Manager role. */
  routable: boolean;
};

/** `GET /sites/:id/request-routes`: the routed users per category and who may be chosen. */
export type SiteRouting = {
  routes: { category_id: string; user_ids: string[] }[];
  candidates: RoutingCandidate[];
};

/** `PUT /sites/:id/request-routes/:category_id`: the routed users of one category. */
export const setRouteSchema = z
  .object({
    user_ids: z
      .array(z.uuid())
      .max(100)
      .refine((ids) => new Set(ids).size === ids.length, 'must not repeat a user'),
  })
  .strict();
export type SetRoute = z.infer<typeof setRouteSchema>;

/** `:id/request-routes/:category_id` route parameters. */
export const routeParamsSchema = z.object({ id: z.uuid(), category_id: z.uuid() });
