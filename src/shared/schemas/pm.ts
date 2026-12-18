// Preventive maintenance (ARCHITECTURE §7, PRD PM-01–03, DECISIONS B-55, B-56): enumerations,
// API types and request schemas.

import { z } from 'zod';
import {
  PM_COMPLIANCE_STATUSES,
  type PmComplianceCounts,
  type PmComplianceStatus,
} from '../domain/kpi.ts';
import { addDays, maxLeadDays } from '../domain/pm.ts';
import {
  exportFormatSchema,
  exportOrPdfFormatSchema,
  listQuerySchema,
  textSchema,
  versionSchema,
} from './common.ts';
import { WO_PRIORITIES, type WoPriority, type WoStatus } from './work-orders.ts';

/** Calendar PM (B-55) and meter PM from a counter sensor (B-99). */
export const PM_TRIGGER_TYPES = ['calendar', 'meter'] as const;
export type PmTriggerType = (typeof PM_TRIGGER_TYPES)[number];

/**
 * `fixed`: anchor (or first due reading) + n × interval; `floating`: counted from the previous
 * completion.
 */
export const PM_RECURRENCES = ['fixed', 'floating'] as const;
export type PmRecurrence = (typeof PM_RECURRENCES)[number];

export const PM_INTERVAL_UNITS = ['days', 'weeks', 'months'] as const;
export type PmIntervalUnit = (typeof PM_INTERVAL_UNITS)[number];

// /api/v1/pm-templates: reusable PM task content (PRD PM-03, DECISIONS B-55, B-56).

export const PM_TEMPLATE_MAX_STEPS = 100;

/** A checklist step of a template, copied into the work orders it generates. */
export type PmTemplateStep = { label: string; is_required: boolean };

export type PmTemplate = {
  id: string;
  name: string;
  description: string;
  checklist: PmTemplateStep[];
  estimated_minutes: number | null;
  version: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
};

const stepSchema = z
  .object({
    label: textSchema(500),
    is_required: z.boolean().default(false),
  })
  .strict();

export const pmChecklistSchema = z
  .array(stepSchema)
  .max(PM_TEMPLATE_MAX_STEPS, `must have at most ${PM_TEMPLATE_MAX_STEPS} steps`);

const descriptionSchema = z.string().trim().max(4000);
/** Up to 1,000 hours, like work orders. */
const estimatedMinutesSchema = z.number().int().min(0).max(60_000).nullable();

export const pmTemplateListQuerySchema = listQuerySchema(500, 1000).extend({
  q: z.string().trim().max(100).optional(),
  format: exportFormatSchema,
});

export const createPmTemplateSchema = z.object({
  op_id: z.uuid(),
  name: textSchema(),
  description: descriptionSchema.default(''),
  checklist: pmChecklistSchema.default([]),
  estimated_minutes: estimatedMinutesSchema.default(null),
});
export type CreatePmTemplate = z.infer<typeof createPmTemplateSchema>;

