import { describe, expect, test } from 'vitest';
import type { SyncOp } from '../../shared/schemas/sync.ts';
import {
  inQueueOrder,
  OUTBOX_WARN_AGE_MS,
  OUTBOX_WARN_BYTES,
  opSize,
  summarizeOutbox,
} from './outbox-rules.ts';

const NOW = new Date('2026-11-18T12:00:00.000Z');
const OP: SyncOp = {
  op_id: '019a8c7e-0000-7000-8000-000000000001',
  type: 'add_note',
  wo_id: '019a8c7e-0000-7000-8000-0000000000d1',
  payload: { body: 'Seal – replaced' },
  created_at: NOW.toISOString(),
};

describe('opSize', () => {
  test('the op as UTF-8 JSON plus its photo', () => {
    const json = new TextEncoder().encode(JSON.stringify(OP)).length;
    // The en dash takes three bytes, not one character.
    expect(json).toBeGreaterThan(JSON.stringify(OP).length);
    expect(opSize(OP)).toBe(json);
    expect(opSize(OP, 5000)).toBe(json + 5000);
  });
});

describe('inQueueOrder', () => {
  test('sorts by seq without changing the input; entries not stored yet come first', () => {
    const entries = [{ seq: 3 }, { seq: 1 }, {}, { seq: 2 }];
    expect(inQueueOrder(entries)).toEqual([{}, { seq: 1 }, { seq: 2 }, { seq: 3 }]);
    expect(entries[0]).toEqual({ seq: 3 });
  });
});

describe('summarizeOutbox', () => {
  const at = (msAgo: number) => new Date(NOW.getTime() - msAgo).toISOString();

  test('an empty outbox', () => {
    expect(summarizeOutbox([], NOW)).toEqual({
      count: 0,
      rejected: 0,
      bytes: 0,
      oldest_at: null,
      too_large: false,
      too_old: false,
    });
  });

  test('sums sizes and finds the oldest op', () => {
    expect(
      summarizeOutbox(
        [
          { size_bytes: 10, queued_at: at(1000) },
          { size_bytes: 20, queued_at: at(5000) },
          { size_bytes: 30, queued_at: at(2000) },
        ],
        NOW,
      ),
    ).toEqual({
      count: 3,
      rejected: 0,
      bytes: 60,
      oldest_at: at(5000),
      too_large: false,
      too_old: false,
    });
  });

  test('refused ops count apart: their bytes count, their age does not', () => {
    expect(
      summarizeOutbox(
        [
          { size_bytes: 10, queued_at: at(OUTBOX_WARN_AGE_MS * 2), rejected: { error: {} } },
          { size_bytes: 20, queued_at: at(1000) },
        ],
        NOW,
      ),
    ).toEqual({
      count: 1,
      rejected: 1,
      bytes: 30,
      oldest_at: at(1000),
      too_large: false,
      too_old: false,
    });
    expect(summarizeOutbox([{ size_bytes: 1, queued_at: at(0), rejected: {} }], NOW)).toMatchObject(
      { count: 0, rejected: 1, oldest_at: null, too_old: false },
    );
  });

  test('warns above 200 MB and above 24 hours, not at the limits', () => {
    const atLimit = summarizeOutbox(
      [{ size_bytes: OUTBOX_WARN_BYTES, queued_at: at(OUTBOX_WARN_AGE_MS) }],
      NOW,
    );
    expect(atLimit).toMatchObject({ too_large: false, too_old: false });
    const over = summarizeOutbox(
      [{ size_bytes: OUTBOX_WARN_BYTES + 1, queued_at: at(OUTBOX_WARN_AGE_MS + 1) }],
      NOW,
    );
    expect(over).toMatchObject({ too_large: true, too_old: true });
  });
});
