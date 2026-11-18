// The offline outbox (ARCHITECTURE §10, DECISIONS B-82): commands made on the device, kept in
// order until the server answers them, with the photos they attach. Queuing an op and its photo
// is one transaction, so a photo is never stored without its op or the other way round. The
// sync engine (engine.ts, B-83) pushes them and removes the answered ones; refused ones stay,
// marked, for "Needs attention".

import type { SyncOp } from '../../shared/schemas/sync.ts';
import {
  type OutboxEntry,
  type OutboxRejection,
  offlineDb,
  type PhotoRecord,
  type StoredPhoto,
} from './db.ts';
import { inQueueOrder, type OutboxSummary, opSize, summarizeOutbox } from './outbox-rules.ts';

/**
 * Queues `op` (and the photo it attaches) at `now`. Queuing the same `op_id` again changes
 * nothing: the outbox keeps the first. The photo is stored as bytes (PhotoRecord), read before
 * the transaction opens: awaiting anything else inside it would end it.
 */
export async function enqueueOp(op: SyncOp, now: Date, photo?: StoredPhoto): Promise<void> {
  const record: PhotoRecord | undefined = photo && {
    file_id: photo.file_id,
    type: photo.blob.type,
    data: await photo.blob.arrayBuffer(),
  };
  const db = await offlineDb();
  const tx = db.transaction(['outbox', 'photos'], 'readwrite');
  const outbox = tx.objectStore('outbox');
  if ((await outbox.index('op_id').getKey(op.op_id)) === undefined) {
    const entry: OutboxEntry = {
      op,
      photo_file_id: photo?.file_id ?? null,
      size_bytes: opSize(op, record?.data.byteLength ?? 0),
      queued_at: now.toISOString(),
    };
    await outbox.add(entry);
    if (record) await tx.objectStore('photos').put(record);
  }
  await tx.done;
}

/** Every queued op, oldest first. */
export async function listOutbox(): Promise<OutboxEntry[]> {
  const db = await offlineDb();
  return inQueueOrder(await db.getAll('outbox'));
}

/** Removes answered ops and the photos they carried. Unknown ids are ignored. */
export async function removeOps(opIds: readonly string[]): Promise<void> {
  const db = await offlineDb();
  const tx = db.transaction(['outbox', 'photos'], 'readwrite');
  const outbox = tx.objectStore('outbox');
  for (const opId of opIds) {
    const key = await outbox.index('op_id').getKey(opId);
    if (key === undefined) continue;
    const entry = await outbox.get(key);
    await outbox.delete(key);
    if (entry?.photo_file_id) await tx.objectStore('photos').delete(entry.photo_file_id);
  }
  await tx.done;
}

/**
 * Marks a queued op as refused by the server: it stays, with its photo, for the user to copy or
 * discard, and is neither pushed nor applied locally again (B-83).
 */
export async function markRejected(opId: string, rejection: OutboxRejection): Promise<void> {
  const db = await offlineDb();
  const tx = db.transaction('outbox', 'readwrite');
  const key = await tx.store.index('op_id').getKey(opId);
  const entry = key === undefined ? undefined : await tx.store.get(key);
  if (entry && !entry.rejected) await tx.store.put({ ...entry, rejected: rejection });
  await tx.done;
}

/** A queued photo's image, or null. */
export async function getPhoto(fileId: string): Promise<Blob | null> {
  const db = await offlineDb();
  const record = await db.get('photos', fileId);
  return record ? new Blob([record.data], { type: record.type }) : null;
}

/** Count, size and age of the outbox at `now` (for the pending count and warnings). */
export async function outboxSummary(now: Date): Promise<OutboxSummary> {
  const db = await offlineDb();
  return summarizeOutbox(await db.getAll('outbox'), now);
}
