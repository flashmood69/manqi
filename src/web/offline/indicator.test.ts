import { describe, expect, test } from 'vitest';
import { indicatorState } from './indicator.ts';

const ONLINE = { online: true, syncing: false, signed_out: false };
const EMPTY = { count: 0, rejected: 0, too_large: false, too_old: false };

describe('indicatorState', () => {
  test('everything saved', () => {
    expect(indicatorState(ONLINE, EMPTY)).toEqual({ kind: 'synced', count: 0, warning: false });
  });

  test('waiting, syncing and offline show the waiting count', () => {
    const waiting = { ...EMPTY, count: 3 };
    expect(indicatorState(ONLINE, waiting)).toEqual({ kind: 'waiting', count: 3, warning: false });
    expect(indicatorState({ ...ONLINE, syncing: true }, waiting).kind).toBe('syncing');
    expect(indicatorState({ ...ONLINE, online: false, syncing: true }, waiting)).toEqual({
      kind: 'offline',
      count: 3,
      warning: false,
    });
    expect(indicatorState({ ...ONLINE, signed_out: true }, EMPTY).kind).toBe('offline');
  });

  test('refused changes come first, always as a warning', () => {
    expect(
      indicatorState({ ...ONLINE, online: false }, { ...EMPTY, count: 2, rejected: 1 }),
    ).toEqual({ kind: 'attention', count: 1, warning: true });
  });

  test('a too large or too old outbox is a warning', () => {
    expect(indicatorState(ONLINE, { ...EMPTY, count: 1, too_old: true }).warning).toBe(true);
    expect(indicatorState(ONLINE, { ...EMPTY, too_large: true }).warning).toBe(true);
  });
});
