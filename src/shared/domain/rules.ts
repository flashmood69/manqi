// Sensor rule evaluation (ARCHITECTURE §11, PRD IOT-04–05, DECISIONS B-08, B-95): the state
// machine `normal → pending → firing → normal`, driven by a sensor's in-order readings.
// No I/O and no clock: instants come from the readings. The caller stores the returned state
// on the rule and turns the transitions into alerts and work orders.

import type { RuleAction, RuleOperator, RuleState } from '../schemas/rules.ts';
import type { WoPriority } from '../schemas/work-orders.ts';

/** What a rule compares, as stored on it. */
export type RuleCondition = {
  operator: RuleOperator;
  threshold: number;
  /** How long the condition must hold before the rule fires; 0 = at the first reading. */
  duration_s: number;
  /** From `firing`, the value must go this far past the threshold to clear. ≥ 0. */
  hysteresis: number;
};

/** Where a rule stands: the state columns of `rules`. */
export type RuleEvaluation = {
  state: RuleState;
  /** The instant of the first reading of the current pending stretch; set exactly when pending. */
  pending_since: Date | null;
  /** The instant of the last evaluated reading; null before any. */
  evaluated_at: Date | null;
};

export type RuleReading = { at: Date; value: number };

/** Entering `firing` (one alert) or returning from it to `normal` (the alert is cleared). */
export type RuleTransition = { kind: 'fired' | 'cleared'; at: Date; value: number };

export const INITIAL_RULE_STATE: RuleEvaluation = {
  state: 'normal',
  pending_since: null,
  evaluated_at: null,
};

/** Whether a value meets the rule's condition. */
export function conditionMet(rule: Pick<RuleCondition, 'operator' | 'threshold'>, value: number) {
  return compare(rule.operator, value, rule.threshold);
}

/**
 * Whether a firing rule clears at this value: the condition no longer holds even with the
 * threshold moved back by the hysteresis (`>` clears at or below threshold − hysteresis, `<`
 * at or above threshold + hysteresis). Without hysteresis, any value not meeting the condition.
 */
function clears(rule: RuleCondition, value: number): boolean {
  const below = rule.operator === '>' || rule.operator === '>=';
  const shifted = below ? rule.threshold - rule.hysteresis : rule.threshold + rule.hysteresis;
  return !compare(rule.operator, value, shifted);
}

function compare(operator: RuleOperator, value: number, threshold: number): boolean {
  switch (operator) {
    case '>':
      return value > threshold;
    case '>=':
      return value >= threshold;
    case '<':
      return value < threshold;
    case '<=':
      return value <= threshold;
  }
}

/**
 * Moves the rule by one reading. A reading at or before `evaluated_at` is out of order: it is
 * ignored and the state is returned unchanged (ARCHITECTURE §11, B-07).
 */
export function stepRule(
  rule: RuleCondition,
  current: RuleEvaluation,
  reading: RuleReading,
): { state: RuleEvaluation; transition: RuleTransition | null } {
  if (current.evaluated_at && reading.at.getTime() <= current.evaluated_at.getTime()) {
    return { state: current, transition: null };
  }
  const { at, value } = reading;
  const normal: RuleEvaluation = { state: 'normal', pending_since: null, evaluated_at: at };

  if (current.state === 'firing') {
    if (clears(rule, value)) {
      return { state: normal, transition: { kind: 'cleared', at, value } };
    }
    return { state: { ...current, evaluated_at: at }, transition: null };
  }

  if (!conditionMet(rule, value)) return { state: normal, transition: null };
  const since = current.pending_since ?? at;
  if (at.getTime() - since.getTime() >= rule.duration_s * 1000) {
    return {
      state: { state: 'firing', pending_since: null, evaluated_at: at },
      transition: { kind: 'fired', at, value },
    };
  }
  return { state: { state: 'pending', pending_since: since, evaluated_at: at }, transition: null };
}

/**
 * Moves the rule through a batch of readings of its sensor, in time order (a batch may arrive
 * in any order). Returns the final state and every transition, so one batch can fire, clear
 * and fire again.
 */
export function evaluateRule(
  rule: RuleCondition,
  current: RuleEvaluation,
  readings: readonly RuleReading[],
): { state: RuleEvaluation; transitions: RuleTransition[] } {
  const sorted = [...readings].sort((a, b) => a.at.getTime() - b.at.getTime());
  let state = current;
  const transitions: RuleTransition[] = [];
  for (const reading of sorted) {
    const step = stepRule(rule, state, reading);
    state = step.state;
    if (step.transition) transitions.push(step.transition);
  }
  return { state, transitions };
}

/** What a rule does when it fires, as stored on it. */
export type RuleActionConfig = {
  action: RuleAction;
  wo_priority: WoPriority | null;
  pm_template_id: string | null;
};

/**
 * Why an action configuration is invalid, or null: a priority exactly for `alert_wo`, a
 * template only with it (B-94). Checked on the merged rule, so a PATCH sees the result.
 */
export function actionConfigIssue(
  config: RuleActionConfig,
): { path: 'wo_priority' | 'pm_template_id'; message: string } | null {
  if (config.action === 'alert_wo' && config.wo_priority === null) {
    return { path: 'wo_priority', message: 'is required when the rule creates work orders' };
  }
  if (config.action === 'alert' && config.wo_priority !== null) {
    return { path: 'wo_priority', message: 'is only for rules that create work orders' };
  }
  if (config.action === 'alert' && config.pm_template_id !== null) {
    return { path: 'pm_template_id', message: 'is only for rules that create work orders' };
  }
  return null;
}

/** Whether an edit changes what the rule compares, so its current episode no longer holds. */
export function conditionChanged(before: RuleCondition, after: RuleCondition): boolean {
  return (
    before.operator !== after.operator ||
    before.threshold !== after.threshold ||
    before.duration_s !== after.duration_s ||
    before.hysteresis !== after.hysteresis
  );
}

/**
 * Where a rule stands after a reset (a changed condition, deactivation, archiving, or its
 * sensor archived; B-97): normal, keeping its mark, so readings already evaluated or received
 * while it was off never drive it.
 */
export function resetRuleState(current: RuleEvaluation): RuleEvaluation {
  return { state: 'normal', pending_since: null, evaluated_at: current.evaluated_at };
}

/**
 * When an alert cleared by a reset ends: the instant of the change, but never before the
 * reading that fired it (which may be up to 5 minutes ahead of the server clock, B-07).
 */
export function resetClearedAt(now: Date, firedAt: Date): Date {
  return now.getTime() < firedAt.getTime() ? firedAt : now;
}
