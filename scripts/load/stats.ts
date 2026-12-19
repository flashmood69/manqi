// Latency samples and percentiles for the load test (DECISIONS B-104 point 1): every sample is
// kept and sorted, so percentiles are exact (a run has tens of thousands of samples).

/** What a measured endpoint is judged against (B-104 points 3–4). */
export type Target = 'list' | 'report' | 'page' | 'write' | 'export' | 'ingest';

export const TARGET_MS: Record<Target, number | null> = {
  list: 300,
  report: 1000,
  page: 1000,
  write: null,
  export: null,
  ingest: null,
};

export type Series = {
  target: Target;
  ms: number[];
  errors: number;
  codes: Record<string, number>;
};

export type Stats = {
  /** Samples before this instant (warm-up) are dropped. */
  measureFrom: number;
  series: Map<string, Series>;
};

export function createStats(): Stats {
  return { measureFrom: Number.POSITIVE_INFINITY, series: new Map() };
}

export function record(
  stats: Stats,
  name: string,
  target: Target,
  startedAt: number,
  ms: number,
  error: string | null,
): void {
  if (startedAt < stats.measureFrom) return;
  let s = stats.series.get(name);
  if (!s) {
    s = { target, ms: [], errors: 0, codes: {} };
    stats.series.set(name, s);
  }
  if (error === null) s.ms.push(ms);
  else {
    s.errors += 1;
    s.codes[error] = (s.codes[error] ?? 0) + 1;
  }
}

/** The nearest-rank percentile of sorted values. */
export function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))] ?? null;
}

export type SeriesSummary = {
  name: string;
  target: Target;
  target_ms: number | null;
  count: number;
  errors: number;
  codes: Record<string, number>;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  max: number | null;
  /** Null when not judged (no target, or the phase is for information only). */
  pass: boolean | null;
};

export function summarize(stats: Stats, judged: boolean): SeriesSummary[] {
  return [...stats.series.entries()]
    .map(([name, s]) => {
      const sorted = [...s.ms].sort((a, b) => a - b);
      const p95 = percentile(sorted, 95);
      const targetMs = TARGET_MS[s.target];
      return {
        name,
        target: s.target,
        target_ms: targetMs,
        count: sorted.length,
        errors: s.errors,
        codes: s.codes,
        p50: percentile(sorted, 50),
        p95,
        p99: percentile(sorted, 99),
        max: sorted.at(-1) ?? null,
        pass: judged && targetMs !== null && p95 !== null ? p95 < targetMs && s.errors === 0 : null,
      };
    })
    .sort((a, b) => a.target.localeCompare(b.target) || a.name.localeCompare(b.name));
}
