import { describe, expect, test } from 'vitest';
import {
  actionConfigIssue,
  conditionChanged,
  conditionMet,
  evaluateRule,
  INITIAL_RULE_STATE,
  type RuleCondition,
  type RuleEvaluation,
  resetClearedAt,
  resetRuleState,
  stepRule,
} from './rules.ts';

const T0 = Date.parse('2026-12-18T10:00:00Z');
/** The instant `s` seconds after T0. */
const at = (s: number) => new Date(T0 + s * 1000);

function rule(overrides: Partial<RuleCondition> = {}): RuleCondition {
  return { operator: '>', threshold: 8.5, duration_s: 0, hysteresis: 0, ...overrides };
}

type Case = {
  name: string;
  rule: RuleCondition;
  start?: RuleEvaluation;
  /** `[seconds after T0, value]`, applied one by one in this order. */
  readings: [number, number][];
  /** The state after each reading. */
  states: string[];
  /** `[kind, seconds after T0, value]` of every transition, in order. */
  transitions: [string, number, number][];
};

const cases: Case[] = [
  {
    name: 'immediate rule fires at the first reading above the threshold',
    rule: rule(),
    readings: [
      [0, 8],
      [60, 9.1],
    ],
    states: ['normal', 'firing'],
    transitions: [['fired', 60, 9.1]],
  },
  {
    name: '> does not hold at the threshold, >= does',
    rule: rule(),
    readings: [[0, 8.5]],
    states: ['normal'],
    transitions: [],
  },
  {
    name: '>= holds at the threshold',
    rule: rule({ operator: '>=' }),
    readings: [[0, 8.5]],
    states: ['firing'],
    transitions: [['fired', 0, 8.5]],
  },
  {
    name: '< fires below the threshold, not at it',
    rule: rule({ operator: '<', threshold: 2 }),
    readings: [
      [0, 2],
      [60, 1.9],
    ],
    states: ['normal', 'firing'],
    transitions: [['fired', 60, 1.9]],
  },
  {
    name: '<= fires at the threshold',
    rule: rule({ operator: '<=', threshold: 2 }),
    readings: [[0, 2]],
    states: ['firing'],
    transitions: [['fired', 0, 2]],
  },
  {
    name: 'stays firing while the condition holds: one alert per episode',
    rule: rule(),
    readings: [
      [0, 9],
      [60, 12],
      [120, 8.6],
    ],
    states: ['firing', 'firing', 'firing'],
    transitions: [['fired', 0, 9]],
  },
  {
    name: 'without hysteresis, any reading not meeting the condition clears',
    rule: rule(),
    readings: [
      [0, 9],
      [60, 8.5],
    ],
    states: ['firing', 'normal'],
    transitions: [
      ['fired', 0, 9],
      ['cleared', 60, 8.5],
    ],
  },
  {
    name: 'duration: pending from the first match, firing once at − pending_since ≥ duration',
    rule: rule({ duration_s: 300 }),
    readings: [
      [0, 9],
      [120, 9.5],
      [299, 9.2],
      [300, 9.1],
      [360, 9],
    ],
    states: ['pending', 'pending', 'pending', 'firing', 'firing'],
    transitions: [['fired', 300, 9.1]],
  },
  {
    name: 'duration: a reading not meeting the condition returns pending to normal',
    rule: rule({ duration_s: 300 }),
    readings: [
      [0, 9],
      [120, 8],
      [200, 9],
      [400, 9],
      [500, 9],
    ],
    states: ['pending', 'normal', 'pending', 'pending', 'firing'],
    transitions: [['fired', 500, 9]],
  },
  {
    name: 'duration: a long gap with the condition holding at both ends fires',
    rule: rule({ duration_s: 300 }),
    readings: [
      [0, 9],
      [86_400, 9],
    ],
    states: ['pending', 'firing'],
    transitions: [['fired', 86_400, 9]],
  },
  {
    name: 'duration: hysteresis does not apply while pending',
    rule: rule({ duration_s: 300, hysteresis: 1 }),
    readings: [
      [0, 9],
      [60, 8.4],
    ],
    states: ['pending', 'normal'],
    transitions: [],
  },
  {
    name: '> with hysteresis clears at or below threshold − hysteresis',
    rule: rule({ hysteresis: 0.5 }),
    readings: [
      [0, 9],
      [60, 8.5],
      [120, 8.1],
      [180, 8],
    ],
    states: ['firing', 'firing', 'firing', 'normal'],
    transitions: [
      ['fired', 0, 9],
      ['cleared', 180, 8],
    ],
  },
  {
    name: '>= with hysteresis clears below threshold − hysteresis',
    rule: rule({ operator: '>=', hysteresis: 0.5 }),
    readings: [
      [0, 9],
      [60, 8],
      [120, 7.75],
    ],
    states: ['firing', 'firing', 'normal'],
    transitions: [
      ['fired', 0, 9],
      ['cleared', 120, 7.75],
    ],
  },
  {
    name: '< with hysteresis clears at or above threshold + hysteresis',
    rule: rule({ operator: '<', threshold: 2, hysteresis: 0.5 }),
    readings: [
      [0, 1],
      [60, 2.25],
      [120, 2.5],
    ],
    states: ['firing', 'firing', 'normal'],
    transitions: [
      ['fired', 0, 1],
      ['cleared', 120, 2.5],
    ],
  },
  {
    name: '<= with hysteresis clears above threshold + hysteresis',
    rule: rule({ operator: '<=', threshold: 2, hysteresis: 0.5 }),
    readings: [
      [0, 2],
      [60, 2.5],
      [120, 2.75],
    ],
    states: ['firing', 'firing', 'normal'],
    transitions: [
      ['fired', 0, 2],
      ['cleared', 120, 2.75],
    ],
  },
  {
    name: 'a new episode after clearing fires again',
    rule: rule({ hysteresis: 0.5 }),
    readings: [
      [0, 9],
      [60, 7],
      [120, 8.4],
      [180, 9.2],
    ],
    states: ['firing', 'normal', 'normal', 'firing'],
    transitions: [
      ['fired', 0, 9],
      ['cleared', 60, 7],
      ['fired', 180, 9.2],
    ],
  },
  {
    name: 'out of order: readings at or before the last evaluated one are ignored',
    rule: rule({ duration_s: 300 }),
    readings: [
      [100, 9],
      [100, 1],
      [50, 1],
      [400, 9],
    ],
    states: ['pending', 'pending', 'pending', 'firing'],
    transitions: [['fired', 400, 9]],
  },
  {
    name: 'continues from a stored pending state',
    rule: rule({ duration_s: 300 }),
    start: { state: 'pending', pending_since: at(-200), evaluated_at: at(-60) },
    readings: [
      [-60, 1],
      [100, 9],
    ],
    states: ['pending', 'firing'],
    transitions: [['fired', 100, 9]],
  },
  {
    name: 'continues from a stored firing state',
    rule: rule({ hysteresis: 1 }),
    start: { state: 'firing', pending_since: null, evaluated_at: at(-60) },
    readings: [
      [0, 8],
      [60, 7.5],
    ],
    states: ['firing', 'normal'],
    transitions: [['cleared', 60, 7.5]],
  },
];

