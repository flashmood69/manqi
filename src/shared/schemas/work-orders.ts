// Work orders (ARCHITECTURE §7, PRD WO-01–04, DECISIONS B-02, B-03, B-38): enumerations.
// API types and request schemas.

import { z } from 'zod';
import { WO_TRANSITION_NAMES } from '../domain/workorder.ts';
import { exportOrPdfFormatSchema, listQuerySchema, textSchema, versionSchema } from './common.ts';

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

/** Entries of the append-only WO timeline; parts events come with inventory (M7). */
export const WO_EVENT_TYPES = [
  'status_change',
  'note',
  'photo',
  'labor',
  'checklist_result',
] as const;
export type WoEventType = (typeof WO_EVENT_TYPES)[number];

/** A checklist step's result (B-04): ok, not ok, not applicable, or a measured value. */
export const CHECKLIST_RESULTS = ['ok', 'not_ok', 'n_a', 'value'] as const;
export type ChecklistResult = (typeof CHECKLIST_RESULTS)[number];

/** The failure-code fields of a work order, with their lookup categories (B-04, B-52). */
export const WO_FAILURE_FIELDS = [
  'failure_problem_id',
  'failure_cause_id',
  'failure_remedy_id',
] as const;
export type WoFailureField = (typeof WO_FAILURE_FIELDS)[number];
export const WO_FAILURE_CATEGORY = {
  failure_problem_id: 'failure_problem',
  failure_cause_id: 'failure_cause',
  failure_remedy_id: 'failure_remedy',
} as const satisfies Record<WoFailureField, string>;

/** Longest labor entry: one day (B-50). */
export const LABOR_MAX_MINUTES = 1440;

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
  /** Failure codes (lookup ids) of corrective work; preventive work shows the fixed code PM. */
  failure_problem_id: string | null;
  failure_cause_id: string | null;
  failure_remedy_id: string | null;
  /** The closed WO this one follows up (B-02, B-53). */
  parent_wo_id: string | null;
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
    /** A follow-up: the closed WO of the same site it continues (B-02, B-53). */
    parent_wo_id: z.uuid().nullable().default(null),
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
    /**
     * `complete` only (B-52): failure codes of corrective work. Given codes are stored; left out,
     * the stored ones are kept.
     */
    failure_problem_id: z.uuid().optional(),
    failure_cause_id: z.uuid().optional(),
    failure_remedy_id: z.uuid().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.transition === 'complete') return;
    for (const field of WO_FAILURE_FIELDS) {
      if (v[field] !== undefined) {
        ctx.addIssue({ code: 'custom', path: [field], message: 'is only allowed when completing' });
      }
    }
  });
export type TransitionWorkOrder = z.infer<typeof transitionWorkOrderSchema>;

/** A step of a work order's checklist (WO-04) with its latest result (B-04, B-50). */
export type ChecklistItem = {
  id: string;
  wo_id: string;
  sort_order: number;
  label: string;
  is_required: boolean;
  created_at: string;
  updated_at: string;
  /** The latest result, or null while none was recorded. */
  result: ChecklistResult | null;
  value: number | null;
  result_by_name: string | null;
  result_at: string | null;
};

const checklistLabelSchema = textSchema(500);

/** `POST /work-orders/:id/checklist`: appends a step; a retry with the same op_id does not. */
export const addChecklistItemSchema = z
  .object({
    op_id: z.uuid(),
    label: checklistLabelSchema,
    is_required: z.boolean().default(false),
  })
  .strict();
export type AddChecklistItem = z.infer<typeof addChecklistItemSchema>;

