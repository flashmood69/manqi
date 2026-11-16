import { describe, expect, test } from 'vitest';
import {
  attachPhotoSchema,
  createWorkOrderSchema,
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
