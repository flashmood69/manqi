import { describe, expect, test } from 'vitest';
import { SERIES_RANGES, seriesWindow, summarizeSeries } from './telemetry.ts';

describe('seriesWindow (B-93)', () => {
  const now = new Date('2026-11-20T12:34:56.789Z');
  const iso = (range: (typeof SERIES_RANGES)[number]) => {
    const w = seriesWindow(range, now);
    return [w.source, w.from.toISOString(), w.to.toISOString()];
  };

  test('24 h of raw readings per minute, 168 UTC hours, 90 UTC days', () => {
    expect(SERIES_RANGES).toEqual(['24h', '7d', '90d']);
    expect(iso('24h')).toEqual(['minute', '2026-11-19T12:34:56.789Z', '2026-11-20T12:34:56.789Z']);
    expect(iso('7d')).toEqual(['hour', '2026-11-13T13:00:00.000Z', '2026-11-20T12:34:56.789Z']);
    expect(iso('90d')).toEqual(['day', '2026-08-23T00:00:00.000Z', '2026-11-20T12:34:56.789Z']);
  });
});

describe('summarizeSeries', () => {
  test('nothing to summarize', () => {
    expect(summarizeSeries([])).toBeNull();
  });

  test('min and max over all points; the average weighted by counts', () => {
    expect(
      summarizeSeries([
        { at: 'a', min: 1, max: 3, avg: 2, count: 1 },
        { at: 'b', min: -1, max: 9, avg: 5, count: 3 },
      ]),
    ).toEqual({ min: -1, max: 9, avg: 4.25, count: 4 });
  });
});
