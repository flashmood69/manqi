// `pm.generate` (ARCHITECTURE §12, PRD PM-02, DECISIONS B-55, B-57, B-58): every minute, turns
// due calendar PM schedules into work orders. The rules are `pmGeneration()` in
// shared/domain/pm.ts; this job only reads the inputs and writes the result.
//
// Idempotent: each schedule is handled in its own transaction with the schedule row locked, and
// the work order insert is `ON CONFLICT (pm_schedule_id, due_key) DO NOTHING`, so a retry, a
// crashed run or two overlapping runs never create a second work order for an occurrence.

import { sql } from 'kysely';
import {
  addDays,
  isBlockingStatus,
  PM_BLOCKING_STATUSES,
  type PmGeneration,
  pmGeneration,
  siteToday,
} from '../../shared/domain/pm.ts';
import { newId } from '../../shared/ids.ts';
import type { PmTemplateStep } from '../../shared/schemas/pm.ts';
import { audit } from '../audit.ts';
import type { Db } from '../db/connection.ts';
import { notifyWorkOrder } from '../modules/workorders/notify.ts';
import type { Job, JobContext } from './scheduler.ts';

/**
 * Active schedules of active sites and assets, with no blocking work order, whose generation
 * day (`next_due_on − lead_days`) has arrived somewhere: no site is more than one day ahead
 * of UTC. Each one is checked again, exactly, under its lock.
 */
async function candidates(db: Db, now: Date): Promise<string[]> {
  const latestToday = addDays(siteToday(now, 'UTC'), 1);
  const rows = await db
    .selectFrom('pm_schedules as s')
    .innerJoin('sites as site', 'site.id', 's.site_id')
    .innerJoin('assets as a', 'a.id', 's.asset_id')
    .select('s.id')
    .where('s.archived_at', 'is', null)
    .where('site.archived_at', 'is', null)
    .where('a.archived_at', 'is', null)
    .where('a.status', '<>', 'decommissioned')
    .where(sql<boolean>`s.next_due_on - s.lead_days <= ${latestToday}::date`)
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('work_orders as w')
            .select('w.id')
            .whereRef('w.pm_schedule_id', '=', 's.id')
            .where('w.status', 'in', PM_BLOCKING_STATUSES),
        ),
      ),
    )
    .orderBy('s.next_due_on')
    .orderBy('s.id')
    .execute();
  return rows.map((r) => r.id);
}

/**
 * The site day on which the schedule's latest work order was completed or cancelled (its latest
 * such status change), or null when it has none. Without a status event, its last update.
 */
