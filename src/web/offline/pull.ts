// Fetching the work package (ARCHITECTURE §10): GET /sync/pull, stored with replaceSnapshot().
// Pulls run one at a time, so an older answer can never be stored after a newer one.

import type { SyncPull } from '../../shared/schemas/sync.ts';
import { api } from '../lib/api.ts';
import { replaceSnapshot } from './snapshot.ts';

let last: Promise<unknown> = Promise.resolve();

/** Pulls the work package and stores it; throws ApiError when the server cannot answer. */
export function pullWorkPackage(): Promise<void> {
  const run = last.then(pull);
  last = run.catch(() => undefined);
  return run;
}

async function pull(): Promise<void> {
  const pkg = await api<SyncPull>('/sync/pull');
  await replaceSnapshot(pkg, new Date());
}
