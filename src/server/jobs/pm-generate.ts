// `pm.generate` (ARCHITECTURE §12, PRD PM-02, DECISIONS B-55, B-57, B-58, B-99): every minute,
// turns due calendar and meter PM schedules into work orders. The rules are `pmGeneration()`
// and `meterGeneration()` in shared/domain/pm.ts; this job only reads the inputs and writes the
// result.
//
// Idempotent: each schedule is handled in its own transaction with the schedule row locked, the
// schedule's next due date or reading advances in that transaction, and the work order insert
// is `ON CONFLICT (pm_schedule_id, due_key) DO NOTHING`, so a retry, a crashed run or two
// overlapping runs never create a second work order for an occurrence.

import { type Selectable, sql } from 'kysely';
import {
  addDays,
  isBlockingStatus,
  type MeterGeneration,
  meterDueKey,
  meterGeneration,
  PM_BLOCKING_STATUSES,
  type PmGeneration,
  type PmRule,
  pmGeneration,
  siteToday,
} from '../../shared/domain/pm.ts';
import { newId } from '../../shared/ids.ts';
import type { PmTemplateStep } from '../../shared/schemas/pm.ts';
import { audit } from '../audit.ts';
import type { Db } from '../db/connection.ts';
import type { PmSchedulesTable } from '../db/schema.ts';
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
    .where('s.trigger_type', '=', 'calendar')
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
 * Active meter schedules (B-99) of active sites and assets whose sensor is active and has a
 * reading, with no blocking work order: fixed ones whose sensor has reached the due reading,
 * and every floating one (its due reading may follow from a closed work order). Each one is
 * checked again, exactly, under its lock.
 */
async function meterCandidates(db: Db): Promise<string[]> {
  const rows = await db
    .selectFrom('pm_schedules as s')
    .innerJoin('sites as site', 'site.id', 's.site_id')
    .innerJoin('assets as a', 'a.id', 's.asset_id')
    .innerJoin('sensors as sn', 'sn.id', 's.sensor_id')
    .select('s.id')
    .where('s.trigger_type', '=', 'meter')
    .where('s.archived_at', 'is', null)
    .where('site.archived_at', 'is', null)
    .where('a.archived_at', 'is', null)
    .where('a.status', '<>', 'decommissioned')
    .where('sn.archived_at', 'is', null)
    .where('sn.last_value', 'is not', null)
    .where((eb) =>
      eb.or([
        eb('s.recurrence', '=', 'floating'),
        eb(sql.ref('sn.last_value'), '>=', sql.ref('s.next_due_value')),
      ]),
    )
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
    .orderBy('s.id')
    .execute();
  return rows.map((r) => r.id);
}

/** When a work order was completed or cancelled: its latest such status change, or last update. */
async function closedAt(trx: Db, wo: { id: string; updated_at: Date }): Promise<Date> {
  const event = await trx
    .selectFrom('wo_events')
    .select((eb) => eb.fn.max('occurred_at').as('at'))
    .where('wo_id', '=', wo.id)
    .where('event_type', '=', 'status_change')
    .where('to_status', 'in', ['completed', 'cancelled'])
    .executeTakeFirstOrThrow();
  return event.at ?? wo.updated_at;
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
  return siteToday(await closedAt(trx, latest), timeZone);
}

/**
 * Floating meter schedules (B-99): the latest work order's due reading (from its `due_key`) and
 * the sensor's reading at or before its close; null without work.
 */
async function lastMeterWo(
  trx: Db,
  scheduleId: string,
  sensorId: string,
): Promise<{ due_value: number; closed_value: number | null } | null> {
  const latest = await trx
    .selectFrom('work_orders')
    .select(['id', 'due_key', 'updated_at'])
    .where('pm_schedule_id', '=', scheduleId)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
  const due = latest?.due_key ? /^m:([^@]+)@/.exec(latest.due_key) : null;
  if (!latest || !due) return null;
  const at = await closedAt(trx, latest);
  const reading = await trx
    .selectFrom('readings')
    .select('value')
    .where('sensor_id', '=', sensorId)
    .where('at', '<=', at)
    .orderBy('at', 'desc')
    .limit(1)
    .executeTakeFirst();
  return { due_value: Number(due[1]), closed_value: reading?.value ?? null };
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

type Schedule = Selectable<PmSchedulesTable>;

/** Locks a schedule and reads what both triggers need; null when it no longer generates. */
async function lockSchedule(trx: Db, scheduleId: string) {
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
  if (schedule.archived_at !== null || site.archived_at !== null) return null;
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
  return {
    schedule,
    timeZone: site.time_zone,
    asset: { status: asset.status, archived: asset.archived_at !== null },
    hasOpenWo: statuses.some((w) => isBlockingStatus(w.status)),
  };
}

/**
 * Inserts the work order of one occurrence from the schedule's template, with its checklist,
 * audit event and notifications; null when the occurrence already has one.
 */
async function createPmWorkOrder(
  trx: Db,
  now: Date,
  schedule: Schedule,
  occurrence: { due_on: string; due_key: string; details: Record<string, unknown> },
): Promise<boolean> {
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
      planned_start_on: occurrence.due_on,
      due_on: occurrence.due_on,
      estimated_minutes: template.estimated_minutes,
      created_by: null,
      pm_schedule_id: schedule.id,
      pm_template_id: template.id,
      due_key: occurrence.due_key,
      created_at: now,
      updated_at: now,
    })
    .onConflict((oc) => oc.columns(['pm_schedule_id', 'due_key']).doNothing())
    .returningAll()
    .executeTakeFirst();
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
        due_key: occurrence.due_key,
        ...occurrence.details,
        checklist_steps: steps.length,
        assignee_dropped: schedule.assignee_id !== null && assigneeId === null,
      },
    },
  );
  // The schedule's assignee, and for Critical PM the site's managers (B-11, B-70).
  await notifyWorkOrder(trx, now, { before: null, after: wo, actorId: null });
  return true;
}

