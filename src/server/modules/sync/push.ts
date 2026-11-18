// `POST /sync/push` (ARCHITECTURE §10, PRD MOB-03, NFR-02, NFR-03, DECISIONS B-06, B-81): the
// device's outbox, processed op by op in the order sent. Each op calls the service function of
// the online route that does the same thing (no business logic here), parsed with that route's
// schema; those services check permission and state again and are idempotent by `op_id`.
//
// Answers per op (`sync_ops` remembers each processed op):
// - `applied`: the service did it (or had done it: a retry after a lost answer);
// - `duplicate`: the op was applied by an earlier push;
// - `rejected`: the service refused it (a 4xx error: closed or cancelled work order, invalid
//   transition, permission revoked, invalid payload …). The rejection is stored with its error
//   and answered again, without re-running, when the op is pushed again; the user gets one
//   `sync_rejected` notification (B-11).
// Any other failure stops the push: the ops after it stay in the outbox for the next push.

import { ZodError, z } from 'zod';
import { can } from '../../../shared/domain/permissions.ts';
import { offlineOccurredAt } from '../../../shared/domain/sync.ts';
import { AppError } from '../../../shared/errors.ts';
import { woPartMovementSchema } from '../../../shared/schemas/inventory.ts';
import { createRequestSchema } from '../../../shared/schemas/requests.ts';
import type {
  SyncOp,
  SyncOpError,
  SyncOpResult,
  SyncPushResponse,
} from '../../../shared/schemas/sync.ts';
import {
  addNoteSchema,
  attachPhotoSchema,
  logLaborSchema,
  setChecklistResultSchema,
  transitionWorkOrderSchema,
  type WorkOrder,
  woNumber,
} from '../../../shared/schemas/work-orders.ts';
import { recordWoPartMovement } from '../inventory/movements.ts';
import { notify } from '../notifications/service.ts';
import { createRequest } from '../requests/service.ts';
import { setChecklistResult } from '../workorders/checklist.ts';
import { addNote, attachPhoto, logLabor } from '../workorders/events.ts';
import { toWorkOrder, transitionWorkOrder } from '../workorders/service.ts';
import type { SyncContext } from './pull.ts';

/** Where an op that stopped the push is logged (never its payload). */
export type SyncLog = (fields: Record<string, unknown>, message: string) => void;

export async function pushOps(
  ctx: SyncContext,
  ops: SyncOp[],
  logError: SyncLog,
): Promise<SyncPushResponse> {
  const results: SyncOpResult[] = [];
  for (const op of ops) {
    try {
      results.push(await processOp(ctx, op));
    } catch (err) {
      logError({ err, op_id: op.op_id, op_type: op.type }, 'Sync push stopped at a failed op');
      break;
    }
  }
  return { results };
}

async function processOp(ctx: SyncContext, op: SyncOp): Promise<SyncOpResult> {
  const stored = await ctx.db
    .selectFrom('sync_ops')
    .selectAll()
    .where('op_id', '=', op.op_id)
    .executeTakeFirst();
  if (stored && stored.user_id !== ctx.user.id) {
    // Not stored: the id belongs to another user's op.
    return rejected(op, invalidOpId(), await currentWorkOrder(ctx, op.wo_id));
  }
  if (stored?.result === 'applied') return { op_id: op.op_id, result: 'duplicate' };
  if (stored?.error) return rejected(op, stored.error, await currentWorkOrder(ctx, stored.wo_id));

  try {
    await apply(ctx, op);
  } catch (err) {
    const error = rejection(err);
    if (error === null) throw err;
    return reject(ctx, op, error);
  }
  await ctx.db
    .insertInto('sync_ops')
    .values({
      op_id: op.op_id,
      user_id: ctx.user.id,
      op_type: op.type,
      wo_id: op.wo_id,
      result: 'applied',
      error: null,
      client_created_at: new Date(op.created_at),
      processed_at: ctx.now,
    })
    .onConflict((oc) => oc.column('op_id').doNothing())
    .execute();
  return { op_id: op.op_id, result: 'applied' };
}

const itemIdSchema = z.object({ item_id: z.uuid() });

