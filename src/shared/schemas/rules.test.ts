import { expect, test } from 'vitest';
import {
  assetRuleListQuerySchema,
  createRuleSchema,
  RULE_ACTIONS,
  RULE_OPERATORS,
  RULE_STATES,
  updateRuleSchema,
} from './rules.ts';

const OP_ID = '019a8c7e-0000-7000-8000-0000000000e1';

test('enumerations match the CHECKs of 0021_rules', () => {
  expect(RULE_OPERATORS).toEqual(['>', '>=', '<', '<=']);
  expect(RULE_ACTIONS).toEqual(['alert', 'alert_wo']);
  expect(RULE_STATES).toEqual(['normal', 'pending', 'firing']);
});

test('create: defaults; the name is trimmed', () => {
  expect(
    createRuleSchema.parse({
      op_id: OP_ID,
      name: ' Vibration high ',
      operator: '>',
      threshold: 8.5,
      action: 'alert',
    }),
  ).toEqual({
    op_id: OP_ID,
    name: 'Vibration high',
    operator: '>',
    threshold: 8.5,
    duration_s: 0,
    hysteresis: 0,
    action: 'alert',
    wo_priority: null,
    pm_template_id: null,
    is_active: true,
  });
});

test('create: limits and types', () => {
  const base = { op_id: OP_ID, name: 'R', operator: '>', threshold: 1, action: 'alert' };
  expect(createRuleSchema.safeParse({ ...base, duration_s: 604_800 }).success).toBe(true);
  for (const bad of [
    { ...base, name: '' },
    { ...base, name: 'n'.repeat(201) },
    { ...base, operator: '=' },
    { ...base, threshold: '8.5' },
    { ...base, duration_s: -1 },
    { ...base, duration_s: 604_801 },
    { ...base, duration_s: 1.5 },
    { ...base, hysteresis: -0.1 },
    { ...base, action: 'wo' },
    { ...base, wo_priority: 'urgent' },
    { ...base, pm_template_id: 'x' },
    { ...base, sensor_id: OP_ID },
    { ...base, op_id: undefined },
  ]) {
    expect(createRuleSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  }
});

test('update: a version and at least one field; the sensor cannot change', () => {
  expect(updateRuleSchema.parse({ version: 2, threshold: 9 })).toEqual({
    version: 2,
    threshold: 9,
  });
  expect(updateRuleSchema.parse({ version: 1, wo_priority: null })).toEqual({
    version: 1,
    wo_priority: null,
  });
  expect(updateRuleSchema.safeParse({ version: 1 }).success).toBe(false);
  expect(updateRuleSchema.safeParse({ threshold: 9 }).success).toBe(false);
  expect(updateRuleSchema.safeParse({ version: 1, sensor_id: OP_ID }).success).toBe(false);
});

test('list: archived rules only on request', () => {
  expect(assetRuleListQuerySchema.parse({})).toEqual({ include_archived: false });
  expect(assetRuleListQuerySchema.parse({ include_archived: 'true' })).toEqual({
    include_archived: true,
  });
});
