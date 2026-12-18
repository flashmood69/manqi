import { expect, test } from 'vitest';
import {
  createPmScheduleSchema,
  createPmTemplateSchema,
  PM_TEMPLATE_MAX_STEPS,
  pmComplianceItemsQuerySchema,
  pmComplianceQuerySchema,
  pmForecastQuerySchema,
  pmScheduleListQuerySchema,
  pmTemplateListQuerySchema,
  updatePmScheduleSchema,
  updatePmTemplateSchema,
} from './pm.ts';

const OP_ID = '019a8c7e-0000-7000-8000-0000000000e1';

test('create: name trimmed; description, checklist and minutes optional', () => {
  expect(createPmTemplateSchema.parse({ op_id: OP_ID, name: ' Monthly pump check ' })).toEqual({
    op_id: OP_ID,
    name: 'Monthly pump check',
    description: '',
    checklist: [],
    estimated_minutes: null,
  });
  expect(
    createPmTemplateSchema.parse({
      op_id: OP_ID,
      name: 'Check',
      description: ' Lock out first. ',
      checklist: [{ label: ' Check the seal ', is_required: true }, { label: 'Grease' }],
      estimated_minutes: 45,
    }),
  ).toEqual({
    op_id: OP_ID,
    name: 'Check',
    description: 'Lock out first.',
    checklist: [
      { label: 'Check the seal', is_required: true },
      { label: 'Grease', is_required: false },
    ],
    estimated_minutes: 45,
  });
});

test('create: invalid fields are reported by path', () => {
  const bad = createPmTemplateSchema.safeParse({
    name: ' ',
    description: 'x'.repeat(4001),
    checklist: [{ label: '' }, { label: 'ok', is_required: 'yes' }, { label: 'ok', extra: 1 }],
    estimated_minutes: 1.5,
  });
  expect(bad.error?.issues.map((i) => i.path.join('.')).sort()).toEqual([
    'checklist.0.label',
    'checklist.1.is_required',
    'checklist.2',
    'description',
    'estimated_minutes',
    'name',
    'op_id',
  ]);
  for (const estimated_minutes of [-1, 60_001]) {
    expect(
      createPmTemplateSchema.safeParse({ op_id: OP_ID, name: 'X', estimated_minutes }).success,
    ).toBe(false);
  }
  expect(
    createPmTemplateSchema.safeParse({ op_id: OP_ID, name: 'X', estimated_minutes: 60_000 })
      .success,
  ).toBe(true);
});

test('create: at most PM_TEMPLATE_MAX_STEPS steps of at most 500 characters', () => {
  const steps = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `Step ${i}` }));
  expect(
    createPmTemplateSchema.safeParse({
      op_id: OP_ID,
      name: 'X',
      checklist: steps(PM_TEMPLATE_MAX_STEPS),
    }).success,
  ).toBe(true);
  expect(
    createPmTemplateSchema.safeParse({
      op_id: OP_ID,
      name: 'X',
      checklist: steps(PM_TEMPLATE_MAX_STEPS + 1),
    }).success,
  ).toBe(false);
  expect(
    createPmTemplateSchema.safeParse({
      op_id: OP_ID,
      name: 'X',
      checklist: [{ label: 'x'.repeat(501) }],
    }).success,
  ).toBe(false);
});

test('update: version plus at least one change; unknown fields refused', () => {
  expect(updatePmTemplateSchema.parse({ version: 2, estimated_minutes: null })).toEqual({
    version: 2,
    estimated_minutes: null,
  });
  expect(updatePmTemplateSchema.parse({ version: 1, checklist: [] })).toEqual({
    version: 1,
    checklist: [],
  });
  expect(updatePmTemplateSchema.parse({ version: 1, description: '' })).toEqual({
    version: 1,
    description: '',
  });
  expect(updatePmTemplateSchema.parse({ version: 1, name: ' New ' })).toEqual({
    version: 1,
    name: 'New',
  });
  expect(updatePmTemplateSchema.safeParse({ version: 1 }).success).toBe(false);
  expect(updatePmTemplateSchema.safeParse({ version: 1, name: 'X', op_id: OP_ID }).success).toBe(
    false,
  );
  expect(updatePmTemplateSchema.safeParse({ name: 'X' }).success).toBe(false);
});

test('list query: search and export format', () => {
  expect(pmTemplateListQuerySchema.parse({ q: ' pump ', format: 'json' })).toEqual({
    include_archived: false,
    limit: 500,
    offset: 0,
    q: 'pump',
    format: 'json',
  });
});

const ASSET_ID = '019a8c7e-0000-7000-8000-0000000000e2';
const TEMPLATE_ID = '019a8c7e-0000-7000-8000-0000000000e3';
const SCHEDULE = {
  op_id: OP_ID,
  asset_id: ASSET_ID,
  template_id: TEMPLATE_ID,
  recurrence: 'fixed',
  interval_count: 1,
  interval_unit: 'months',
  anchor_on: '2026-12-01',
};