/** Handles one calendar schedule; returns whether a work order was generated. */
async function generateFor(db: Db, now: Date, scheduleId: string): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const locked = await lockSchedule(trx, scheduleId);
    if (locked === null) return false;
    const { schedule, timeZone } = locked;
    const result: PmGeneration = pmGeneration({
      rule: schedule as PmRule,
      today: siteToday(now, timeZone),
      has_open_wo: locked.hasOpenWo,
      asset: locked.asset,
      last_closed_on:
        schedule.recurrence === 'floating' ? await lastClosedOn(trx, schedule.id, timeZone) : null,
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

    // System bookkeeping: no version bump, so it never conflicts with a manager's edit (B-58).
    await trx
      .updateTable('pm_schedules')
      .set({ next_due_on: result.next_due_on, updated_at: now })
      .where('id', '=', schedule.id)
      .execute();
    return createPmWorkOrder(trx, now, schedule, {
      due_on: result.due_on,
      due_key: result.due_key,
      details: { skipped: result.skipped },
    });
  });
}

/**
 * Handles one meter schedule (B-99); returns whether a work order was generated. Its work is
 * due and planned on the site's today: there is no lead time.
 */
async function generateMeterFor(db: Db, now: Date, scheduleId: string): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const locked = await lockSchedule(trx, scheduleId);
    if (locked === null) return false;
    const { schedule, timeZone } = locked;
    const sensorId = schedule.sensor_id as string;
    const sensor = await trx
      .selectFrom('sensors')
      .select(['last_value', 'archived_at'])
      .where('id', '=', sensorId)
      .executeTakeFirstOrThrow();
    const result: MeterGeneration = meterGeneration({
      rule: {
        recurrence: schedule.recurrence,
        meter_interval: schedule.meter_interval as number,
        next_due_value: schedule.next_due_value as number,
      },
      value: sensor.archived_at === null ? sensor.last_value : null,
      has_open_wo: locked.hasOpenWo,
      asset: locked.asset,
      last_wo:
        schedule.recurrence === 'floating' ? await lastMeterWo(trx, schedule.id, sensorId) : null,
    });

    if (!result.generate) {
      if (result.reason === 'not_yet' && result.next_due_value !== schedule.next_due_value) {
        await trx
          .updateTable('pm_schedules')
          .set({ next_due_value: result.next_due_value, updated_at: now })
          .where('id', '=', schedule.id)
          .execute();
      }
      return false;
    }

    const today = siteToday(now, timeZone);
    // System bookkeeping, as for calendar schedules (B-58).
    await trx
      .updateTable('pm_schedules')
      .set({ next_due_value: result.next_due_value, updated_at: now })
      .where('id', '=', schedule.id)
      .execute();
    return createPmWorkOrder(trx, now, schedule, {
      due_on: today,
      due_key: meterDueKey(result.due_value, now),
      details: {
        sensor_id: sensorId,
        due_value: result.due_value,
        meter_value: sensor.last_value,
        skipped: result.skipped,
        skipped_count: result.skipped_count,
      },
    });
  });
}

export async function runPmGenerate({ db, now, log }: JobContext): Promise<void> {
  let generated = 0;
  let failed = 0;
  const work = [
    ...(await candidates(db, now)).map((id) => ({ id, run: generateFor })),
    ...(await meterCandidates(db)).map((id) => ({ id, run: generateMeterFor })),
  ];
  for (const { id, run } of work) {
    try {
      if (await run(db, now, id)) generated += 1;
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