async function lastClosedOn(trx: Db, scheduleId: string, timeZone: string): Promise<string | null> {
  const latest = await trx
    .selectFrom('work_orders')
    .select(['id', 'status', 'updated_at'])
    .where('pm_schedule_id', '=', scheduleId)
    .orderBy('due_key', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (!latest) return null;
  const event = await trx
    .selectFrom('wo_events')
    .select((eb) => eb.fn.max('occurred_at').as('at'))
    .where('wo_id', '=', latest.id)
    .where('event_type', '=', 'status_change')
    .where('to_status', 'in', ['completed', 'cancelled'])
    .executeTakeFirstOrThrow();
  return siteToday(event.at ?? latest.updated_at, timeZone);
}

/** The schedule's assignee if they may still be assigned: an enabled technician of the site. */
async function validAssignee(
  trx: Db,
  siteId: string,
  userId: string | null,
): Promise<string | null> {
  if (userId === null) return null;
  const row = await trx
    .selectFrom('users as u')
    .innerJoin('user_sites as us', 'us.user_id', 'u.id')
    .select('u.id')
    .where('u.id', '=', userId)
    .where('u.role', '=', 'technician')
    .where('u.disabled_at', 'is', null)
    .where('us.site_id', '=', siteId)
    .executeTakeFirst();
  return row ? row.id : null;
}

/** Handles one schedule; returns whether a work order was generated. */
async function generateFor(db: Db, now: Date, scheduleId: string): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const schedule = await trx
      .selectFrom('pm_schedules')
      .selectAll()
      .where('id', '=', scheduleId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    const site = await trx
      .selectFrom('sites')
      .select(['time_zone', 'archived_at'])
      .where('id', '=', schedule.site_id)
      .executeTakeFirstOrThrow();
    if (schedule.archived_at !== null || site.archived_at !== null) return false;
    const asset = await trx
      .selectFrom('assets')
      .select(['status', 'archived_at'])
      .where('id', '=', schedule.asset_id)
      .executeTakeFirstOrThrow();
    const statuses = await trx
      .selectFrom('work_orders')
      .select('status')
      .where('pm_schedule_id', '=', schedule.id)
      .execute();

    const result: PmGeneration = pmGeneration({
      rule: schedule,
      today: siteToday(now, site.time_zone),
      has_open_wo: statuses.some((w) => isBlockingStatus(w.status)),
      asset: { status: asset.status, archived: asset.archived_at !== null },
      last_closed_on:
        schedule.recurrence === 'floating'
          ? await lastClosedOn(trx, schedule.id, site.time_zone)
          : null,
    });

    if (!result.generate) {
      // A floating schedule whose WO was closed: show the computed next due date (B-58).
      if (result.reason === 'not_yet' && result.next_due_on !== schedule.next_due_on) {
        await trx
          .updateTable('pm_schedules')
          .set({ next_due_on: result.next_due_on, updated_at: now })
          .where('id', '=', schedule.id)
          .execute();
      }
      return false;
    }

    const template = await trx
      .selectFrom('pm_templates')
      .selectAll()
      .where('id', '=', schedule.template_id)
      .executeTakeFirstOrThrow();
    const steps = template.checklist as PmTemplateStep[];
    const assigneeId = await validAssignee(trx, schedule.site_id, schedule.assignee_id);

    const wo = await trx
      .insertInto('work_orders')
      .values({
        id: newId(),
        site_id: schedule.site_id,
        asset_id: schedule.asset_id,
        kind: 'preventive',
        title: template.name,
        description: template.description,
        priority: schedule.priority,
        assignee_id: assigneeId,
        planned_start_on: result.due_on,
        due_on: result.due_on,
        estimated_minutes: template.estimated_minutes,
        created_by: null,
        pm_schedule_id: schedule.id,
        pm_template_id: template.id,
        due_key: result.due_key,
        created_at: now,
        updated_at: now,
      })
      .onConflict((oc) => oc.columns(['pm_schedule_id', 'due_key']).doNothing())
      .returningAll()
      .executeTakeFirst();

    // System bookkeeping: no version bump, so it never conflicts with a manager's edit (B-58).
    await trx
      .updateTable('pm_schedules')
      .set({ next_due_on: result.next_due_on, updated_at: now })
      .where('id', '=', schedule.id)
      .execute();
    if (!wo) return false;

    if (steps.length > 0) {
      await trx
        .insertInto('wo_checklist_items')
        .values(
          steps.map((step, index) => ({
            id: newId(),
            wo_id: wo.id,
            sort_order: index + 1,
            label: step.label,
            is_required: step.is_required,
            created_at: now,
            updated_at: now,
          })),
        )
        .execute();
    }
    await audit(
      trx,
      { now, actor: { type: 'system' } },
      {
        action: 'work_order.create',
        entity_type: 'work_order',
        entity_id: wo.id,
        site_id: wo.site_id,
        details: {
          number: wo.number,
          kind: wo.kind,
          title: wo.title,
          asset_id: wo.asset_id,
          priority: wo.priority,
          assignee_id: wo.assignee_id,
          planned_start_on: wo.planned_start_on,
          due_on: wo.due_on,
          estimated_minutes: wo.estimated_minutes,
          pm_schedule_id: schedule.id,
          pm_template_id: template.id,
          due_key: result.due_key,
          skipped: result.skipped,
          checklist_steps: steps.length,
          assignee_dropped: schedule.assignee_id !== null && assigneeId === null,
        },
      },
    );
    // The schedule's assignee, and for Critical PM the site's managers (B-11, B-70).
    await notifyWorkOrder(trx, now, { before: null, after: wo, actorId: null });
    return true;
  });
}

export async function runPmGenerate({ db, now, log }: JobContext): Promise<void> {
  let generated = 0;
  let failed = 0;
  for (const id of await candidates(db, now)) {
    try {
      if (await generateFor(db, now, id)) generated += 1;
    } catch (err) {
      failed += 1;
      // The schedule id only: no record content in logs.
      log.error(
        { pm_schedule_id: id, err: err instanceof Error ? err.message : String(err) },
        'PM schedule failed',
      );
    }
  }
  if (generated > 0) log.info({ generated }, 'PM work generated');
  if (failed > 0) throw new Error(`${failed} PM schedule(s) failed`);
}

export const pmGenerateJob: Job = {
  name: 'pm.generate',
  intervalMs: 60_000,
  run: runPmGenerate,
};
