// @vitest-environment node
// The sync engine where there is no window (a worker-like context): it still starts, syncs and
// stops, without online/offline events.
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { closeOfflineDb } from './db.ts';
import { getSyncStatus, startSync, stopSync } from './engine.ts';

beforeEach(async () => {
  await closeOfflineDb();
  vi.stubGlobal('indexedDB', new IDBFactory());
});
afterEach(async () => {
  stopSync();
  await closeOfflineDb();
  vi.unstubAllGlobals();
});

test('without a window the engine runs and stops', async () => {
  expect(typeof window).toBe('undefined');
  const fetch = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
  vi.stubGlobal('fetch', fetch);
  const stop = startSync('019a8c7e-0000-7000-8000-0000000000e1');
  expect(getSyncStatus()).toMatchObject({ running: true, online: true });
  await vi.waitFor(() => expect(getSyncStatus().settled).toBe(true));
  expect(fetch).toHaveBeenCalledWith('/api/v1/sync/pull', expect.anything());
  stop();
  expect(getSyncStatus().running).toBe(false);
});
