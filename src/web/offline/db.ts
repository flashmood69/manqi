// The offline store (ARCHITECTURE §10, DECISIONS A-13, B-06, B-82): one IndexedDB database
// `manqi`, opened with `idb`. The snapshot tables hold the last work package of GET /sync/pull
// and are replaced as a whole; `meta` holds the rest of the package (user, sites, settings,
// times). `outbox` keeps offline commands in the order they were made, `photos` the images
// they attach. Snapshot replacement never touches the outbox or the photos.

import { type DBSchema, type IDBPDatabase, openDB } from 'idb';
import type { AssetPart, Part, StockMovement } from '../../shared/schemas/inventory.ts';
import type { Lookup } from '../../shared/schemas/lookups.ts';
import type { SyncAsset, SyncOp, SyncOpError, SyncPull } from '../../shared/schemas/sync.ts';
import type {
  ChecklistItem,
  WoEvent,
  WorkOrder,
  WorkOrderListItem,
} from '../../shared/schemas/work-orders.ts';

/** The package fields that are not tables, with when it was stored. */
export type PackageMeta = Pick<SyncPull, 'server_time' | 'user' | 'sites' | 'settings'> & {
  pulled_at: string;
  /** The work orders in the server's order (most urgent first). */
  work_order_ids: string[];
};

/** An offline command waiting to be pushed; `seq` keeps the order it was made in. */
export type OutboxEntry = {
  seq?: number;
  op: SyncOp;
  /** The photo an `attach_photo` op attaches, kept in `photos` until it is uploaded. */
  photo_file_id: string | null;
  /** Bytes of the op and its photo (for the outbox size warning). */
  size_bytes: number;
  /** When it was queued (ISO). */
  queued_at: string;
  /**
   * Set when the server refused the op (or its photo): it is no longer pushed or applied
   * locally and waits in "Needs attention" until the user copies or discards it (B-83).
   */
  rejected?: OutboxRejection;
};

export type OutboxRejection = {
  error: SyncOpError;
  /** The work order as the server has it now; null when there is none or it is not visible. */
  work_order: WorkOrder | null;
  /** When the device learned of it (ISO). */
  at: string;
};

/** A photo to queue with its op. */
export type StoredPhoto = { file_id: string; blob: Blob };

/**
 * A queued photo as stored: its bytes and MIME type rather than a Blob, because WebKit (Safari,
 * every iPhone browser) cannot store a Blob in IndexedDB.
 */
export type PhotoRecord = { file_id: string; type: string; data: ArrayBuffer };

export type AssetPartRow = AssetPart & { asset_id: string };

export interface OfflineSchema extends DBSchema {
  meta: { key: 'package'; value: PackageMeta };
  work_orders: { key: string; value: WorkOrderListItem };
  checklist_items: { key: string; value: ChecklistItem; indexes: { wo_id: string } };
  events: { key: string; value: WoEvent; indexes: { wo_id: string } };
  part_movements: { key: string; value: StockMovement; indexes: { wo_id: string } };
  assets: { key: string; value: SyncAsset };
  asset_parts: { key: [string, string]; value: AssetPartRow; indexes: { asset_id: string } };
  parts: { key: string; value: Part };
  lookups: { key: string; value: Lookup };
  outbox: { key: number; value: OutboxEntry; indexes: { op_id: string } };
  photos: { key: string; value: PhotoRecord };
}

/** The tables replaced by a pull, in one transaction with `meta`. */
export const SNAPSHOT_TABLES = [
  'work_orders',
  'checklist_items',
  'events',
  'part_movements',
  'assets',
  'asset_parts',
  'parts',
  'lookups',
] as const;

export const OFFLINE_DB_NAME = 'manqi';
const VERSION = 1;

let opening: Promise<IDBPDatabase<OfflineSchema>> | null = null;

/** The open database (opened once per page). */
export function offlineDb(): Promise<IDBPDatabase<OfflineSchema>> {
  opening ??= openDB<OfflineSchema>(OFFLINE_DB_NAME, VERSION, {
    upgrade(db) {
      db.createObjectStore('meta');
      db.createObjectStore('work_orders', { keyPath: 'id' });
      db.createObjectStore('checklist_items', { keyPath: 'id' }).createIndex('wo_id', 'wo_id');
      db.createObjectStore('events', { keyPath: 'id' }).createIndex('wo_id', 'wo_id');
      db.createObjectStore('part_movements', { keyPath: 'id' }).createIndex('wo_id', 'wo_id');
      db.createObjectStore('assets', { keyPath: 'id' });
      db.createObjectStore('asset_parts', { keyPath: ['asset_id', 'part_id'] }).createIndex(
        'asset_id',
        'asset_id',
      );
      db.createObjectStore('parts', { keyPath: 'id' });
      db.createObjectStore('lookups', { keyPath: 'id' });
      db.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true }).createIndex(
        'op_id',
        'op.op_id',
        { unique: true },
      );
      db.createObjectStore('photos', { keyPath: 'file_id' });
    },
    // Another tab wipes the device (sign-out, user switch): let go, so its deletion goes through.
    blocking() {
      void closeOfflineDb();
    },
  });
  return opening;
}

/** Closes the database, so the next call opens it again (tests; the logout wipe of a later task). */
export async function closeOfflineDb(): Promise<void> {
  const db = opening;
  opening = null;
  if (db) (await db).close();
}
