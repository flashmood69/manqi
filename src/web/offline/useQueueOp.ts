// The technician screens save through the outbox (ARCHITECTURE §10, DECISIONS B-83).

import { useCallback } from 'react';
import type { WoTransitionName } from '../../shared/domain/workorder.ts';
import { useSession } from '../session.tsx';
import { type QueueInput, queueOp } from './queue.ts';

export type QueueOp = (input: Omit<QueueInput, 'user' | 'now'>) => Promise<void>;

/** Queues a change of the signed-in user, made now. */
export function useQueueOp(): QueueOp {
  const { user } = useSession();
  return useCallback((input) => queueOp({ ...input, user, now: new Date() }), [user]);
}

/**
 * A transition body as the online route takes it (`{ op_id, transition, … }`), queued instead
 * of posted: for the dialogs shared with the full work-order page.
 */
export function queuedTransition(
  queue: QueueOp,
  woId: string,
): (
  body: { op_id: string; transition: WoTransitionName } & Record<string, unknown>,
) => Promise<void> {
  return ({ op_id, transition, ...payload }) => {
    if (!['start', 'hold', 'resume', 'complete'].includes(transition)) {
      return Promise.reject(new Error(`${transition} is not an offline command`));
    }
    return queue({
      opId: op_id,
      type: transition as 'start' | 'hold' | 'resume' | 'complete',
      woId,
      payload,
    });
  };
}
