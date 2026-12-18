// Sensor rules and alerts (ARCHITECTURE §11, PRD IOT-04–06, DECISIONS B-08, B-94): enumerations.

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
