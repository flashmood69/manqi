// Rules on sensors (PRD IOT-04; ARCHITECTURE §11; DECISIONS B-94, B-97). Staff of the sensor's
// site read them (`sensors.view`); its Admins and Managers add, change, archive and restore them
// (`sensors.manage`, PRD §13 "Sensors and rules"). A rule's sensor never changes. Evaluation
// state is written by ingestion (src/server/rules/evaluate.ts); edits that change what the rule
// compares, or switch it off, reset it (src/server/rules/reset.ts).

import { type Selectable, sql } from 'kysely';
import { can } from '../../../shared/domain/permissions.ts';
import { actionConfigIssue, conditionChanged } from '../../../shared/domain/rules.ts';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { CreateRule, Rule, UpdateRule } from '../../../shared/schemas/rules.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import type { RulesTable } from '../../db/schema.ts';
import { type ResetReason, resetRule } from '../../rules/reset.ts';

export type RulesContext = { db: Db; now: Date; user: SessionUser };

type RuleRow = Selectable<RulesTable>;

/** The fields a PATCH may change, in the order audit details list them. */
const FIELDS = [
  'name',
  'operator',
  'threshold',
  'duration_s',
  'hysteresis',
  'action',
  'wo_priority',
  'pm_template_id',
  'is_active',
] as const;

function notFound(id: string): AppError {
  return new AppError('NOT_FOUND', 'Rule not found.', { id });
}

function invalid(path: string, message: string): AppError {
  return new AppError('VALIDATION_FAILED', 'The request is invalid.', {
    issues: [{ path, message }],
  });
}

function rulesWithNames(db: Db) {
  return db
    .selectFrom('rules as r')
    .innerJoin('sensors as s', 's.id', 'r.sensor_id')
    .leftJoin('pm_templates as t', 't.id', 'r.pm_template_id')
    .selectAll('r')
    .select(['s.asset_id', 's.sensor_key', 's.unit', 't.name as pm_template_name']);
}

type RuleWithNames = RuleRow & {
  asset_id: string;
  sensor_key: string;
  unit: string;
  pm_template_name: string | null;
};

function toRule(row: RuleWithNames): Rule {
  return {
    id: row.id,
    site_id: row.site_id,
    asset_id: row.asset_id,
    sensor_id: row.sensor_id,
    sensor_key: row.sensor_key,
    unit: row.unit,
    name: row.name,
    operator: row.operator,
    threshold: row.threshold,
    duration_s: row.duration_s,
    hysteresis: row.hysteresis,
    action: row.action,
    wo_priority: row.wo_priority,
    pm_template_id: row.pm_template_id,
    pm_template_name: row.pm_template_name,
    is_active: row.is_active,
    state: row.state,
    pending_since: row.pending_since?.toISOString() ?? null,
    evaluated_at: row.evaluated_at?.toISOString() ?? null,
    version: row.version,
    archived_at: row.archived_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

async function readRule(db: Db, id: string): Promise<Rule> {
  return toRule(await rulesWithNames(db).where('r.id', '=', id).executeTakeFirstOrThrow());
}

/** The rule, locked, if the user manages its site; otherwise 404. */
async function lockRule(ctx: RulesContext, trx: Db, id: string): Promise<RuleRow> {
  const row = await trx
    .selectFrom('rules')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!row || !can(ctx.user, 'sensors.manage', { site_id: row.site_id })) throw notFound(id);
  return row;
}

/** A newly chosen template must be active (as for PM schedules, B-56). */
async function checkTemplate(trx: Db, id: string | null): Promise<void> {
  if (id === null) return;
  const row = await trx
    .selectFrom('pm_templates')
    .select('id')
    .where('id', '=', id)
    .where('archived_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw invalid('pm_template_id', 'must be an active PM template');
}

function checkAction(config: Parameters<typeof actionConfigIssue>[0]): void {
  const issue = actionConfigIssue(config);
  if (issue) throw invalid(issue.path, issue.message);
}

/** The rules of an asset's sensors, by sensor key and name; archived ones on request. */
export async function listAssetRules(
  ctx: RulesContext,
  assetId: string,
  options: { include_archived: boolean },
): Promise<ListResponse<Rule>> {
  const asset = await ctx.db
    .selectFrom('assets')
    .select(['id', 'site_id'])
    .where('id', '=', assetId)
    .executeTakeFirst();
  if (!asset || !can(ctx.user, 'sensors.view', { site_id: asset.site_id })) {
    throw new AppError('NOT_FOUND', 'Asset not found.', { id: assetId });
  }
  let query = rulesWithNames(ctx.db).where('s.asset_id', '=', asset.id);
  if (!options.include_archived) query = query.where('r.archived_at', 'is', null);
  const rows = await query.orderBy('s.sensor_key').orderBy('r.name').orderBy('r.id').execute();
  return { items: rows.map(toRule), total: rows.length };
}

/** Adds a rule to an active sensor; a retry with the same `op_id` answers the first rule. */
export async function createRule(
  ctx: RulesContext,
  sensorId: string,
  input: CreateRule,
): Promise<Rule> {
  return ctx.db.transaction().execute(async (trx) => {
    const sensor = await trx
      .selectFrom('sensors as s')
      .innerJoin('assets as a', 'a.id', 's.asset_id')
      .select([
        's.id',
        's.site_id',
        's.sensor_key',
        's.archived_at',
        'a.archived_at as asset_archived_at',
      ])
      .where('s.id', '=', sensorId)
      // The sensor only: archiving it waits until the rule is in, and resets it then.
      .modifyEnd(sql`for share of s`)
      .executeTakeFirst();
    if (!sensor || !can(ctx.user, 'sensors.manage', { site_id: sensor.site_id })) {
      throw new AppError('NOT_FOUND', 'Sensor not found.', { id: sensorId });
    }
    const existing = await trx
      .selectFrom('rules')
      .select('id')
      .where('op_id', '=', input.op_id)
      .executeTakeFirst();
    if (existing) return readRule(trx, existing.id);
    if (sensor.archived_at !== null) {
      throw new AppError('SENSOR_ARCHIVED', 'The sensor is archived. Restore it first.', {
        id: sensor.id,
      });
    }
    if (sensor.asset_archived_at !== null) {
      throw new AppError('ASSET_ARCHIVED', 'The asset is archived. Restore it first.', {
        id: sensorId,
      });
    }
    checkAction(input);
    await checkTemplate(trx, input.pm_template_id);

    const row = await trx
      .insertInto('rules')
      .values({
        id: newId(),
        op_id: input.op_id,
        site_id: sensor.site_id,
        sensor_id: sensor.id,
        name: input.name,
        operator: input.operator,
        threshold: input.threshold,
        duration_s: input.duration_s,
        hysteresis: input.hysteresis,
        action: input.action,
        wo_priority: input.wo_priority,
        pm_template_id: input.pm_template_id,
        is_active: input.is_active,
        created_at: ctx.now,
        updated_at: ctx.now,
      })
      .onConflict((oc) => oc.column('op_id').doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!row) {
      // A concurrent retry with the same op_id won the insert.
      const winner = await trx
        .selectFrom('rules')
        .select('id')
        .where('op_id', '=', input.op_id)
        .executeTakeFirstOrThrow();
      return readRule(trx, winner.id);
    }
    const { op_id: _opId, ...details } = input;
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'rule.create',
        entity_type: 'rule',
        entity_id: row.id,
        site_id: sensor.site_id,
        details: { sensor_id: sensor.id, sensor_key: sensor.sensor_key, ...details },
      },
    );
    return readRule(trx, row.id);
  });
}

