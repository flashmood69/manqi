import { describe, expect, test } from 'vitest';
import {
  deviceDecision,
  mayPushFor,
  OFFLINE_START_MAX_AGE_MS,
  offlineStartAllowed,
  type StoredDevice,
} from './device-rules.ts';

const ME = 'me';
const NOW = new Date('2026-11-18T12:00:00.000Z');

function stored(overrides: Partial<StoredDevice> = {}): StoredDevice {
  return { owner_id: ME, pulled_at: NOW.toISOString(), pending: 0, rejected: 0, ...overrides };
}

describe('deviceDecision', () => {
  test('the user’s own store, or an empty one, is kept', () => {
    expect(deviceDecision(stored({ pending: 3 }), ME)).toBe('keep');
    expect(deviceDecision(stored({ owner_id: null, pulled_at: null }), ME)).toBe('keep');
  });

  test('another user’s store: wiped silently when nothing is unsent, else the user decides', () => {
    expect(deviceDecision(stored(), 'other')).toBe('wipe');
    expect(deviceDecision(stored({ pending: 1 }), 'other')).toBe('ask');
    expect(deviceDecision(stored({ rejected: 1 }), 'other')).toBe('ask');
    // Unsent changes without a known owner are never taken over silently.
    expect(deviceDecision(stored({ owner_id: null, pending: 1 }), 'other')).toBe('ask');
  });
});

describe('mayPushFor', () => {
  test('only the owner’s changes are sent; an empty outbox belongs to nobody', () => {
    expect(mayPushFor(stored({ pending: 2 }), ME)).toBe(true);
    expect(mayPushFor(stored({ pending: 2 }), 'other')).toBe(false);
    expect(mayPushFor(stored({ owner_id: null, rejected: 1 }), ME)).toBe(false);
    expect(mayPushFor(stored({ owner_id: 'other' }), ME)).toBe(true);
  });
});

describe('offlineStartAllowed', () => {
  const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

  test('a package pulled within the longest session', () => {
    expect(offlineStartAllowed(stored({ pulled_at: ago(0) }), NOW)).toBe(true);
    expect(offlineStartAllowed(stored({ pulled_at: ago(OFFLINE_START_MAX_AGE_MS) }), NOW)).toBe(
      true,
    );
  });

  test('not when older, from the future, or nothing is stored', () => {
    expect(offlineStartAllowed(stored({ pulled_at: ago(OFFLINE_START_MAX_AGE_MS + 1) }), NOW)).toBe(
      false,
    );
    expect(offlineStartAllowed(stored({ pulled_at: ago(-60_000) }), NOW)).toBe(false);
    expect(offlineStartAllowed(stored({ pulled_at: null }), NOW)).toBe(false);
    expect(offlineStartAllowed(stored({ owner_id: null }), NOW)).toBe(false);
  });
});
