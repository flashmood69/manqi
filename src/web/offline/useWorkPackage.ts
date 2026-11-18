// The technician screens' data (ARCHITECTURE §10, DECISIONS B-82): always read from the offline
// store. Each fetch first tries a pull (which replaces the stored package), then reads the
// store, so the screens look the same online and offline. Any successful or failed save
// invalidates OFFLINE_KEY (Providers.tsx), which pulls again; the sync engine (next M11 task)
// adds the other pull triggers.

import { useQuery } from '@tanstack/react-query';
import { useSession } from '../session.tsx';
import { pullWorkPackage } from './pull.ts';
import { readWorkPackage, type WorkPackage } from './snapshot.ts';

export const OFFLINE_KEY = ['offline'] as const;

export type WorkPackageState = {
  /** The stored package; null when none was pulled for this user on this device. */
  pkg: WorkPackage | null;
  /** The last pull failed (offline, or the server refused): the store may be old. */
  pullFailed: boolean;
};

export function useWorkPackage() {
  const { user } = useSession();
  return useQuery({
    queryKey: [...OFFLINE_KEY, 'package', user.id],
    queryFn: async (): Promise<WorkPackageState> => {
      let pullFailed = false;
      try {
        await pullWorkPackage();
      } catch {
        pullFailed = true;
      }
      return { pkg: await readWorkPackage(user.id), pullFailed };
    },
    // IndexedDB answers without a network; TanStack Query would pause the query offline.
    networkMode: 'always',
  });
}
