// Sensor rules and alerts (ARCHITECTURE §11, PRD IOT-04–06, DECISIONS B-08, B-94, B-97, B-98):
// enumerations, API types and request schemas.

import { z } from 'zod';
import { exportFormatSchema, listQuerySchema, textSchema, versionSchema } from './common.ts';
import { WO_PRIORITIES, type WoPriority } from './work-orders.ts';

/** Comparison of a reading's value with the rule's threshold. */
export const RULE_OPERATORS = ['>', '>=', '<', '<='] as const;
export type RuleOperator = (typeof RULE_OPERATORS)[number];

/** What entering `firing` does: an alert only, or an alert and a work order. */
export const RULE_ACTIONS = ['alert', 'alert_wo'] as const;
export type RuleAction = (typeof RULE_ACTIONS)[number];

/** Evaluation state of a rule (ARCHITECTURE §11): `normal → pending → firing → normal`. */
export const RULE_STATES = ['normal', 'pending', 'firing'] as const;
export type RuleState = (typeof RULE_STATES)[number];

/** Technical limit of `duration_s`: seven days. */
export const RULE_MAX_DURATION_S = 604_800;

/**
 * An alert linked to a work order (`GET /work-orders/:id/alerts`, B-96): the one that created
 * it (`is_origin`) and any later episodes of the same rule while it was open.
 */
export type WoAlert = {
  id: string;
  rule_id: string;
  rule_name: string;
  sensor_id: string;
  sensor_key: string;
  unit: string;
  /** The rule's condition now (it may have been edited since the alert fired). */
  operator: RuleOperator;
  threshold: number;
  fired_at: string;
  value: number;
  cleared_at: string | null;
  acknowledged_at: string | null;
  is_origin: boolean;
};

/** A rule with its sensor's key and unit and its template's name (B-97). */
export type Rule = {
  id: string;
  site_id: string;
  asset_id: string;
  sensor_id: string;
  sensor_key: string;
  unit: string;
  name: string;
  operator: RuleOperator;
  threshold: number;
  duration_s: number;
  hysteresis: number;
  action: RuleAction;
  wo_priority: WoPriority | null;
  pm_template_id: string | null;
  pm_template_name: string | null;
  is_active: boolean;
  state: RuleState;
  pending_since: string | null;
  evaluated_at: string | null;
  version: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
};

/** `GET /assets/:id/rules`: active rules, archived ones too on request. */
export const assetRuleListQuerySchema = z.object({
  include_archived: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

const ruleFields = {
  name: textSchema(200),
  operator: z.enum(RULE_OPERATORS),
  /** Finite: JSON has no NaN or infinities, and zod refuses them. */
  threshold: z.number(),
  duration_s: z.number().int().min(0).max(RULE_MAX_DURATION_S),
  hysteresis: z.number().min(0),
  action: z.enum(RULE_ACTIONS),
  wo_priority: z.enum(WO_PRIORITIES).nullable(),
  /** An active PM template: the WO is condition-based PM (PM-01). */
  pm_template_id: z.uuid().nullable(),
  is_active: z.boolean(),
};

/**
 * `POST /sensors/:id/rules`. Whether priority and template fit the action is checked by the
 * service on the whole rule (`actionConfigIssue()`), as for a PATCH.
 */
export const createRuleSchema = z
  .object({
    op_id: z.uuid(),
    ...ruleFields,
    duration_s: ruleFields.duration_s.default(0),
    hysteresis: ruleFields.hysteresis.default(0),
    wo_priority: ruleFields.wo_priority.default(null),
    pm_template_id: ruleFields.pm_template_id.default(null),
    is_active: ruleFields.is_active.default(true),
  })
  .strict();
export type CreateRule = z.infer<typeof createRuleSchema>;

/** `PATCH /rules/:id`: any field but the sensor, which is fixed (B-94). */
export const updateRuleSchema = z
  .object({
    version: versionSchema,
    name: ruleFields.name.optional(),
    operator: ruleFields.operator.optional(),
    threshold: ruleFields.threshold.optional(),
    duration_s: ruleFields.duration_s.optional(),
    hysteresis: ruleFields.hysteresis.optional(),
    action: ruleFields.action.optional(),
    wo_priority: ruleFields.wo_priority.optional(),
    pm_template_id: ruleFields.pm_template_id.optional(),
    is_active: ruleFields.is_active.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 1, 'change at least one field');
export type UpdateRule = z.infer<typeof updateRuleSchema>;

/** Views of the alert log (B-98): not yet acknowledged, not yet cleared, or every alert. */
export const ALERT_VIEWS = ['unacknowledged', 'active', 'all'] as const;
export type AlertView = (typeof ALERT_VIEWS)[number];

/** A row of the alert log (`GET /alerts`, B-98). */
export type Alert = {
  id: string;
  site_id: string;
  site_code: string;
  asset_id: string;
  asset_code: string;
  asset_name: string;
  rule_id: string;
  rule_name: string;
  sensor_id: string;
  sensor_key: string;
  unit: string;
  /** The rule's condition now (it may have been edited since the alert fired). */
  operator: RuleOperator;
  threshold: number;
  fired_at: string;
  value: number;
  cleared_at: string | null;
  acknowledged_at: string | null;
  acknowledged_by: string | null;
  acknowledged_by_name: string | null;
  /** The work order the alert created or joined (B-96). */
  wo_id: string | null;
  wo_number: number | null;
};

export const alertListQuerySchema = listQuerySchema(50, 200)
  .omit({ include_archived: true })
  .extend({
    view: z.enum(ALERT_VIEWS).default('unacknowledged'),
    site_id: z.uuid().optional(),
    asset_id: z.uuid().optional(),
    format: exportFormatSchema,
  });
export type AlertListQuery = z.infer<typeof alertListQuerySchema>;
