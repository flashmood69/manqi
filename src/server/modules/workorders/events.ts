// The timeline of a work order (`wo_events`, append-only): status changes written by
// transitions, notes (PRD WO-04, DECISIONS B-42) and photos (WO-05, B-49). Adding a note or a
// photo is execution (`work_orders.execute`: the assignee, Managers and Admins of the site).

import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { AddNote, AttachPhoto, WoEvent } from '../../../shared/schemas/work-orders.ts';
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
      'e.file_id',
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

function invalid(path: string, message: string): AppError {
  return new AppError('VALIDATION_FAILED', 'The request is invalid.', {
    issues: [{ path, message }],
  });
}

/** Image types a photo may have; PDFs stay documents (B-49). */
const PHOTO_TYPES: readonly string[] = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * Attaches a photo the user uploaded (`PUT /files/:id`, B-47) to the WO: the file now belongs
 * to the WO and its site, and a `photo` event is added. A retry with the same op_id returns
 * the event it added.
 */
export async function attachPhoto(
  ctx: WorkOrdersContext,
  woId: string,
  input: AttachPhoto,
): Promise<WoEvent> {
  return ctx.db.transaction().execute(async (trx) => {
    const wo = await lockOpenWorkOrder(ctx, trx, woId, 'work_orders.execute');
    const existing = await trx
      .selectFrom('wo_events')
      .select(['id', 'wo_id', 'event_type', 'file_id'])
      .where('op_id', '=', input.op_id)
      .executeTakeFirst();
    if (
      existing &&
      (existing.wo_id !== woId ||
        existing.event_type !== 'photo' ||
        existing.file_id !== input.file_id)
    ) {
      throw invalid('op_id', 'was already used for another change');
    }
    const id = existing?.id ?? newId();
    if (!existing) {
      const file = await trx
        .selectFrom('files')
        .select(['id', 'uploaded_by', 'owner_type', 'mime_type', 'archived_at'])
        .where('id', '=', input.file_id)
        .forUpdate()
        .executeTakeFirst();
      if (!file || file.uploaded_by !== ctx.user.id || file.archived_at !== null) {
        throw invalid('file_id', 'must be a file you uploaded');
      }
      if (file.owner_type !== null) throw invalid('file_id', 'is already attached');
      if (!PHOTO_TYPES.includes(file.mime_type)) {
        throw invalid('file_id', 'must be a JPEG, PNG or WebP image');
      }
      await trx
        .updateTable('files')
        .set({ owner_type: 'work_order', owner_id: woId, site_id: wo.site_id, updated_at: ctx.now })
        .where('id', '=', file.id)
        .execute();
      await trx
        .insertInto('wo_events')
        .values({
          id,
          op_id: input.op_id,
          wo_id: woId,
          user_id: ctx.user.id,
          event_type: 'photo',
          file_id: file.id,
          occurred_at: ctx.now,
          created_at: ctx.now,
        })
        .execute();
      await audit(
        trx,
        { now: ctx.now, actor: userActor(ctx.user) },
        {
          action: 'work_order.photo',
          entity_type: 'work_order',
          entity_id: woId,
          site_id: wo.site_id,
          details: { event_id: id, file_id: file.id },
        },
      );
    }
    const row = await eventsQuery(trx, woId).where('e.id', '=', id).executeTakeFirstOrThrow();
    return toEvent(row);
  });
}
