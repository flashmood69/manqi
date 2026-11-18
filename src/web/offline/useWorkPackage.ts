// The technician screens' data (ARCHITECTURE §10, DECISIONS B-82, B-83): always read from the
// offline store, online or not — the stored snapshot with the ops still in the outbox applied
// on top (overlay.ts). Pulls are the engine's job (engine.ts); whenever it or a queued change
// alters the store, OFFLINE_KEY is invalidated (session.tsx) and the screens read it again.

import { useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { useSession } from '../session.tsx';
import { getSyncStatus, type SyncStatus, subscribeSyncStatus } from './engine.ts';
import { listOutbox } from './outbox.ts';
import { type LocalPackage, overlay } from './overlay.ts';
import { readWorkPackage } from './snapshot.ts';

export const OFFLINE_KEY = ['offline'] as const;

export type WorkPackageState = {
  /** The package with pending changes applied; null when none is stored for this user. */
  pkg: LocalPackage | null;
};

export function useWorkPackage() {
  const { user } = useSession();
  return useQuery({
    queryKey: [...OFFLINE_KEY, 'package', user.id],
    queryFn: async (): Promise<WorkPackageState> => {
      const stored = await readWorkPackage(user.id);
      if (stored === null) return { pkg: null };
      return { pkg: overlay(stored, await listOutbox(), user) };
    },
    // IndexedDB answers without a network; TanStack Query would pause the query offline.
    networkMode: 'always',
  });
}

/** The sync engine's state, re-rendering on change. */
export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(subscribeSyncStatus, getSyncStatus);
}
