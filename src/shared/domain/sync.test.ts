import { describe, expect, test } from 'vitest';
import { offlineOccurredAt } from './sync.ts';

const NOW = new Date('2026-11-18T12:00:00.000Z');
const at = (iso: string) => new Date(iso);

describe('offlineOccurredAt', () => {
  test('the device time when it lies between the latest entry and now', () => {
    expect(
      offlineOccurredAt({
        clientAt: at('2026-11-18T08:30:00.000Z'),
        serverNow: NOW,
        latestAt: at('2026-11-18T08:00:00.000Z'),
      }),
    ).toEqual(at('2026-11-18T08:30:00.000Z'));
  });

  test('a work order without entries takes the device time', () => {
    expect(
      offlineOccurredAt({
        clientAt: at('2026-11-17T22:00:00.000Z'),
        serverNow: NOW,
        latestAt: null,
      }),
    ).toEqual(at('2026-11-17T22:00:00.000Z'));
  });

  test('a device clock ahead of the server is cut to the server time', () => {
    expect(
      offlineOccurredAt({
        clientAt: at('2026-11-18T13:00:00.000Z'),
        serverNow: NOW,
        latestAt: null,
      }),
    ).toEqual(NOW);
  });

  test('never before the latest entry: the timeline keeps the synced order', () => {
    expect(
      offlineOccurredAt({
        clientAt: at('2026-11-18T07:00:00.000Z'),
        serverNow: NOW,
        latestAt: at('2026-11-18T09:15:00.000Z'),
      }),
    ).toEqual(at('2026-11-18T09:15:00.000Z'));
  });

  test('an entry recorded after the server time (another clock) still caps at now', () => {
    expect(
      offlineOccurredAt({
        clientAt: at('2026-11-18T07:00:00.000Z'),
        serverNow: NOW,
        latestAt: at('2026-11-18T12:05:00.000Z'),
      }),
    ).toEqual(NOW);
  });

  test('returns a new Date, never one of its inputs', () => {
    const clientAt = at('2026-11-18T08:30:00.000Z');
    const result = offlineOccurredAt({ clientAt, serverNow: NOW, latestAt: null });
    expect(result).not.toBe(clientAt);
  });
});
