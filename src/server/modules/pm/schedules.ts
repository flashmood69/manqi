// PM schedules: recurring calendar or meter PM of one asset (PRD PM-01, DECISIONS B-55,
// B-57–B-59, B-99). Staff of the site read them (`pm.view`); Admins and Managers of the site
// change them (`pm.manage`). A calendar schedule's `next_due_on` belongs to the server: it
// starts at the first due date, the pm.generate job advances it, and an edit of the recurrence
// recomputes it (B-59). A meter schedule's due reading is set by managers (first due reading,
// or after a meter was replaced) and advanced by the job (B-99). The trigger type and the
// meter's sensor are fixed at creation, like the asset.

import { can } from '../../../shared/domain/permissions.ts';
import {
  maxLeadDays,
  nextDueAfterEdit,
  PM_BLOCKING_STATUSES,
  type PmRule,
} from '../../../shared/domain/pm.ts';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type {
  CreatePmSchedule,
  PmIntervalUnit,
  PmSchedule,
  PmScheduleListQuery,
  UpdatePmSchedule,
} from '../../../shared/schemas/pm.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import { likeContains } from '../../db/sql.ts';
import { siteScope } from '../../http/authorize.ts';

export type PmSchedulesContext = { db: Db; now: Date; user: SessionUser };

function notFound(id: string): AppError {
  return new AppError('NOT_FOUND', 'PM schedule not found.', { id });
}

function invalid(path: string, message: string): AppError {
  return new AppError('VALIDATION_FAILED', 'The request is invalid.', {
    issues: [{ path, message }],
  });
}

/** Schedules with their asset, template, assignee and open work order. */
function withNames(db: Db) {
  return db
    .selectFrom('pm_schedules as s')
    .innerJoin('assets as a', 'a.id', 's.asset_id')
    .innerJoin('pm_templates as t', 't.id', 's.template_id')
    .leftJoin('users as u', 'u.id', 's.assignee_id')
    .leftJoin('sensors as sn', 'sn.id', 's.sensor_id')
    .selectAll('s')
    .select([
      'sn.sensor_key',
      'sn.unit',
      'sn.last_value',
      'sn.last_at',
      'a.code as asset_code',
      'a.name as asset_name',
      'a.status as asset_status',
      'a.archived_at as asset_archived_at',
      't.name as template_name',
      'u.name as assignee_name',
    ])
    .select((eb) => [
      eb
        .selectFrom('work_orders as w')
        .select('w.id')
        .whereRef('w.pm_schedule_id', '=', 's.id')
        .where('w.status', 'in', PM_BLOCKING_STATUSES)
        .limit(1)
        .as('open_wo_id'),
      eb
        .selectFrom('work_orders as w')
        .select('w.number')
        .whereRef('w.pm_schedule_id', '=', 's.id')
        .where('w.status', 'in', PM_BLOCKING_STATUSES)
        .limit(1)
        .as('open_wo_number'),
    ]);
}

type Row = Awaited<ReturnType<ReturnType<typeof withNames>['executeTakeFirstOrThrow']>>;