/** Runs the op through the online service function of the same command. */
async function apply(ctx: SyncContext, op: SyncOp): Promise<void> {
  const { op_id, payload } = op;
  if (op.type === 'create_request') {
    await createRequest(ctx, createRequestSchema.parse({ ...payload, op_id }));
    return;
  }
  const woId = op.wo_id as string;
  const latest = await ctx.db
    .selectFrom('wo_events')
    .select((eb) => eb.fn.max('occurred_at').as('latest'))
    .where('wo_id', '=', woId)
    .executeTakeFirst();
  const occurredAt = offlineOccurredAt({
    clientAt: new Date(op.created_at),
    serverNow: ctx.now,
    latestAt: latest?.latest ?? null,
  });
  const at = { ...ctx, occurredAt };
  switch (op.type) {
    case 'start':
    case 'hold':
    case 'resume':
    case 'complete':
      await transitionWorkOrder(
        at,
        woId,
        transitionWorkOrderSchema.parse({ ...payload, op_id, transition: op.type }),
      );
      return;
    case 'add_note':
      await addNote(at, woId, addNoteSchema.parse({ ...payload, op_id }));
      return;
    case 'log_labor':
      await logLabor(at, woId, logLaborSchema.parse({ ...payload, op_id }));
      return;
    case 'set_checklist_result': {
      const { item_id, ...rest } = payload;
      const { item_id: itemId } = itemIdSchema.parse({ item_id });
      await setChecklistResult(
        at,
        woId,
        itemId,
        setChecklistResultSchema.parse({ ...rest, op_id }),
      );
      return;
    }
    case 'consume_part':
      await recordWoPartMovement(
        at,
        woId,
        woPartMovementSchema.parse({ ...payload, op_id, movement_type: 'consume' }),
      );
      return;
    case 'attach_photo':
      await attachPhoto(at, woId, attachPhotoSchema.parse({ ...payload, op_id }));
      return;
  }
}

/** The error of a refused op, or null for a failure that is not the op's fault. */
function rejection(err: unknown): SyncOpError | null {
  if (err instanceof ZodError) {
    return {
      code: 'VALIDATION_FAILED',
      message: 'The request is invalid.',
      details: {
        issues: err.issues.map((i) => ({
          path: ['payload', ...i.path].join('.'),
          message: i.message,
        })),
      },
    };
  }
  if (err instanceof AppError && err.status < 500) {
    return { code: err.code, message: err.message, details: err.details };
  }
  return null;
}

function invalidOpId(): SyncOpError {
  return {
    code: 'VALIDATION_FAILED',
    message: 'The request is invalid.',
    details: { issues: [{ path: 'op_id', message: 'was already used' }] },
  };
}

function rejected(op: SyncOp, error: SyncOpError, workOrder: WorkOrder | null): SyncOpResult {
  return { op_id: op.op_id, result: 'rejected', error, work_order: workOrder };
}

/** The work order as the user may see it now; null when there is none or it is not theirs. */
async function currentWorkOrder(ctx: SyncContext, woId: string | null): Promise<WorkOrder | null> {
  if (woId === null) return null;
  const row = await ctx.db
    .selectFrom('work_orders')
    .selectAll()
    .where('id', '=', woId)
    .executeTakeFirst();
  if (!row || !can(ctx.user, 'work_orders.view', { site_id: row.site_id })) return null;
  return toWorkOrder(row);
}

/**
 * Stores the rejection and, the first time, tells the user in-app (B-11 "WO rejected during
 * sync"), about the work order when they can still see it.
 */
async function reject(ctx: SyncContext, op: SyncOp, error: SyncOpError): Promise<SyncOpResult> {
  const workOrder = await currentWorkOrder(ctx, op.wo_id);
  await ctx.db.transaction().execute(async (trx) => {
    const inserted = await trx
      .insertInto('sync_ops')
      .values({
        op_id: op.op_id,
        user_id: ctx.user.id,
        op_type: op.type,
        wo_id: op.wo_id,
        result: 'rejected',
        error: JSON.stringify(error),
        client_created_at: new Date(op.created_at),
        processed_at: ctx.now,
      })
      .onConflict((oc) => oc.column('op_id').doNothing())
      .returning('op_id')
      .executeTakeFirst();
    if (!inserted || workOrder === null) return;
    await notify(trx, ctx.now, {
      user_ids: [ctx.user.id],
      kind: 'sync_rejected',
      site_id: workOrder.site_id,
      entity_type: 'work_order',
      entity_id: workOrder.id,
      params: { number: woNumber(workOrder.number), reason: error.message },
    });
  });
  return rejected(op, error, workOrder);
}
