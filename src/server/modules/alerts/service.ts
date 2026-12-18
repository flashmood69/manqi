// The alert log (PRD IOT-06; DECISIONS B-94, B-98). Staff of a site read its alerts
// (`sensors.view`, PRD §13 "Sensors and rules") and acknowledge them (`alerts.acknowledge`).
// Alerts are written by rule evaluation (src/server/rules/evaluate.ts) and cleared by readings
// or rule resets; acknowledging only records who has seen one: it never touches the rule, the
// alert's clearing or its work order.

import { sql } from 'kysely';
import { can } from '../../../shared/domain/permissions.ts';
import { AppError } from '../../../shared/errors.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { Alert, AlertListQuery } from '../../../shared/schemas/rules.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import { siteScope } from '../../http/authorize.ts';

export type AlertsContext = { db: Db; now: Date; user: SessionUser };

function notFound(id: string): AppError {
  return new AppError('NOT_FOUND', 'Alert not found.', { id });
}

function alertRows(db: Db) {
  return db
    .selectFrom('alerts as al')
    .innerJoin('rules as r', 'r.id', 'al.rule_id')
    .innerJoin('sensors as s', 's.id', 'r.sensor_id')
    .innerJoin('assets as a', 'a.id', 's.asset_id')
    .innerJoin('sites as si', 'si.id', 'al.site_id')
    .leftJoin('users as u', 'u.id', 'al.acknowledged_by')
    .leftJoin('work_orders as w', 'w.id', 'al.wo_id');
}

type Rows = ReturnType<typeof alertRows>;

function selectAlert(rows: Rows) {
  return rows.select([
    'al.id',
    'al.site_id',
    'si.code as site_code',
    'a.id as asset_id',
    'a.code as asset_code',
    'a.name as asset_name',
    'r.id as rule_id',
    'r.name as rule_name',
    's.id as sensor_id',
    's.sensor_key',
    's.unit',
    'r.operator',
    'r.threshold',
    'al.fired_at',
    'al.value',
    'al.cleared_at',
    'al.acknowledged_at',
    'al.acknowledged_by',
    'u.name as acknowledged_by_name',
    'al.wo_id',
    'w.number as wo_number',
  ]);
}

type AlertRow = Omit<Alert, 'fired_at' | 'cleared_at' | 'acknowledged_at'> & {
  fired_at: Date;
  cleared_at: Date | null;
  acknowledged_at: Date | null;
};

function toAlert(row: AlertRow): Alert {
  return {
    ...row,
    fired_at: row.fired_at.toISOString(),
    cleared_at: row.cleared_at?.toISOString() ?? null,
    acknowledged_at: row.acknowledged_at?.toISOString() ?? null,
  };
}

/** The alerts of the user's sites, newest first, by view and optional site and asset. */
export async function listAlerts(
  ctx: AlertsContext,
  query: AlertListQuery,
): Promise<ListResponse<Alert>> {
  const scope = siteScope(ctx.user);
  let rows = alertRows(ctx.db);
  if (scope !== null) {
    rows =
      scope.length === 0 ? rows.where(sql<boolean>`false`) : rows.where('al.site_id', 'in', scope);
  }
  if (query.site_id !== undefined) rows = rows.where('al.site_id', '=', query.site_id);
  if (query.asset_id !== undefined) rows = rows.where('a.id', '=', query.asset_id);
  if (query.view === 'unacknowledged') rows = rows.where('al.acknowledged_at', 'is', null);
  if (query.view === 'active') rows = rows.where('al.cleared_at', 'is', null);
  const { total } = await rows
    .select((eb) => eb.fn.countAll<number>().as('total'))
    .executeTakeFirstOrThrow();
  const items = await selectAlert(rows)
    .orderBy('al.fired_at', 'desc')
    .orderBy('al.id', 'desc')
    .limit(query.limit)
    .offset(query.offset)
    .execute();
  return { items: items.map(toAlert), total: Number(total) };
}

async function readAlert(db: Db, id: string): Promise<Alert> {
  const row = await selectAlert(alertRows(db)).where('al.id', '=', id).executeTakeFirstOrThrow();
  return toAlert(row);
}

/**
 * Records that the user has seen the alert (B-98). Repeating it changes nothing and answers the
 * alert as it is, so it needs no `op_id`; the first acknowledgement stays.
 */
export async function acknowledgeAlert(ctx: AlertsContext, id: string): Promise<Alert> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await trx
      .selectFrom('alerts')
      .select(['id', 'site_id', 'rule_id', 'acknowledged_at'])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!current || !can(ctx.user, 'alerts.acknowledge', { site_id: current.site_id })) {
      throw notFound(id);
    }
    if (current.acknowledged_at !== null) return readAlert(trx, id);
    await trx
      .updateTable('alerts')
      .set({ acknowledged_at: ctx.now, acknowledged_by: ctx.user.id, updated_at: ctx.now })
      .where('id', '=', id)
      .execute();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'alert.acknowledge',
        entity_type: 'alert',
        entity_id: id,
        site_id: current.site_id,
        details: { rule_id: current.rule_id },
      },
    );
    return readAlert(trx, id);
  });
}

/** The dashboard's alerts card (B-72, B-98): counts and the newest unacknowledged alerts. */
export async function alertSummary(
  db: Db,
  sites: readonly string[] | null,
  limit: number,
): Promise<{ unacknowledged: number; active: number; items: Alert[] }> {
  let rows = alertRows(db);
  if (sites !== null) rows = rows.where('al.site_id', 'in', sites);
  const counts = await rows
    .select([
      sql<string>`count(*) filter (where ${sql.ref('al.acknowledged_at')} is null)`.as(
        'unacknowledged',
      ),
      sql<string>`count(*) filter (where ${sql.ref('al.cleared_at')} is null)`.as('active'),
    ])
    .executeTakeFirstOrThrow();
  const items = await selectAlert(rows)
    .where('al.acknowledged_at', 'is', null)
    .orderBy('al.fired_at', 'desc')
    .orderBy('al.id', 'desc')
    .limit(limit)
    .execute();
  return {
    unacknowledged: Number(counts.unacknowledged),
    active: Number(counts.active),
    items: items.map(toAlert),
  };
}
