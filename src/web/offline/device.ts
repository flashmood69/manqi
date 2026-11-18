// The device's offline data as a whole (ARCHITECTURE §10, DECISIONS B-86): who it belongs to,
// and wiping it at sign-out or when another user takes over the device.

import type { SessionUser } from '../../shared/schemas/auth.ts';
import { closeOfflineDb, OFFLINE_DB_NAME, offlineDb } from './db.ts';
import type { StoredDevice } from './device-rules.ts';
import { stopSync } from './engine.ts';

export type DeviceState = StoredDevice & { owner: SessionUser | null };

/** The stored user, when the package was pulled, and the unsent changes. */
export async function readDevice(): Promise<DeviceState> {
  const db = await offlineDb();
  const meta = await db.get('meta', 'package');
  const outbox = await db.getAll('outbox');
  const rejected = outbox.filter((e) => e.rejected !== undefined).length;
  return {
    owner: meta?.user ?? null,
    owner_id: meta?.user.id ?? null,
    pulled_at: meta?.pulled_at ?? null,
    pending: outbox.length - rejected,
    rejected,
  };
}

/**
 * Removes everything ManQI keeps in IndexedDB on this device — the work package, the outbox
 * and its photos — after stopping the sync engine. Other tabs close their connection when asked
 * (db.ts), so the deletion is not blocked by them.
 */
export async function wipeDevice(): Promise<void> {
  stopSync();
  await closeOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(OFFLINE_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
  // The screens are not told: they are left (sign-out) or not shown yet (a session starting);
  // reading the store now would only create it again, empty.
}