describe('stepRule (ARCHITECTURE §11, B-08)', () => {
  test.each(cases)('$name', (c) => {
    let current = c.start ?? INITIAL_RULE_STATE;
    const states: string[] = [];
    const transitions: [string, number, number][] = [];
    for (const [s, value] of c.readings) {
      const step = stepRule(c.rule, current, { at: at(s), value });
      current = step.state;
      states.push(current.state);
      if (step.transition) {
        const t = step.transition;
        transitions.push([t.kind, (t.at.getTime() - T0) / 1000, t.value]);
      }
    }
    expect(states).toEqual(c.states);
    expect(transitions).toEqual(c.transitions);
  });

  test('stores where the rule stands after each reading', () => {
    const r = rule({ duration_s: 60 });
    const pending = stepRule(r, INITIAL_RULE_STATE, { at: at(0), value: 9 });
    expect(pending).toEqual({
      state: { state: 'pending', pending_since: at(0), evaluated_at: at(0) },
      transition: null,
    });
    const firing = stepRule(r, pending.state, { at: at(60), value: 9 });
    expect(firing).toEqual({
      state: { state: 'firing', pending_since: null, evaluated_at: at(60) },
      transition: { kind: 'fired', at: at(60), value: 9 },
    });
    const normal = stepRule(r, firing.state, { at: at(120), value: 1 });
    expect(normal).toEqual({
      state: { state: 'normal', pending_since: null, evaluated_at: at(120) },
      transition: { kind: 'cleared', at: at(120), value: 1 },
    });
  });

  test('an ignored reading returns the state unchanged', () => {
    const state: RuleEvaluation = { state: 'normal', pending_since: null, evaluated_at: at(10) };
    const step = stepRule(rule(), state, { at: at(10), value: 99 });
    expect(step).toEqual({ state, transition: null });
  });

  test('starts normal, before any reading', () => {
    expect(INITIAL_RULE_STATE).toEqual({
      state: 'normal',
      pending_since: null,
      evaluated_at: null,
    });
  });
});

