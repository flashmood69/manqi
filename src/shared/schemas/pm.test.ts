import { expect, test } from 'vitest';
import {
  createPmTemplateSchema,
  PM_TEMPLATE_MAX_STEPS,
  pmTemplateListQuerySchema,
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
