// The timeline of a work order (`wo_events`, append-only): status changes written by
// transitions, and notes (PRD WO-04, DECISIONS B-42). Adding a note is execution
// (`work_orders.execute`: the assignee, Managers and Admins of the site).

import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { AddNote, WoEvent } from '../../../shared/schemas/work-orders.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import { lockOpenWorkOrder, readableWorkOrder, type WorkOrdersContext } from './service.ts';

/** Events of a WO with their authors' names, oldest first. */
function eventsQuery(db: Db, woId: string) {
  return db
    .selectFrom('wo_events as e')
    .innerJoin('users as u', 'u.id', 'e.user_id')
    .select([
      'e.id',
      'e.wo_id',
      'e.user_id',
      'u.name as user_name',
      'e.event_type',
      'e.from_status',
      'e.to_status',
      'e.hold_reason',
      'e.body',
      'e.occurred_at',
    ])
    .where('e.wo_id', '=', woId)
    .orderBy('e.occurred_at')
    .orderBy('e.id');
}

type EventRow = Awaited<ReturnType<ReturnType<typeof eventsQuery>['execute']>>[number];

function toEvent(row: EventRow): WoEvent {
  return { ...row, occurred_at: row.occurred_at.toISOString() };
}

/** The timeline of a WO the user may view. */
export async function listEvents(ctx: WorkOrdersContext, woId: string): Promise<WoEvent[]> {
  await readableWorkOrder(ctx, woId);
  return (await eventsQuery(ctx.db, woId).execute()).map(toEvent);
}

/** Appends a note; a retry with the same op_id returns the note it added. */
export async function addNote(
  ctx: WorkOrdersContext,
  woId: string,
  input: AddNote,
): Promise<WoEvent> {
  return ctx.db.transaction().execute(async (trx) => {
    const wo = await lockOpenWorkOrder(ctx, trx, woId, 'work_orders.execute');
    const existing = await trx
      .selectFrom('wo_events')
      .select(['id', 'wo_id', 'event_type'])
      .where('op_id', '=', input.op_id)
      .executeTakeFirst();
    if (existing && (existing.wo_id !== woId || existing.event_type !== 'note')) {
      throw new AppError('VALIDATION_FAILED', 'The request is invalid.', {
        issues: [{ path: 'op_id', message: 'was already used for another work order' }],
      });
    }
    const id = existing?.id ?? newId();
    if (!existing) {
      await trx
        .insertInto('wo_events')
        .values({
          id,
          op_id: input.op_id,
          wo_id: woId,
          user_id: ctx.user.id,
          event_type: 'note',
          body: input.body,
          occurred_at: ctx.now,
          created_at: ctx.now,
        })
        .execute();
      await audit(
        trx,
        { now: ctx.now, actor: userActor(ctx.user) },
        {
          action: 'work_order.note',
          entity_type: 'work_order',
          entity_id: woId,
          site_id: wo.site_id,
          details: { event_id: id },
        },
      );
    }
    const row = await eventsQuery(trx, woId).where('e.id', '=', id).executeTakeFirstOrThrow();
    return toEvent(row);
  });
}