describe('evaluateRule', () => {
  test('evaluates a batch in time order, whatever order it arrives in', () => {
    const result = evaluateRule(rule({ hysteresis: 0.5 }), INITIAL_RULE_STATE, [
      { at: at(120), value: 9.5 },
      { at: at(0), value: 9 },
      { at: at(60), value: 7 },
    ]);
    expect(result).toEqual({
      state: { state: 'firing', pending_since: null, evaluated_at: at(120) },
      transitions: [
        { kind: 'fired', at: at(0), value: 9 },
        { kind: 'cleared', at: at(60), value: 7 },
        { kind: 'fired', at: at(120), value: 9.5 },
      ],
    });
  });

  test('skips readings at or before the stored mark, and duplicates', () => {
    const start: RuleEvaluation = { state: 'normal', pending_since: null, evaluated_at: at(60) };
    const result = evaluateRule(rule(), start, [
      { at: at(30), value: 9 },
      { at: at(60), value: 9 },
      { at: at(90), value: 1 },
      { at: at(90), value: 9 },
    ]);
    expect(result).toEqual({
      state: { state: 'normal', pending_since: null, evaluated_at: at(90) },
      transitions: [],
    });
  });

  test('nothing to evaluate leaves the state as it was', () => {
    expect(evaluateRule(rule(), INITIAL_RULE_STATE, [])).toEqual({
      state: INITIAL_RULE_STATE,
      transitions: [],
    });
  });

  test('does not change the readings it is given', () => {
    const readings = [
      { at: at(60), value: 1 },
      { at: at(0), value: 2 },
    ];
    evaluateRule(rule(), INITIAL_RULE_STATE, readings);
    expect(readings.map((r) => r.value)).toEqual([1, 2]);
  });
});

describe('conditionMet', () => {
  test.each([
    ['>', 9, true],
    ['>', 8.5, false],
    ['>=', 8.5, true],
    ['>=', 8.4, false],
    ['<', 8.4, true],
    ['<', 8.5, false],
    ['<=', 8.5, true],
    ['<=', 8.6, false],
  ] as const)('%s 8.5 with %d → %s', (operator, value, expected) => {
    expect(conditionMet(rule({ operator }), value)).toBe(expected);
  });
});

describe('actionConfigIssue (B-94)', () => {
  const template = '019a8c7e-0000-7000-8000-000000000001';
  test.each([
    [{ action: 'alert', wo_priority: null, pm_template_id: null }, null],
    [{ action: 'alert_wo', wo_priority: 'high', pm_template_id: null }, null],
    [{ action: 'alert_wo', wo_priority: 'low', pm_template_id: template }, null],
    [{ action: 'alert_wo', wo_priority: null, pm_template_id: null }, 'wo_priority'],
    [{ action: 'alert_wo', wo_priority: null, pm_template_id: template }, 'wo_priority'],
    [{ action: 'alert', wo_priority: 'high', pm_template_id: null }, 'wo_priority'],
    [{ action: 'alert', wo_priority: null, pm_template_id: template }, 'pm_template_id'],
  ] as const)('%o → %s', (config, path) => {
    expect(actionConfigIssue(config)?.path ?? null).toBe(path);
  });
});

describe('conditionChanged (B-97)', () => {
  const base = rule({ duration_s: 60, hysteresis: 0.5 });
  test.each([
    [{}, false],
    [{ operator: '>=' as const }, true],
    [{ threshold: 9 }, true],
    [{ duration_s: 0 }, true],
    [{ hysteresis: 0 }, true],
  ])('%o → %s', (change, expected) => {
    expect(conditionChanged(base, { ...base, ...change })).toBe(expected);
  });
});

describe('resetRuleState and resetClearedAt (B-97)', () => {
  test('back to normal, keeping the mark', () => {
    expect(
      resetRuleState({ state: 'pending', pending_since: at(0), evaluated_at: at(30) }),
    ).toEqual({ state: 'normal', pending_since: null, evaluated_at: at(30) });
    expect(resetRuleState(INITIAL_RULE_STATE)).toEqual(INITIAL_RULE_STATE);
  });

  test('cleared at the change, never before the reading that fired', () => {
    expect(resetClearedAt(at(100), at(40))).toEqual(at(100));
    expect(resetClearedAt(at(100), at(100))).toEqual(at(100));
    expect(resetClearedAt(at(100), at(160))).toEqual(at(160));
  });
});