function toPmSchedule(row: Row): PmSchedule {
  return {
    id: row.id,
    site_id: row.site_id,
    asset_id: row.asset_id,
    asset_code: row.asset_code,
    asset_name: row.asset_name,
    asset_active: row.asset_archived_at === null && row.asset_status !== 'decommissioned',
    template_id: row.template_id,
    template_name: row.template_name,
    trigger_type: row.trigger_type,
    recurrence: row.recurrence,
    interval_count: row.interval_count,
    interval_unit: row.interval_unit,
    anchor_on: row.anchor_on,
    next_due_on: row.next_due_on,
    lead_days: row.lead_days,
    meter:
      row.sensor_id !== null &&
      row.sensor_key !== null &&
      row.unit !== null &&
      row.meter_interval !== null &&
      row.next_due_value !== null
        ? {
            sensor_id: row.sensor_id,
            sensor_key: row.sensor_key,
            unit: row.unit,
            interval: row.meter_interval,
            next_due_value: row.next_due_value,
            value: row.last_value,
            value_at: row.last_at?.toISOString() ?? null,
          }
        : null,
    priority: row.priority,
    assignee_id: row.assignee_id,
    assignee_name: row.assignee_name,
    open_wo:
      row.open_wo_id && row.open_wo_number !== null
        ? { id: row.open_wo_id, number: row.open_wo_number }
        : null,
    version: row.version,
    archived_at: row.archived_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

/** Schedules of the user's sites, soonest due first. */
export async function listPmSchedules(
  ctx: PmSchedulesContext,
  query: PmScheduleListQuery,
): Promise<ListResponse<PmSchedule>> {
  const scope = siteScope(ctx.user);
  if (scope !== null && scope.length === 0) return { items: [], total: 0 };
  let base = withNames(ctx.db);
  if (scope !== null) base = base.where('s.site_id', 'in', scope);
  if (query.site_id !== undefined) base = base.where('s.site_id', '=', query.site_id);
  if (query.asset_id !== undefined) base = base.where('s.asset_id', '=', query.asset_id);
  if (query.template_id !== undefined) base = base.where('s.template_id', '=', query.template_id);
  if (!query.include_archived) base = base.where('s.archived_at', 'is', null);
  if (query.q) {
    const term = likeContains(query.q);
    base = base.where((eb) =>
      eb.or([
        eb('a.code', 'ilike', term),
        eb('a.name', 'ilike', term),
        eb('t.name', 'ilike', term),
      ]),
    );
  }
  const { total } = await base
    .clearSelect()
    .select((eb) => eb.fn.countAll<number>().as('total'))
    .executeTakeFirstOrThrow();
  const rows = await base
    .orderBy('s.next_due_on')
    .orderBy('a.code')
    .orderBy('s.id')
    .limit(query.limit)
    .offset(query.offset)
    .execute();
  return { items: rows.map(toPmSchedule), total };
}

/** One schedule; one of a site the user does not have is reported as not found. */
export async function getPmSchedule(ctx: PmSchedulesContext, id: string): Promise<PmSchedule> {
  const row = await withNames(ctx.db).where('s.id', '=', id).executeTakeFirst();
  if (!row || !can(ctx.user, 'pm.view', { site_id: row.site_id })) throw notFound(id);
  return toPmSchedule(row);
}

/** A newly chosen template must be active (B-56). */
async function checkTemplate(trx: Db, id: string): Promise<void> {
  const row = await trx
    .selectFrom('pm_templates')
    .select('id')
    .where('id', '=', id)
    .where('archived_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw invalid('template_id', 'must be an active PM template');
}

/** A newly chosen assignee must be an enabled technician of the site (B-03, B-40). */
async function checkAssignee(trx: Db, siteId: string, userId: string | null): Promise<void> {
  if (userId === null) return;
  const row = await trx
    .selectFrom('users as u')
    .innerJoin('user_sites as us', 'us.user_id', 'u.id')
    .select('u.id')
    .where('u.id', '=', userId)
    .where('u.role', '=', 'technician')
    .where('u.disabled_at', 'is', null)
    .where('us.site_id', '=', siteId)
    .executeTakeFirst();
  if (!row) throw invalid('assignee_id', 'must be an enabled technician of the site');
}

/** A meter schedule's sensor: an active counter of the schedule's asset (B-99). */
async function checkMeterSensor(trx: Db, assetId: string, sensorId: string): Promise<void> {
  const row = await trx
    .selectFrom('sensors')
    .select('id')
    .where('id', '=', sensorId)
    .where('asset_id', '=', assetId)
    .where('kind', '=', 'counter')
    .where('archived_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw invalid('sensor_id', 'must be an active counter sensor of the asset');
}

function checkLeadDays(rule: Pick<PmRule, 'lead_days' | 'interval_count' | 'interval_unit'>) {
  if (rule.lead_days > maxLeadDays(rule.interval_count, rule.interval_unit)) {
    throw invalid('lead_days', 'must be shorter than the interval (a month counts as 28 days)');
  }
}

async function readBack(trx: Db, id: string): Promise<PmSchedule> {
  return toPmSchedule(await withNames(trx).where('s.id', '=', id).executeTakeFirstOrThrow());
}

/**
 * Creates a schedule for an active asset of a site the user manages; the site follows from the
 * asset. A retry with the same op_id returns the schedule it created.
 */
export async function createPmSchedule(
  ctx: PmSchedulesContext,
  input: CreatePmSchedule,
): Promise<PmSchedule> {
  return ctx.db.transaction().execute(async (trx) => {
    const existing = await trx
      .selectFrom('pm_schedules')
      .select('id')
      .where('op_id', '=', input.op_id)
      .executeTakeFirst();
    if (existing) return readBack(trx, existing.id);

    const asset = await trx
      .selectFrom('assets')
      .select(['id', 'site_id'])
      .where('id', '=', input.asset_id)
      .where('archived_at', 'is', null)
      .executeTakeFirst();
    // An asset of a site the user does not manage is reported like a missing one.
    if (!asset || !can(ctx.user, 'pm.manage', { site_id: asset.site_id })) {
      throw invalid('asset_id', 'must be an active asset of a site you manage');
    }
    await checkTemplate(trx, input.template_id);
    await checkAssignee(trx, asset.site_id, input.assignee_id);
    if (input.trigger_type === 'meter') await checkMeterSensor(trx, asset.id, input.sensor_id);

    const trigger =
      input.trigger_type === 'calendar'
        ? {
            trigger_type: 'calendar' as const,
            interval_count: input.interval_count,
            interval_unit: input.interval_unit,
            anchor_on: input.anchor_on,
            next_due_on: input.anchor_on,
            lead_days: input.lead_days,
          }
        : {
            trigger_type: 'meter' as const,
            interval_count: null,
            interval_unit: null,
            anchor_on: null,
            next_due_on: null,
            lead_days: 0,
            sensor_id: input.sensor_id,
            meter_interval: input.meter_interval,
            next_due_value: input.next_due_value,
          };
    const row = await trx
      .insertInto('pm_schedules')
      .values({
        id: newId(),
        op_id: input.op_id,
        site_id: asset.site_id,
        asset_id: asset.id,
        template_id: input.template_id,
        recurrence: input.recurrence,
        ...trigger,
        priority: input.priority,
        assignee_id: input.assignee_id,
        created_at: ctx.now,
        updated_at: ctx.now,
      })
      .onConflict((oc) => oc.column('op_id').doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!row) {
      // A concurrent retry with the same op_id won the insert.
      const winner = await trx
        .selectFrom('pm_schedules')
        .select('id')
        .where('op_id', '=', input.op_id)
        .executeTakeFirstOrThrow();
      return readBack(trx, winner.id);
    }
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'pm_schedule.create',
        entity_type: 'pm_schedule',
        entity_id: row.id,
        site_id: asset.site_id,
        details: {
          asset_id: asset.id,
          template_id: input.template_id,
          recurrence: input.recurrence,
          ...trigger,
          priority: input.priority,
          assignee_id: input.assignee_id,
        },
      },
    );
    return readBack(trx, row.id);
  });
}

/** Locks a schedule the user may manage; others' are not found, as when reading. */
async function lockForManager(ctx: PmSchedulesContext, trx: Db, id: string) {
  const row = await trx
    .selectFrom('pm_schedules')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!row || !can(ctx.user, 'pm.manage', { site_id: row.site_id })) throw notFound(id);
  return row;
}

const RECURRENCE_FIELDS = ['recurrence', 'interval_count', 'interval_unit', 'anchor_on'] as const;
/** Fields of one trigger type only; sending them for the other type is refused. */
const CALENDAR_FIELDS = ['interval_count', 'interval_unit', 'anchor_on', 'lead_days'] as const;
const METER_FIELDS = ['meter_interval', 'next_due_value'] as const;
const EDITABLE_FIELDS = [
  'template_id',
  ...RECURRENCE_FIELDS,
  'lead_days',
  ...METER_FIELDS,
  'priority',
  'assignee_id',
] as const;

/**
 * Edits template, recurrence, lead days, priority or assignee; `version` must match. Changes
 * apply to work generated later. A changed recurrence recomputes `next_due_on` (B-59); other
 * edits leave the job's value alone (B-58).
 */
export async function updatePmSchedule(
  ctx: PmSchedulesContext,
  id: string,
  input: UpdatePmSchedule,
): Promise<PmSchedule> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockForManager(ctx, trx, id);
    if (current.version !== input.version) {
      throw new AppError('VERSION_CONFLICT', 'The PM schedule was changed by someone else.', {
        current: await readBack(trx, id),
      });
    }
    const foreign = current.trigger_type === 'meter' ? CALENDAR_FIELDS : METER_FIELDS;
    for (const field of foreign) {
      if (input[field] !== undefined) {
        throw invalid(field, `is not a field of ${current.trigger_type} schedules`);
      }
    }
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const field of EDITABLE_FIELDS) {
      const value = input[field];
      if (value !== undefined && value !== current[field]) {
        changes[field] = { from: current[field], to: value };
      }
    }
    if (Object.keys(changes).length === 0) return readBack(trx, id);

    if (changes.template_id) await checkTemplate(trx, input.template_id as string);
    if (changes.assignee_id) {
      await checkAssignee(trx, current.site_id, input.assignee_id as string | null);
    }
    const common = {
      template_id: input.template_id ?? current.template_id,
      recurrence: input.recurrence ?? current.recurrence,
      priority: input.priority ?? current.priority,
      assignee_id: input.assignee_id === undefined ? current.assignee_id : input.assignee_id,
      version: current.version + 1,
      updated_at: ctx.now,
    };
    if (current.trigger_type === 'meter') {
      // The due reading is the manager's to set, e.g. after a meter was replaced (B-99).
      await trx
        .updateTable('pm_schedules')
        .set({
          ...common,
          meter_interval: input.meter_interval ?? current.meter_interval,
          next_due_value: input.next_due_value ?? current.next_due_value,
        })
        .where('id', '=', id)
        .execute();
      await audit(
        trx,
        { now: ctx.now, actor: userActor(ctx.user) },
        {
          action: 'pm_schedule.update',
          entity_type: 'pm_schedule',
          entity_id: id,
          site_id: current.site_id,
          details: { changes },
        },
      );
      return readBack(trx, id);
    }

    const rule: PmRule = {
      recurrence: common.recurrence,
      interval_count: input.interval_count ?? (current.interval_count as number),
      interval_unit: input.interval_unit ?? (current.interval_unit as PmIntervalUnit),
      anchor_on: input.anchor_on ?? (current.anchor_on as string),
      next_due_on: current.next_due_on as string,
      lead_days: input.lead_days ?? current.lead_days,
    };
    checkLeadDays(rule);

    let nextDueOn = rule.next_due_on;
    if (RECURRENCE_FIELDS.some((field) => changes[field])) {
      const last = await trx
        .selectFrom('work_orders')
        .select((eb) => eb.fn.max('due_key').as('due_key'))
        .where('pm_schedule_id', '=', id)
        .executeTakeFirstOrThrow();
      nextDueOn = nextDueAfterEdit(rule, last.due_key);
      if (nextDueOn !== current.next_due_on) {
        changes.next_due_on = { from: current.next_due_on, to: nextDueOn };
      }
    }

    await trx
      .updateTable('pm_schedules')
      .set({
        ...common,
        interval_count: rule.interval_count,
        interval_unit: rule.interval_unit,
        anchor_on: rule.anchor_on,
        lead_days: rule.lead_days,
        next_due_on: nextDueOn,
      })
      .where('id', '=', id)
      .execute();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'pm_schedule.update',
        entity_type: 'pm_schedule',
        entity_id: id,
        site_id: current.site_id,
        details: { changes },
      },
    );
    return readBack(trx, id);
  });
}

