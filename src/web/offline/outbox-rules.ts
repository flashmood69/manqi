// Pure rules of the offline outbox (ARCHITECTURE §10, DECISIONS B-82): sizes, order and the
// "too large / too old" warning thresholds. No I/O; time is passed in. 100% covered.

import type { SyncOp } from '../../shared/schemas/sync.ts';

/** §10: warn when the outbox holds more than 200 MB … */
export const OUTBOX_WARN_BYTES = 200 * 1024 * 1024;
/** … or an op older than 24 hours. */
export const OUTBOX_WARN_AGE_MS = 24 * 60 * 60 * 1000;

/** Bytes an op takes in the outbox: its JSON (as UTF-8) plus its photo, if any. */
export function opSize(op: SyncOp, photoBytes = 0): number {
  return new TextEncoder().encode(JSON.stringify(op)).length + photoBytes;
}

/** Entries in the order they were queued (`seq`), the order a push must keep. */
export function inQueueOrder<T extends { seq?: number }>(entries: readonly T[]): T[] {
  const seq = (entry: T) => entry.seq ?? 0;
  return [...entries].sort((a, b) => seq(a) - seq(b));
}

export type OutboxSummary = {
  /** Ops waiting to be pushed. */
  count: number;
  /** Ops the server refused, waiting for the user ("Needs attention"). */
  rejected: number;
  /** Bytes of every entry, refused ones included: they take room on the device too. */
  bytes: number;
  /** When the oldest op still waiting to be pushed was queued (ISO); null when none. */
  oldest_at: string | null;
  too_large: boolean;
  too_old: boolean;
};

/** Count, size and age of the outbox, with the §10 warnings, at `now`. */
export function summarizeOutbox(
  entries: readonly { size_bytes: number; queued_at: string; rejected?: unknown }[],
  now: Date,
): OutboxSummary {
  let bytes = 0;
  let pending = 0;
  let oldest: string | null = null;
  for (const entry of entries) {
    bytes += entry.size_bytes;
    if (entry.rejected !== undefined) continue;
    pending += 1;
    if (oldest === null || entry.queued_at < oldest) oldest = entry.queued_at;
  }
  return {
    count: pending,
    rejected: entries.length - pending,
    bytes,
    oldest_at: oldest,
    too_large: bytes > OUTBOX_WARN_BYTES,
    too_old: oldest !== null && now.getTime() - Date.parse(oldest) > OUTBOX_WARN_AGE_MS,
  };
}
