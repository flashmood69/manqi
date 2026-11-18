import { describe, expect, test } from 'vitest';
import { newId } from '../ids.ts';
import { SYNC_PUSH_MAX_OPS, syncOpSchema, syncPushSchema } from './sync.ts';

const CREATED = '2026-11-18T08:30:00.000Z';
const USER = '019a8c7e-0000-7000-8000-0000000000e1';

function op(overrides: Record<string, unknown> = {}) {
  return {
    op_id: newId(),
    type: 'add_note',
    wo_id: newId(),
    payload: { body: 'Done.' },
    created_at: CREATED,
    ...overrides,
  };
}

describe('syncOpSchema', () => {
  test('a work-order op needs wo_id; create_request must not have one', () => {
    expect(syncOpSchema.safeParse(op()).success).toBe(true);
    expect(syncOpSchema.safeParse(op({ wo_id: null })).success).toBe(false);
    expect(syncOpSchema.safeParse(op({ type: 'create_request', wo_id: null })).success).toBe(true);
    const wrong = syncOpSchema.safeParse(op({ type: 'create_request' }));
    expect(wrong.success).toBe(false);
    expect(wrong.error?.issues[0]?.message).toBe('must be null for create_request');
  });

  test('payload defaults to an empty object; created_at needs a time zone', () => {
    const parsed = syncOpSchema.parse(op({ type: 'start', payload: undefined }));
    expect(parsed.payload).toEqual({});
    expect(syncOpSchema.safeParse(op({ created_at: '2026-11-18T08:30:00+01:00' })).success).toBe(
      true,
    );
    expect(syncOpSchema.safeParse(op({ created_at: '2026-11-18 08:30' })).success).toBe(false);
  });

  test('unknown types and fields are refused', () => {
    expect(syncOpSchema.safeParse(op({ type: 'verify' })).success).toBe(false);
    expect(syncOpSchema.safeParse(op({ extra: 1 })).success).toBe(false);
  });
});

describe('syncPushSchema', () => {
  test('one to SYNC_PUSH_MAX_OPS ops, each op_id once', () => {
    expect(syncPushSchema.safeParse({ user_id: USER, ops: [] }).success).toBe(false);
    expect(syncPushSchema.safeParse({ user_id: USER, ops: [op(), op()] }).success).toBe(true);
    const many = Array.from({ length: SYNC_PUSH_MAX_OPS + 1 }, () => op());
    expect(syncPushSchema.safeParse({ user_id: USER, ops: many }).success).toBe(false);
    const twice = op();
    const result = syncPushSchema.safeParse({ user_id: USER, ops: [twice, op(), twice] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({
      path: ['ops', 2, 'op_id'],
      message: 'appears twice',
    });
  });
});