/**
 * Archives (`archived: true`) or restores a schedule; repeating it changes nothing. Open work
 * stays. A schedule whose template is archived cannot be restored (B-59).
 */
export async function setPmScheduleArchived(
  ctx: PmSchedulesContext,
  id: string,
  archived: boolean,
): Promise<PmSchedule> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockForManager(ctx, trx, id);
    if ((current.archived_at !== null) === archived) return readBack(trx, id);
    if (!archived) {
      const template = await trx
        .selectFrom('pm_templates')
        .select('archived_at')
        .where('id', '=', current.template_id)
        .executeTakeFirstOrThrow();
      if (template.archived_at !== null) {
        throw new AppError(
          'TEMPLATE_ARCHIVED',
          'The template of this schedule is archived. Restore the template first.',
          { template_id: current.template_id },
        );
      }
    }
    await trx
      .updateTable('pm_schedules')
      .set({
        archived_at: archived ? ctx.now : null,
        version: current.version + 1,
        updated_at: ctx.now,
      })
      .where('id', '=', id)
      .execute();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: archived ? 'pm_schedule.archive' : 'pm_schedule.restore',
        entity_type: 'pm_schedule',
        entity_id: id,
        site_id: current.site_id,
        details: { asset_id: current.asset_id, template_id: current.template_id },
      },
    );
    return readBack(trx, id);
  });
}
