// Preventive maintenance (ARCHITECTURE §7, PRD PM-01–03, DECISIONS B-55, B-56): enumerations,
// API types and request schemas.

import { z } from 'zod';
import { exportFormatSchema, listQuerySchema, textSchema, versionSchema } from './common.ts';

/** Release 1 calendar PM; meter triggers come with M13. */
export const PM_TRIGGER_TYPES = ['calendar'] as const;
export type PmTriggerType = (typeof PM_TRIGGER_TYPES)[number];

/** `fixed`: anchor + n × interval; `floating`: counted from the previous completion. */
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
