// The sync engine (ARCHITECTURE §10, DECISIONS B-83): one loop per signed-in user that may work
// offline (`sync.use`). Each cycle pushes the outbox, then pulls the work package; cycles never
// overlap, so a pull can never hide an op that was just pushed.
//
// - Push: pending ops in queue order, up to 100 at a time. An op's photo is uploaded first
//   (`PUT /files/:id`, safe to repeat); if an upload cannot be done now, only the ops before it
//   are pushed, so the order holds. `applied` and `duplicate` leave the outbox; `rejected` stay,
//   marked, for "Needs attention".
// - When: at start, when an op is queued, when the browser is back online, every 5 minutes,
//   on work-order events (live-events.ts) and after saves (Providers.tsx).
// - Failures (no network, 5xx, a push the server stopped part-way) retry after 5 s, doubling to
//   5 minutes; success or coming back online resets the wait. `401` stops the engine.

import { SYNC_PUSH_MAX_OPS, type SyncPushResponse } from '../../shared/schemas/sync.ts';
import { ApiError, api, uploadFile } from '../lib/api.ts';
import type { OutboxEntry, OutboxRejection } from './db.ts';
import { readDevice } from './device.ts';
import { mayPushFor } from './device-rules.ts';
import { getPhoto, listOutbox, markRejected, removeOps } from './outbox.ts';
import { pullWorkPackage } from './pull.ts';

export const PULL_INTERVAL_MS = 5 * 60 * 1000;
export const RETRY_FIRST_MS = 5 * 1000;
export const RETRY_MAX_MS = 5 * 60 * 1000;

export type SyncStatus = {
  /** The engine runs for the signed-in user. */
  running: boolean;
  /** The browser says it is online. */
  online: boolean;
  /** A cycle is in progress. */
  syncing: boolean;
  /** At least one cycle finished (or found the browser offline) since start. */
  settled: boolean;
  /** The last cycle failed; the next try is at `retry_at` (ms since epoch). */
  failures: number;
  retry_at: number | null;
  /** The server answered 401: the user must sign in again. */
  signed_out: boolean;
  /** When the last cycle succeeded in this session (ISO); null before. */
  last_synced_at: string | null;
  /** The outbox holds another user's changes: nothing is sent or pulled (B-86). */
  foreign_outbox: boolean;
};

const IDLE: SyncStatus = {
  running: false,
  online: true,
  syncing: false,
  settled: false,
  failures: 0,
  retry_at: null,
  signed_out: false,
  last_synced_at: null,
  foreign_outbox: false,
};

let status: SyncStatus = IDLE;
const statusListeners = new Set<() => void>();
const storeListeners = new Set<() => void>();

/** The running engine's session: whose changes it may send (B-86). */
let session: { userId: string } | null = null;
let busy = false;
/** The cycle in progress, for whenIdle(). */
let current: Promise<void> = Promise.resolve();
let again = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let pullTimer: ReturnType<typeof setInterval> | null = null;

function setStatus(patch: Partial<SyncStatus>): void {
  status = { ...status, ...patch };
  for (const listener of statusListeners) listener();
}

/** The engine's state (for useSyncExternalStore). */
export function getSyncStatus(): SyncStatus {
  return status;
}

export function subscribeSyncStatus(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

/** Called whenever the stored package or the outbox changed (the screens read them again). */
export function onStoreChange(listener: () => void): () => void {
  storeListeners.add(listener);
  return () => storeListeners.delete(listener);
}

export function notifyStoreChanged(): void {
  for (const listener of storeListeners) listener();
}

function isOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

function onOnline(): void {
  setStatus({ online: true });
  syncNow();
}

/** "Sync now": forgets the wait of a failed cycle and runs a cycle at once. */
export function syncNow(): void {
  clearRetry();
  setStatus({ failures: 0, retry_at: null });
  requestSync();
}

function onOffline(): void {
  setStatus({ online: false });
}

function clearRetry(): void {
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = null;
}

/** Starts the engine for the signed-in user; returns the function that stops it. */
export function startSync(userId: string): () => void {
  stopSync();
  const mine = { userId };
  session = mine;
  setStatus({ ...IDLE, running: true, online: isOnline() });
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
  }
  pullTimer = setInterval(requestSync, PULL_INTERVAL_MS);
  requestSync();
  return () => {
    if (session === mine) stopSync();
  };
}

export function stopSync(): void {
  session = null;
  again = false;
  clearRetry();
  if (pullTimer !== null) clearInterval(pullTimer);
  pullTimer = null;
  if (typeof window !== 'undefined') {
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
  }
  if (status.running) setStatus({ ...IDLE, online: isOnline() });
}