/** Sending `checklist` replaces every step; work already generated keeps its own copy (B-55). */
export const updatePmTemplateSchema = z
  .object({
    version: versionSchema,
    name: textSchema().optional(),
    description: descriptionSchema.optional(),
    checklist: pmChecklistSchema.optional(),
    estimated_minutes: estimatedMinutesSchema.optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.name !== undefined ||
      v.description !== undefined ||
      v.checklist !== undefined ||
      v.estimated_minutes !== undefined,
    'change at least one field',
  );
export type UpdatePmTemplate = z.infer<typeof updatePmTemplateSchema>;

// /api/v1/pm-schedules and /api/v1/pm-forecast (PRD PM-01, PM-02, DECISIONS B-55, B-57–B-59).

export type PmSchedule = {
  id: string;
  site_id: string;
  asset_id: string;
  asset_code: string;
  asset_name: string;
  /** Inactive assets (decommissioned or archived) get no new work (B-57). */
  asset_active: boolean;
  template_id: string;
  template_name: string;
  trigger_type: PmTriggerType;
  recurrence: PmRecurrence;
  /** Calendar schedules; null for meter ones. */
  interval_count: number | null;
  interval_unit: PmIntervalUnit | null;
  anchor_on: string | null;
  /** Kept by the server and the pm.generate job; never sent by clients (B-58, B-59). */
  next_due_on: string | null;
  /** Always 0 for meter schedules (B-99). */
  lead_days: number;
  /** Meter schedules (B-99): the counter sensor, its unit and latest reading; null otherwise. */
  meter: {
    sensor_id: string;
    sensor_key: string;
    unit: string;
    interval: number;
    /** Fixed: the reading at which work is due next. Floating: the one last generated. */
    next_due_value: number;
    value: number | null;
    value_at: string | null;
  } | null;
  priority: WoPriority;
  assignee_id: string | null;
  assignee_name: string | null;
  /** The schedule's open, in-progress or on-hold work order, if any. */
  open_wo: { id: string; number: number } | null;
  version: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
};

const dateSchema = z.iso.date('must be a date YYYY-MM-DD');
const intervalCountSchema = z.number().int().min(1).max(999);
const leadDaysSchema = z.number().int().min(0).max(999);

/** Lead days must stay below the shortest interval (B-57); checked when both are known. */
function leadDaysFit(v: {
  lead_days?: number;
  interval_count?: number;
  interval_unit?: PmIntervalUnit;
}): boolean {
  if (v.lead_days === undefined || v.interval_count === undefined || !v.interval_unit) {
    return true;
  }
  return v.lead_days <= maxLeadDays(v.interval_count, v.interval_unit);
}
const LEAD_DAYS_MESSAGE = 'must be shorter than the interval (a month counts as 28 days)';

export const pmScheduleListQuerySchema = listQuerySchema(100, 1000).extend({
  site_id: z.uuid().optional(),
  asset_id: z.uuid().optional(),
  template_id: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
  format: exportFormatSchema,
});
export type PmScheduleListQuery = z.infer<typeof pmScheduleListQuerySchema>;

/** A meter reading or interval: `numeric(14,3)` (B-99). */
const meterValueSchema = z.number().min(0).max(99_999_999_999);
const meterIntervalSchema = z.number().positive().max(99_999_999_999);

/** Calendar: the site follows from the asset; `next_due_on` starts at `anchor_on`. */
const createCalendarScheduleSchema = z
  .object({
    op_id: z.uuid(),
    trigger_type: z.literal('calendar'),
    asset_id: z.uuid(),
    template_id: z.uuid(),
    recurrence: z.enum(PM_RECURRENCES),
    interval_count: intervalCountSchema,
    interval_unit: z.enum(PM_INTERVAL_UNITS),
    anchor_on: dateSchema,
    lead_days: leadDaysSchema.default(0),
    priority: z.enum(WO_PRIORITIES).default('medium'),
    assignee_id: z.uuid().nullable().default(null),
  })
  .strict()
  .refine(leadDaysFit, { path: ['lead_days'], message: LEAD_DAYS_MESSAGE });

/**
 * Meter (B-99): a counter sensor of the asset, the interval in its unit and the first due
 * reading; no lead time.
 */
const createMeterScheduleSchema = z
  .object({
    op_id: z.uuid(),
    trigger_type: z.literal('meter'),
    asset_id: z.uuid(),
    template_id: z.uuid(),
    recurrence: z.enum(PM_RECURRENCES),
    sensor_id: z.uuid(),
    meter_interval: meterIntervalSchema,
    next_due_value: meterValueSchema,
    priority: z.enum(WO_PRIORITIES).default('medium'),
    assignee_id: z.uuid().nullable().default(null),
  })
  .strict();

/** Without `trigger_type`, a calendar schedule (as before M13). */
export const createPmScheduleSchema = z.preprocess(
  (v) =>
    v !== null && typeof v === 'object' && !('trigger_type' in v)
      ? { ...v, trigger_type: 'calendar' }
      : v,
  z.discriminatedUnion('trigger_type', [createCalendarScheduleSchema, createMeterScheduleSchema]),
);
export type CreatePmSchedule = z.infer<typeof createPmScheduleSchema>;

/** The asset and site are fixed; the server re-checks lead days against the merged rule. */
export const updatePmScheduleSchema = z
  .object({
    version: versionSchema,
    template_id: z.uuid().optional(),
    recurrence: z.enum(PM_RECURRENCES).optional(),
    interval_count: intervalCountSchema.optional(),
    interval_unit: z.enum(PM_INTERVAL_UNITS).optional(),
    anchor_on: dateSchema.optional(),
    lead_days: leadDaysSchema.optional(),
    priority: z.enum(WO_PRIORITIES).optional(),
    assignee_id: z.uuid().nullable().optional(),
    /** Meter schedules only (B-99); the server refuses them on calendar ones. */
    meter_interval: meterIntervalSchema.optional(),
    next_due_value: meterValueSchema.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 1, 'change at least one field')
  .refine(leadDaysFit, { path: ['lead_days'], message: LEAD_DAYS_MESSAGE });
export type UpdatePmSchedule = z.infer<typeof updatePmScheduleSchema>;

export const PM_FORECAST_MAX_ROWS = 2000;

export const pmForecastQuerySchema = z.object({
  site_id: z.uuid().optional(),
  asset_id: z.uuid().optional(),
  days: z.coerce.number().int().min(1).max(180).default(90),
  format: exportFormatSchema,
});
export type PmForecastQuery = z.infer<typeof pmForecastQuerySchema>;

export type PmForecastItem = {
  due_on: string;
  overdue: boolean;
  estimated: boolean;
  schedule_id: string;
  site_id: string;
  asset_id: string;
  asset_code: string;
  asset_name: string;
  template_name: string;
  estimated_minutes: number | null;
  priority: WoPriority;
  assignee_name: string | null;
  /** The work order already generated for this occurrence (open, in progress or on hold). */
  wo: { id: string; number: number } | null;
};

/** A meter schedule in the forecast (B-99): due at a reading, not on a date. */
export type PmForecastMeterItem = {
  schedule_id: string;
  site_id: string;
  asset_id: string;
  asset_code: string;
  asset_name: string;
  template_name: string;
  estimated_minutes: number | null;
  priority: WoPriority;
  assignee_name: string | null;
  sensor_key: string;
  unit: string;
  /** The reading at which work is due next. */
  due_value: number;
  /** The meter's latest reading; null before any. */
  value: number | null;
};

/**
 * Occurrences by due date; `truncated` when more than PM_FORECAST_MAX_ROWS exist. Open meter
 * work has a due date and is listed with the rest; meter schedules without open work have no
 * dates and are listed apart, nearest to due first (B-99).
 */
export type PmForecast = {
  items: PmForecastItem[];
  truncated: boolean;
  meter: PmForecastMeterItem[];
};

// /api/v1/pm-compliance (PRD PM-04, DECISIONS B-18, B-60).

export const PM_COMPLIANCE_MAX_DAYS = 366;

/** A period of whole site days, `from` and `to` included, at most 366 days. */
export const pmComplianceQuerySchema = z
  .object({
    from: dateSchema,
    to: dateSchema,
    site_id: z.uuid().optional(),
    format: exportOrPdfFormatSchema,
  })
  .refine((v) => v.from <= v.to, { path: ['to'], message: 'must not be before from' })
  .refine((v) => v.from > v.to || v.to < addDays(v.from, PM_COMPLIANCE_MAX_DAYS), {
    path: ['to'],
    message: `must be at most ${PM_COMPLIANCE_MAX_DAYS} days after from`,
  });
export type PmComplianceQuery = z.infer<typeof pmComplianceQuerySchema>;

export const pmComplianceItemsQuerySchema = z
  .object({
    from: dateSchema,
    to: dateSchema,
    site_id: z.uuid().optional(),
    compliance: z.enum(PM_COMPLIANCE_STATUSES).optional(),
    limit: z.coerce.number().int().min(1).max(1000).default(200),
    offset: z.coerce.number().int().min(0).default(0),
    format: exportFormatSchema,
  })
  .refine((v) => v.from <= v.to, { path: ['to'], message: 'must not be before from' })
  .refine((v) => v.from > v.to || v.to < addDays(v.from, PM_COMPLIANCE_MAX_DAYS), {
    path: ['to'],
    message: `must be at most ${PM_COMPLIANCE_MAX_DAYS} days after from`,
  });
export type PmComplianceItemsQuery = z.infer<typeof pmComplianceItemsQuerySchema>;

export type PmComplianceSite = PmComplianceCounts & {
  site_id: string;
  site_code: string;
  site_name: string;
};

export type PmComplianceReport = {
  from: string;
  to: string;
  /** The grace days used for the deadline (B-18). */
  grace_days: number;
  totals: PmComplianceCounts;
  /** Sites with PM work due in the period, by code. */
  sites: PmComplianceSite[];
};

export type PmComplianceItem = {
  wo_id: string;
  number: number;
  site_id: string;
  site_code: string;
  asset_code: string | null;
  asset_name: string | null;
  title: string;
  status: WoStatus;
  due_on: string;
  /** due_on + grace days: completing by this day is on time. */
  deadline_on: string;
  /** The site day of the first completion; null if never completed. */
  completed_on: string | null;
  compliance: PmComplianceStatus;
};
