// The outbox for the sync screens (DECISIONS B-85): every entry with the summary behind the
// pending count and the warnings. Read under OFFLINE_KEY, so every store change refreshes it.

import { useQuery } from '@tanstack/react-query';
import type { OutboxEntry } from './db.ts';
import { notifyStoreChanged } from './engine.ts';
import { listOutbox, removeOps } from './outbox.ts';
import { type OutboxSummary, summarizeOutbox } from './outbox-rules.ts';
import { OFFLINE_KEY } from './useWorkPackage.ts';

export type OutboxState = {
  entries: OutboxEntry[];
  /** The refused entries ("Needs attention"), oldest first. */
  rejected: OutboxEntry[];
  summary: OutboxSummary;
};

/** `enabled`: false for users the sync engine does not run for (no store to read). */
export function useOutbox(enabled = true) {
  return useQuery({
    enabled,
    queryKey: [...OFFLINE_KEY, 'outbox'],
    queryFn: async (): Promise<OutboxState> => {
      const entries = await listOutbox();
      return {
        entries,
        rejected: entries.filter((e) => e.rejected !== undefined),
        summary: summarizeOutbox(entries, new Date()),
      };
    },
    networkMode: 'always',
  });
}

/**
 * Removes a change from this device for good, with its photo (the user confirmed). The server is
 * not told: it already refused the change, and its record of that stays (B-85).
 */
export async function discardOp(opId: string): Promise<void> {
  await removeOps([opId]);
  notifyStoreChanged();
}
