import { describe, expect, test } from 'vitest';
import {
  attachPhotoSchema,
  createWorkOrderSchema,
  logLaborSchema,
  setChecklistResultSchema,
  transitionWorkOrderSchema,
  updateChecklistItemSchema,
  updateWorkOrderSchema,
  woNumber,
  workOrderListQuerySchema,
} from './work-orders.ts';

const ID = '019a8c7e-0000-7000-8000-000000000001';

test('woNumber pads to six digits and grows beyond', () => {
  expect(woNumber(1)).toBe('WO-000001');
  expect(woNumber(123456)).toBe('WO-123456');
  expect(woNumber(1234567)).toBe('WO-1234567');
});

describe('attachPhotoSchema', () => {
  test('needs an op_id and a file id, nothing else', () => {
    expect(attachPhotoSchema.parse({ op_id: ID, file_id: ID })).toEqual({ op_id: ID, file_id: ID });
    expect(attachPhotoSchema.safeParse({ op_id: ID }).success).toBe(false);
    expect(attachPhotoSchema.safeParse({ op_id: ID, file_id: 'x' }).success).toBe(false);
    expect(attachPhotoSchema.safeParse({ op_id: ID, file_id: ID, body: 'hi' }).success).toBe(false);
  });
});

describe('transitionWorkOrderSchema', () => {
  test('failure codes only with complete', () => {
    expect(
      transitionWorkOrderSchema.parse({
        op_id: ID,
        transition: 'complete',
        failure_problem_id: ID,
      }),
    ).toMatchObject({ failure_problem_id: ID });
    const hold = transitionWorkOrderSchema.safeParse({
      op_id: ID,
      transition: 'hold',
      hold_reason: 'parts',
      failure_remedy_id: ID,
    });
    expect(hold.error?.issues[0]).toMatchObject({
      path: ['failure_remedy_id'],
      message: 'is only allowed when completing',
    });
    expect(transitionWorkOrderSchema.safeParse({ op_id: ID, transition: 'start' }).success).toBe(
      true,
    );
  });
});

describe('logLaborSchema', () => {
  test('whole minutes from 1 to 1440, optional category', () => {
    expect(logLaborSchema.parse({ op_id: ID, minutes: 45 })).toEqual({ op_id: ID, minutes: 45 });
    expect(logLaborSchema.parse({ op_id: ID, minutes: 1440, labor_category_id: null })).toEqual({
      op_id: ID,
      minutes: 1440,
      labor_category_id: null,
    });
    for (const minutes of [0, 1441, 1.5, '30']) {
      expect(logLaborSchema.safeParse({ op_id: ID, minutes }).success).toBe(false);
    }
  });
});

describe('setChecklistResultSchema', () => {
  test('a value exactly for value results', () => {
    expect(setChecklistResultSchema.parse({ op_id: ID, result: 'n_a' })).toEqual({
      op_id: ID,
      result: 'n_a',
    });
    expect(setChecklistResultSchema.parse({ op_id: ID, result: 'value', value: -2.5 })).toEqual({
      op_id: ID,
      result: 'value',
      value: -2.5,
    });
    const missing = setChecklistResultSchema.safeParse({ op_id: ID, result: 'value' });
    expect(missing.error?.issues[0]).toMatchObject({
      path: ['value'],
      message: 'is required for a value result',
    });
    const extra = setChecklistResultSchema.safeParse({ op_id: ID, result: 'ok', value: 1 });
    expect(extra.error?.issues[0]).toMatchObject({
      path: ['value'],
      message: 'is only allowed for a value result',
    });
    expect(setChecklistResultSchema.safeParse({ op_id: ID, result: 'good' }).success).toBe(false);
  });
});

describe('createWorkOrderSchema', () => {
  test('defaults; planning fields stay undefined when left out', () => {
    const parsed = createWorkOrderSchema.parse({ op_id: ID, site_id: ID, title: ' Leak ' });
    expect(parsed).toEqual({
      op_id: ID,
      site_id: ID,
      asset_id: null,
      category_id: null,
      kind: 'corrective',
      title: 'Leak',
      description: '',
      parent_wo_id: null,
    });
  });

  test('rejects bad dates, minutes, unknown fields and long text', () => {
    const base = { op_id: ID, site_id: ID, title: 'Leak' };
    for (const bad of [
      { due_on: '2026-13-01' },
      { estimated_minutes: 1.5 },
      { estimated_minutes: 60_001 },
      { status: 'open' },
      { title: 'x'.repeat(201) },
      { description: 'x'.repeat(4001) },
    ]) {
      expect(
        createWorkOrderSchema.safeParse({ ...base, ...bad }).success,
        JSON.stringify(bad),
      ).toBe(false);
    }
  });
});

describe('updateWorkOrderSchema', () => {
  test('needs a version and at least one field', () => {
    expect(updateWorkOrderSchema.safeParse({ version: 1 }).success).toBe(false);
    expect(updateWorkOrderSchema.safeParse({ title: 'x' }).success).toBe(false);
    expect(updateWorkOrderSchema.parse({ version: 1, assignee_id: null })).toEqual({
      version: 1,
      assignee_id: null,
    });
  });
});

describe('updateChecklistItemSchema', () => {
  test('needs at least one field', () => {
    expect(updateChecklistItemSchema.safeParse({}).success).toBe(false);
    expect(updateChecklistItemSchema.parse({ is_required: true })).toEqual({ is_required: true });
  });
});

describe('workOrderListQuerySchema', () => {
  test('statuses are comma-separated; defaults; unknown values refused', () => {
    expect(
      workOrderListQuerySchema.parse({ status: 'open, in_progress', assignee_id: 'me' }),
    ).toMatchObject({
      status: ['open', 'in_progress'],
      assignee_id: 'me',
      sort: 'priority',
      limit: 50,
      offset: 0,
    });
    for (const bad of [{ status: 'open,closed' }, { status: '' }, { assignee_id: 'you' }]) {
      expect(workOrderListQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
