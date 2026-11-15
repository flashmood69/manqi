// Work orders (ARCHITECTURE §7, PRD WO-01–04, DECISIONS B-02, B-03, B-38): enumerations.
// API types and request schemas.

import { z } from 'zod';
import { WO_TRANSITION_NAMES } from '../domain/workorder.ts';
import { textSchema, versionSchema } from './common.ts';

/** B-02. `on_hold` is labelled "Pending parts" when the hold reason is `parts` (WO-03). */
export const WO_STATUSES = [
  'open',
  'in_progress',
  'on_hold',
  'completed',
  'verified',
  'cancelled',
] as const;
export type WoStatus = (typeof WO_STATUSES)[number];

/** B-02: a hold always has one of these reasons. */
export const WO_HOLD_REASONS = ['parts', 'access', 'other'] as const;
export type WoHoldReason = (typeof WO_HOLD_REASONS)[number];

/** WO-02, highest first. New work orders default to `medium` (B-38). */
export const WO_PRIORITIES = ['critical', 'high', 'medium', 'low'] as const;
export type WoPriority = (typeof WO_PRIORITIES)[number];

/** B-04 distinguishes corrective from PM work (B-38). */
export const WO_KINDS = ['corrective', 'preventive'] as const;
export type WoKind = (typeof WO_KINDS)[number];

/** Entries of the append-only WO timeline; later milestones add labor, photo and part events. */
export const WO_EVENT_TYPES = ['status_change', 'note'] as const;
export type WoEventType = (typeof WO_EVENT_TYPES)[number];

/** `WO-000123`: how a work order number is shown (ARCHITECTURE §6.2, B-38). */
export function woNumber(n: number): string {
  return `WO-${String(n).padStart(6, '0')}`;
}

/** A work order as staff of its site see it. Dates are `YYYY-MM-DD`, instants ISO strings. */
export type WorkOrder = {
  id: string;
  number: number;
  site_id: string;
  asset_id: string | null;
  category_id: string | null;
  request_id: string | null;
  kind: WoKind;
  title: string;
  description: string;
  priority: WoPriority;
  status: WoStatus;
  hold_reason: WoHoldReason | null;
  assignee_id: string | null;
  planned_start_on: string | null;
  due_on: string | null;
  estimated_minutes: number | null;
  created_by: string | null;
  version: number;
  created_at: string;
  updated_at: string;
};

const descriptionSchema = z.string().trim().max(4000);
const dateSchema = z.iso.date('must be a date YYYY-MM-DD');
/** Up to 1,000 hours. */
const minutesSchema = z.number().int().min(0).max(60_000);

/**
 * `POST /work-orders` (WO-01). The planning fields (priority, assignee and B-03 dates and
 * estimate) need `work_orders.plan`: a technician creating a corrective WO leaves them out.
 */
export const createWorkOrderSchema = z
  .object({
    op_id: z.uuid(),
    site_id: z.uuid(),
    asset_id: z.uuid().nullable().default(null),
    /** A `work_category` lookup (B-30). */
    category_id: z.uuid().nullable().default(null),
    kind: z.enum(WO_KINDS).default('corrective'),
    title: textSchema(),
    description: descriptionSchema.default(''),
    priority: z.enum(WO_PRIORITIES).optional(),
    /** An active technician of the site (B-03). */
    assignee_id: z.uuid().nullable().optional(),
    planned_start_on: dateSchema.nullable().optional(),
    due_on: dateSchema.nullable().optional(),
    estimated_minutes: minutesSchema.nullable().optional(),
  })
  .strict();
export type CreateWorkOrder = z.infer<typeof createWorkOrderSchema>;

/** The fields a technician may not set when creating a work order. */
export const WO_PLANNING_FIELDS = [
  'priority',
  'assignee_id',
  'planned_start_on',
  'due_on',
  'estimated_minutes',
] as const;

/**
 * `PATCH /work-orders/:id`: edit, assign, prioritize and plan (Managers and Admins of the site).
 * Site and kind are fixed; status changes are transitions.
 */
export const updateWorkOrderSchema = z
  .object({
    version: versionSchema,
    title: textSchema().optional(),
    description: descriptionSchema.optional(),
    asset_id: z.uuid().nullable().optional(),
    category_id: z.uuid().nullable().optional(),
    priority: z.enum(WO_PRIORITIES).optional(),
    assignee_id: z.uuid().nullable().optional(),
    planned_start_on: dateSchema.nullable().optional(),
    due_on: dateSchema.nullable().optional(),
    estimated_minutes: minutesSchema.nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).some((key) => key !== 'version'), 'change at least one field');
export type UpdateWorkOrder = z.infer<typeof updateWorkOrderSchema>;

/**
 * `POST /work-orders/:id/transition` (B-02, B-39). A command, not an edit: it is checked
 * against the WO's current state (no `version`), so offline pushes work too. A retry with the
 * same `op_id` changes nothing.
 */
export const transitionWorkOrderSchema = z
  .object({
    op_id: z.uuid(),
    transition: z.enum(WO_TRANSITION_NAMES),
    /** Required for `hold`; ignored otherwise. */
    hold_reason: z.enum(WO_HOLD_REASONS).optional(),
    /** Required for `reopen` and `cancel`; recorded on the event for any transition. */
    reason: z.string().trim().max(2000).optional(),
  })
  .strict();
export type TransitionWorkOrder = z.infer<typeof transitionWorkOrderSchema>;
