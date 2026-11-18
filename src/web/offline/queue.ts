// Saving on the technician screens (ARCHITECTURE §10, DECISIONS B-83): every change is an op in
// the outbox. Before it is queued, the same shared rules as the server's are run on the local
// state (snapshot plus pending ops): a refused change throws an ApiError with the server's code
// and is not queued, as online. Queuing is serialized, so two quick taps are checked one after
// the other. The engine is then asked to push.

import { ERROR_STATUS } from '../../shared/errors.ts';
import type { SessionUser } from '../../shared/schemas/auth.ts';
import type { SyncOp, SyncOpType } from '../../shared/schemas/sync.ts';
import { ApiError } from '../lib/api.ts';
import type { StoredPhoto } from './db.ts';
import { notifyStoreChanged, requestSync } from './engine.ts';
import { enqueueOp, listOutbox } from './outbox.ts';
import { applyOp, overlay } from './overlay.ts';
import { readWorkPackage } from './snapshot.ts';

export type QueueInput = {
  user: SessionUser;
  /** Kept by the screen until the change is saved, so a retry is the same op. */
  opId: string;
  type: Exclude<SyncOpType, 'create_request'>;
  woId: string;
  payload: Record<string, unknown>;
  /** The resized photo an `attach_photo` op attaches. */
  photo?: StoredPhoto;
  now: Date;
};

let last: Promise<unknown> = Promise.resolve();

/** Checks and queues one change; throws ApiError when the local rules refuse it. */
export function queueOp(input: QueueInput): Promise<void> {
  const run = last.then(() => queue(input));
  last = run.catch(() => undefined);
  return run;
}

async function queue(input: QueueInput): Promise<void> {
  const { user } = input;
  const pkg = await readWorkPackage(user.id);
  if (pkg === null) throw new ApiError(404, 'NOT_FOUND', 'The work is not on this device.');
  const entries = await listOutbox();
  // Already queued (a retry of the same tap): nothing to add.
  if (!entries.some((e) => e.op.op_id === input.opId)) {
    const op: SyncOp = {
      op_id: input.opId,
      type: input.type,
      wo_id: input.woId,
      payload: input.payload,
      created_at: input.now.toISOString(),
    };
    const result = applyOp(overlay(pkg, entries, user), op, user);
    if (!result.ok) {
      throw new ApiError(ERROR_STATUS[result.code], result.code, result.code, result.details);
    }
    await enqueueOp(op, input.now, input.photo);
    notifyStoreChanged();
  }
  requestSync();
}