/** `PATCH /work-orders/:id/checklist/:item_id`: rename a step or mark it required. */
export const updateChecklistItemSchema = z
  .object({
    label: checklistLabelSchema.optional(),
    is_required: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'change at least one field');
export type UpdateChecklistItem = z.infer<typeof updateChecklistItemSchema>;

/** `POST /work-orders/:id/checklist/order`: every item id of the WO, in the new order. */
export const reorderChecklistSchema = z
  .object({ item_ids: z.array(z.uuid()).min(1).max(500) })
  .strict();
export type ReorderChecklist = z.infer<typeof reorderChecklistSchema>;

/** `:id/checklist/:item_id` route parameters. */
export const checklistItemParamsSchema = z.object({ id: z.uuid(), item_id: z.uuid() });

/** `POST /work-orders/:id/notes` (WO-04). Notes are append-only `wo_events`. */
export const addNoteSchema = z
  .object({
    op_id: z.uuid(),
    body: textSchema(4000),
  })
  .strict();
export type AddNote = z.infer<typeof addNoteSchema>;

/**
 * `POST /work-orders/:id/photos` (WO-04, WO-05, B-49): attaches a photo the user uploaded with
 * `PUT /files/:id`. Photos are append-only `wo_events`.
 */
export const attachPhotoSchema = z
  .object({
    op_id: z.uuid(),
    file_id: z.uuid(),
  })
  .strict();
export type AttachPhoto = z.infer<typeof attachPhotoSchema>;

/** `POST /work-orders/:id/labor` (WO-09, B-04, B-50): minutes worked by the signed-in user. */
export const logLaborSchema = z
  .object({
    op_id: z.uuid(),
    minutes: z.number().int().min(1).max(LABOR_MAX_MINUTES),
    labor_category_id: z.uuid().nullable().optional(),
  })
  .strict();
export type LogLabor = z.infer<typeof logLaborSchema>;

/**
 * `POST /work-orders/:id/checklist/:item_id/result` (B-04, B-50): a new result for a step;
 * `value` is required for `value` results and refused for the others.
 */
export const setChecklistResultSchema = z
  .object({
    op_id: z.uuid(),
    result: z.enum(CHECKLIST_RESULTS),
    value: z.number().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.result === 'value' && v.value === undefined) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'is required for a value result' });
    }
    if (v.result !== 'value' && v.value !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['value'],
        message: 'is only allowed for a value result',
      });
    }
  });
export type SetChecklistResult = z.infer<typeof setChecklistResultSchema>;

/** One entry of a work order's timeline (`wo_events`), with the author's name. */
export type WoEvent = {
  id: string;
  wo_id: string;
  user_id: string;
  user_name: string;
  event_type: WoEventType;
  from_status: WoStatus | null;
  to_status: WoStatus | null;
  hold_reason: WoHoldReason | null;
  body: string | null;
  /** The photo of a `photo` event (`GET /files/:id`). */
  file_id: string | null;
  /** Labor events. */
  minutes: number | null;
  labor_category_id: string | null;
  /** Checklist result events. */
  checklist_item_id: string | null;
  result: ChecklistResult | null;
  value: number | null;
  occurred_at: string;
};

/** The backlog statuses (B-18 "Open backlog"): work that is not finished. */
export const WO_OPEN_STATUSES = ['open', 'in_progress', 'on_hold'] as const satisfies WoStatus[];

/** A list row: the work order with the names lists show. */
export type WorkOrderListItem = WorkOrder & {
  asset_code: string | null;
  asset_name: string | null;
  assignee_name: string | null;
  /** Number of the parent WO of a follow-up. */
  parent_number: number | null;
};

export const WO_SORTS = ['priority', 'due_on', 'planned_start_on', 'number', '-number'] as const;
export type WoSort = (typeof WO_SORTS)[number];

/** `status=open,in_progress`: one or more statuses, comma-separated. */
const statusListSchema = z
  .string()
  .transform((v) => v.split(',').map((s) => s.trim()))
  .pipe(z.array(z.enum(WO_STATUSES)).min(1));

/**
 * `GET /work-orders` (B-03 backlog, "my work", week calendar; B-46): filters, sort, paging and
 * CSV/JSON export (B-10). `assignee_id` takes `me` and `none`; `planned_from`/`planned_to`
 * select a calendar range by `planned_start_on`.
 */
export const workOrderListQuerySchema = listQuerySchema(50, 500)
  .omit({ include_archived: true })
  .extend({
    site_id: z.uuid().optional(),
    status: statusListSchema.optional(),
    priority: z.enum(WO_PRIORITIES).optional(),
    kind: z.enum(WO_KINDS).optional(),
    assignee_id: z.union([z.uuid(), z.literal('me'), z.literal('none')]).optional(),
    category_id: z.uuid().optional(),
    asset_id: z.uuid().optional(),
    /** The follow-ups of a WO (B-53). */
    parent_wo_id: z.uuid().optional(),
    planned_from: dateSchema.optional(),
    planned_to: dateSchema.optional(),
    due_before: dateSchema.optional(),
    q: z.string().trim().max(100).optional(),
    sort: z.enum(WO_SORTS).default('priority'),
    format: exportOrPdfFormatSchema,
  });
export type WorkOrderListQuery = z.infer<typeof workOrderListQuerySchema>;

/** `GET /work-orders/assignees?site_id=`: who a WO of the site can be assigned to (B-03). */
export const assigneesQuerySchema = z.object({ site_id: z.uuid() });
export type Assignee = { id: string; name: string };
