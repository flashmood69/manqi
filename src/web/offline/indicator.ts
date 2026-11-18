// What the sync indicator in the app shell shows (DECISIONS B-85). Pure.

import type { SyncStatus } from './engine.ts';
import type { OutboxSummary } from './outbox-rules.ts';

export type IndicatorState = {
  kind: 'attention' | 'offline' | 'syncing' | 'waiting' | 'synced';
  /** Changes needing attention (attention) or waiting to be sent (the others). */
  count: number;
  /** The outbox is too large or too old (§10): shown in the warning style. */
  warning: boolean;
};

/** Most urgent first: refused changes, then no connection, then work in progress. */
export function indicatorState(
  status: Pick<SyncStatus, 'online' | 'syncing' | 'signed_out'>,
  summary: Pick<OutboxSummary, 'count' | 'rejected' | 'too_large' | 'too_old'>,
): IndicatorState {
  const warning = summary.too_large || summary.too_old;
  if (summary.rejected > 0) return { kind: 'attention', count: summary.rejected, warning: true };
  if (!status.online || status.signed_out) {
    return { kind: 'offline', count: summary.count, warning };
  }
  if (status.syncing) return { kind: 'syncing', count: summary.count, warning };
  if (summary.count > 0) return { kind: 'waiting', count: summary.count, warning };
  return { kind: 'synced', count: 0, warning };
}