/** Asks for a cycle (push, then pull) now, or right after the one in progress. */
export function requestSync(): void {
  if (session === null || status.signed_out) return;
  if (busy) {
    again = true;
    return;
  }
  current = cycle(session);
}

/** Resolves when no cycle is running (tests; nothing in the app waits for a cycle). */
export async function whenIdle(): Promise<void> {
  while (busy) await current;
}

async function cycle(mine: { userId: string }): Promise<void> {
  busy = true;
  setStatus({ syncing: true });
  try {
    do {
      again = false;
      if (!isOnline()) {
        setStatus({ online: false });
        break;
      }
      // Never send (or pull over) another user's unsent changes with this session (B-86).
      if (!mayPushFor(await readDevice(), mine.userId)) {
        setStatus({ foreign_outbox: true });
        break;
      }
      await pushPending(mine);
      if (session !== mine) return;
      await pullWorkPackage();
      if (session !== mine) return;
      clearRetry();
      setStatus({ failures: 0, retry_at: null, last_synced_at: new Date().toISOString() });
      notifyStoreChanged();
    } while (again && session === mine);
  } catch (err) {
    // A failed cycle waits for its retry (or coming back online), not for queued requests.
    again = false;
    if (session !== mine) return;
    // 401: signed out. 403 on a push: this browser's session is now someone else's (B-86).
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      clearRetry();
      setStatus({ signed_out: true, retry_at: null });
    } else {
      scheduleRetry();
    }
    notifyStoreChanged();
  } finally {
    busy = false;
    if (session === mine) setStatus({ syncing: false, settled: true });
    // A request that came in meanwhile — also from a session started after this one (a new
    // sign-in while the old cycle was finishing) — runs now.
    if (again) requestSync();
  }
}

function scheduleRetry(): void {
  clearRetry();
  const failures = status.failures + 1;
  const delay = Math.min(RETRY_FIRST_MS * 2 ** (failures - 1), RETRY_MAX_MS);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    requestSync();
  }, delay);
  setStatus({ failures, retry_at: Date.now() + delay });
}

/** The push stopped before every op was answered (ARCHITECTURE §10): retry later. */
class PushStopped extends Error {}

/** Pushes every pending op, photos first; throws when something must be retried later. */
async function pushPending(mine: { userId: string }): Promise<void> {
  for (;;) {
    const pending = (await listOutbox()).filter((e) => e.rejected === undefined);
    if (pending.length === 0) return;
    const batch: OutboxEntry[] = [];
    let later: unknown = null;
    for (const entry of pending.slice(0, SYNC_PUSH_MAX_OPS)) {
      if (entry.photo_file_id !== null) {
        try {
          const refused = await uploadPhoto(entry.photo_file_id);
          if (refused) {
            await markRejected(entry.op.op_id, refused);
            notifyStoreChanged();
            continue;
          }
        } catch (err) {
          // Keep the order: nothing after this op is pushed now.
          later = err;
          break;
        }
      }
      batch.push(entry);
    }
    if (session !== mine) return;
    if (batch.length > 0) await pushBatch(batch, mine.userId);
    if (later !== null) throw later;
  }
}

async function pushBatch(batch: readonly OutboxEntry[], userId: string): Promise<void> {
  const answer = await api<SyncPushResponse>('/sync/push', {
    method: 'POST',
    body: { user_id: userId, ops: batch.map((e) => e.op) },
  });
  const done: string[] = [];
  for (const result of answer.results) {
    if (result.result === 'rejected') {
      await markRejected(result.op_id, {
        error: result.error,
        work_order: result.work_order,
        at: new Date().toISOString(),
      });
    } else {
      done.push(result.op_id);
    }
  }
  await removeOps(done);
  notifyStoreChanged();
  if (answer.results.length < batch.length) throw new PushStopped();
}

/**
 * Uploads a queued photo. Returns the rejection when the server refuses the file for good
 * (too large, wrong type, the id taken); throws when it may work later (no network, 5xx, 401).
 */
async function uploadPhoto(fileId: string): Promise<OutboxRejection | null> {
  const blob = await getPhoto(fileId);
  const at = new Date().toISOString();
  if (blob === null) {
    return {
      error: {
        code: 'VALIDATION_FAILED',
        message: 'The photo is missing on this device.',
        details: {},
      },
      work_order: null,
      at,
    };
  }
  try {
    await uploadFile(fileId, blob);
    return null;
  } catch (err) {
    const permanent =
      err instanceof ApiError &&
      err.status >= 400 &&
      err.status < 500 &&
      ![401, 408, 429].includes(err.status);
    if (!permanent) throw err;
    return {
      error: { code: err.code, message: err.message, details: err.details },
      work_order: null,
      at,
    };
  }
}