test('schedule create: defaults; lead days must be shorter than the interval', () => {
  // Without a trigger type: calendar, as before meter PM (B-99).
  expect(createPmScheduleSchema.parse(SCHEDULE)).toEqual({
    ...SCHEDULE,
    trigger_type: 'calendar',
    lead_days: 0,
    priority: 'medium',
    assignee_id: null,
  });
  expect(createPmScheduleSchema.safeParse({ ...SCHEDULE, lead_days: 27 }).success).toBe(true);
  const tooLong = createPmScheduleSchema.safeParse({ ...SCHEDULE, lead_days: 28 });
  expect(tooLong.error?.issues.map((i) => i.path.join('.'))).toEqual(['lead_days']);
  const bad = createPmScheduleSchema.safeParse({
    asset_id: 'x',
    recurrence: 'once',
    interval_count: 0,
    interval_unit: 'years',
    anchor_on: '2026-02-30',
    priority: 'urgent',
  });
  expect(bad.error?.issues.map((i) => i.path.join('.')).sort()).toEqual([
    'anchor_on',
    'asset_id',
    'interval_count',
    'interval_unit',
    'op_id',
    'priority',
    'recurrence',
    'template_id',
  ]);
  // The next due date is the server's (B-59).
  expect(createPmScheduleSchema.safeParse({ ...SCHEDULE, next_due_on: '2026-12-01' }).success).toBe(
    false,
  );
});

test('schedule create, meter (B-99): a counter, an interval and a first due reading', () => {
  const meter = {
    op_id: OP_ID,
    trigger_type: 'meter',
    asset_id: ASSET_ID,
    template_id: ASSET_ID,
    recurrence: 'floating',
    sensor_id: ASSET_ID,
    meter_interval: 500,
    next_due_value: 1500,
  };
  expect(createPmScheduleSchema.parse(meter)).toEqual({
    ...meter,
    priority: 'medium',
    assignee_id: null,
  });
  // No lead time and no calendar fields; a positive interval; readings from 0.
  for (const wrong of [
    { lead_days: 1 },
    { anchor_on: '2026-12-01' },
    { meter_interval: 0 },
    { next_due_value: -1 },
    { sensor_id: undefined },
  ]) {
    expect(createPmScheduleSchema.safeParse({ ...meter, ...wrong }).success).toBe(false);
  }
  expect(createPmScheduleSchema.safeParse({ ...meter, trigger_type: 'usage' }).success).toBe(false);
  expect(createPmScheduleSchema.safeParse(null).success).toBe(false);
});

test('schedule update: version plus a change; asset and next due date cannot be sent', () => {
  expect(updatePmScheduleSchema.parse({ version: 3, assignee_id: null })).toEqual({
    version: 3,
    assignee_id: null,
  });
  expect(updatePmScheduleSchema.safeParse({ version: 3 }).success).toBe(false);
  for (const field of ['asset_id', 'next_due_on', 'site_id']) {
    expect(updatePmScheduleSchema.safeParse({ version: 1, [field]: ASSET_ID }).success, field).toBe(
      false,
    );
  }
  // Lead days are checked here only when the interval is sent too; the server checks the rest.
  expect(updatePmScheduleSchema.safeParse({ version: 1, lead_days: 40 }).success).toBe(true);
  expect(
    updatePmScheduleSchema.safeParse({
      version: 1,
      lead_days: 7,
      interval_count: 1,
      interval_unit: 'weeks',
    }).success,
  ).toBe(false);
});

test('schedule list and forecast queries', () => {
  expect(pmScheduleListQuerySchema.parse({ site_id: ASSET_ID, q: ' pump ' })).toEqual({
    include_archived: false,
    limit: 100,
    offset: 0,
    site_id: ASSET_ID,
    q: 'pump',
  });
  expect(pmForecastQuerySchema.parse({})).toEqual({ days: 90 });
  expect(pmForecastQuerySchema.parse({ days: '30', asset_id: ASSET_ID })).toEqual({
    days: 30,
    asset_id: ASSET_ID,
  });
  expect(pmForecastQuerySchema.safeParse({ days: '181' }).success).toBe(false);
});

test('compliance period: from ≤ to, at most 366 days; items add a population and paging', () => {
  expect(pmComplianceQuerySchema.parse({ from: '2026-10-01', to: '2026-10-31' })).toEqual({
    from: '2026-10-01',
    to: '2026-10-31',
  });
  expect(pmComplianceQuerySchema.safeParse({ from: '2026-01-01', to: '2027-01-01' }).success).toBe(
    true,
  );
  for (const bad of [
    { from: '2026-01-01', to: '2027-01-02' },
    { from: '2026-10-31', to: '2026-10-01' },
  ]) {
    const result = pmComplianceQuerySchema.safeParse(bad);
    expect(result.error?.issues.map((i) => i.path.join('.'))).toEqual(['to']);
  }
  expect(pmComplianceQuerySchema.safeParse({ from: '2026-10-01' }).success).toBe(false);
  expect(
    pmComplianceItemsQuerySchema.parse({
      from: '2026-10-01',
      to: '2026-10-31',
      compliance: 'late',
      format: 'csv',
    }),
  ).toEqual({
    from: '2026-10-01',
    to: '2026-10-31',
    compliance: 'late',
    format: 'csv',
    limit: 200,
    offset: 0,
  });
  expect(
    pmComplianceItemsQuerySchema.safeParse({ from: '2026-10-31', to: '2026-10-01' }).success,
  ).toBe(false);
  expect(
    pmComplianceItemsQuerySchema.safeParse({ from: '2026-01-01', to: '2027-06-01' }).success,
  ).toBe(false);
  expect(
    pmComplianceItemsQuerySchema.safeParse({
      from: '2026-10-01',
      to: '2026-10-31',
      compliance: 'missed',
    }).success,
  ).toBe(false);
});