/**
 * Changes a rule (`version` must match). The merged rule is checked as a whole. A changed
 * condition or deactivation resets it and clears its open alert (B-97); other changes keep its
 * state.
 */
export async function updateRule(ctx: RulesContext, id: string, input: UpdateRule): Promise<Rule> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockRule(ctx, trx, id);
    if (current.version !== input.version) {
      throw new AppError('VERSION_CONFLICT', 'The rule was changed by someone else.', {
        current: await readRule(trx, id),
      });
    }
    const merged = { ...current };
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const field of FIELDS) {
      const value = input[field];
      if (value === undefined || value === current[field]) continue;
      changes[field] = { from: current[field], to: value };
      (merged as Record<string, unknown>)[field] = value;
    }
    if (Object.keys(changes).length === 0) return readRule(trx, id);
    checkAction(merged);
    if (changes.pm_template_id) await checkTemplate(trx, merged.pm_template_id);

    await trx
      .updateTable('rules')
      .set({
        name: merged.name,
        operator: merged.operator,
        threshold: merged.threshold,
        duration_s: merged.duration_s,
        hysteresis: merged.hysteresis,
        action: merged.action,
        wo_priority: merged.wo_priority,
        pm_template_id: merged.pm_template_id,
        is_active: merged.is_active,
        version: current.version + 1,
        updated_at: ctx.now,
      })
      .where('id', '=', id)
      .execute();

    const reason: ResetReason | null =
      current.is_active && !merged.is_active
        ? 'rule_deactivated'
        : conditionChanged(current, merged)
          ? 'rule_changed'
          : null;
    const actor = userActor(ctx.user);
    if (reason) await resetRule(trx, { now: ctx.now, actor }, current, reason);
    const after = await readRule(trx, id);
    await audit(
      trx,
      { now: ctx.now, actor },
      {
        action: 'rule.update',
        entity_type: 'rule',
        entity_id: id,
        site_id: current.site_id,
        details: {
          name: after.name,
          sensor_key: after.sensor_key,
          changes,
          reset: reason !== null,
        },
      },
    );
    return after;
  });
}

/** Archives or restores; repeating either changes nothing. Archiving resets the rule (B-97). */
export async function setRuleArchived(
  ctx: RulesContext,
  id: string,
  archived: boolean,
): Promise<Rule> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockRule(ctx, trx, id);
    if ((current.archived_at !== null) === archived) return readRule(trx, id);
    await trx
      .updateTable('rules')
      .set({
        archived_at: archived ? ctx.now : null,
        version: current.version + 1,
        updated_at: ctx.now,
      })
      .where('id', '=', id)
      .execute();
    const actor = userActor(ctx.user);
    if (archived) await resetRule(trx, { now: ctx.now, actor }, current, 'rule_archived');
    await audit(
      trx,
      { now: ctx.now, actor },
      {
        action: archived ? 'rule.archive' : 'rule.restore',
        entity_type: 'rule',
        entity_id: id,
        site_id: current.site_id,
        details: { name: current.name },
      },
    );
    return readRule(trx, id);
  });
}
