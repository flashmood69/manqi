// The work package on the device (ARCHITECTURE §10): replaced as a whole by each pull, read by
// the technician screens online and offline. A package stored for another user counts as none.

import type { SyncPull } from '../../shared/schemas/sync.ts';
import { offlineDb, SNAPSHOT_TABLES } from './db.ts';

/** The stores a package is written to and read from. */
const PACKAGE_STORES = [...SNAPSHOT_TABLES, 'meta'] as const;

/** The stored package with when it was pulled. */
export type WorkPackage = SyncPull & { pulled_at: string };

/** Replaces the snapshot tables and `meta` in one transaction; outbox and photos stay. */
export async function replaceSnapshot(pkg: SyncPull, pulledAt: Date): Promise<void> {
  const db = await offlineDb();
  const tx = db.transaction(PACKAGE_STORES, 'readwrite');
  const writes: Promise<unknown>[] = SNAPSHOT_TABLES.map((name) => tx.objectStore(name).clear());
  for (const row of pkg.work_orders) writes.push(tx.objectStore('work_orders').put(row));
  for (const row of pkg.checklist_items) writes.push(tx.objectStore('checklist_items').put(row));
  for (const row of pkg.events) writes.push(tx.objectStore('events').put(row));
  for (const row of pkg.part_movements) writes.push(tx.objectStore('part_movements').put(row));
  for (const row of pkg.assets) writes.push(tx.objectStore('assets').put(row));
  for (const row of pkg.asset_parts) writes.push(tx.objectStore('asset_parts').put(row));
  for (const row of pkg.parts) writes.push(tx.objectStore('parts').put(row));
  for (const row of pkg.lookups) writes.push(tx.objectStore('lookups').put(row));
  writes.push(
    tx.objectStore('meta').put(
      {
        server_time: pkg.server_time,
        user: pkg.user,
        sites: pkg.sites,
        settings: pkg.settings,
        pulled_at: pulledAt.toISOString(),
        work_order_ids: pkg.work_orders.map((wo) => wo.id),
      },
      'package',
    ),
  );
  await Promise.all([...writes, tx.done]);
}

/** The stored package of `userId`, or null when there is none for them. */
export async function readWorkPackage(userId: string): Promise<WorkPackage | null> {
  const db = await offlineDb();
  const tx = db.transaction(PACKAGE_STORES, 'readonly');
  const meta = await tx.objectStore('meta').get('package');
  if (!meta || meta.user.id !== userId) {
    await tx.done;
    return null;
  }
  const [workOrders, checklist, events, movements, assets, assetParts, parts, lookups] =
    await Promise.all([
      tx.objectStore('work_orders').getAll(),
      tx.objectStore('checklist_items').getAll(),
      tx.objectStore('events').getAll(),
      tx.objectStore('part_movements').getAll(),
      tx.objectStore('assets').getAll(),
      tx.objectStore('asset_parts').getAll(),
      tx.objectStore('parts').getAll(),
      tx.objectStore('lookups').getAll(),
    ]);
  await tx.done;
  const { work_order_ids, ...rest } = meta;
  const rank = new Map(work_order_ids.map((id, i) => [id, i]));
  return {
    ...rest,
    // Stores return rows by key; screens expect the server's order.
    // Every stored work order is in `work_order_ids` (written together).
    work_orders: workOrders.sort((a, b) => (rank.get(a.id) as number) - (rank.get(b.id) as number)),
    checklist_items: checklist.sort((a, b) => a.sort_order - b.sort_order || cmp(a.id, b.id)),
    events: events.sort((a, b) => cmp(a.occurred_at, b.occurred_at) || cmp(a.id, b.id)),
    part_movements: movements.sort((a, b) => cmp(a.occurred_at, b.occurred_at) || cmp(a.id, b.id)),
    assets,
    asset_parts: assetParts.sort((a, b) => cmp(a.code, b.code)),
    parts: parts.sort((a, b) => cmp(a.code, b.code)),
    lookups: lookups.sort(
      (a, b) => cmp(a.category, b.category) || a.sort_order - b.sort_order || cmp(a.code, b.code),
    ),
  };
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
