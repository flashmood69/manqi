// Sensor history windows (PRD IOT-06, IOT-07; DECISIONS B-92, B-93): which data a chart range
// reads, and from when to when. Pure: `now` is passed in.

export const SERIES_RANGES = ['24h', '7d', '90d'] as const;
export type SeriesRange = (typeof SERIES_RANGES)[number];

export type SeriesWindow = {
  /** Raw readings grouped per minute, or the hourly or daily rollups (UTC, B-92). */
  source: 'minute' | 'hour' | 'day';
  /** Inclusive start; for rollups, the start of the first bucket. */
  from: Date;
  to: Date;
};

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/**
 * 24 h: the last 24 hours of raw readings; 7 d: the last 168 UTC hours including the current
 * one; 90 d: the last 90 UTC days including today.
 */
export function seriesWindow(range: SeriesRange, now: Date): SeriesWindow {
  const t = now.getTime();
  switch (range) {
    case '24h':
      return { source: 'minute', from: new Date(t - 24 * HOUR_MS), to: now };
    case '7d':
      return {
        source: 'hour',
        from: new Date(Math.floor(t / HOUR_MS) * HOUR_MS - 167 * HOUR_MS),
        to: now,
      };
    case '90d':
      return {
        source: 'day',
        from: new Date(Math.floor(t / DAY_MS) * DAY_MS - 89 * DAY_MS),
        to: now,
      };
  }
}

export type SeriesPoint = { at: string; min: number; max: number; avg: number; count: number };

/** Min, average and max over the points (weighted by their counts), for the text summary. */
export function summarizeSeries(
  points: readonly SeriesPoint[],
): { min: number; max: number; avg: number; count: number } | null {
  if (points.length === 0) return null;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let sum = 0;
  let count = 0;
  for (const p of points) {
    min = Math.min(min, p.min);
    max = Math.max(max, p.max);
    sum += p.avg * p.count;
    count += p.count;
  }
  return { min, max, avg: sum / count, count };
}
