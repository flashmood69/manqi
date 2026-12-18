// Rule evaluation on ingest (ARCHITECTURE §11, PRD IOT-05, DECISIONS B-08, B-94–B-96). Called by
// ingest() inside its transaction with the in-order readings it stored, so readings, rule state,
// alerts and work orders commit together. The state machine is `evaluateRule()` in
// shared/domain/rules.ts; this module reads its inputs and writes its result:
//
// - `fired`: one alert; for `alert_wo` rules, a work order unless one from the same rule is
//   still open (then the alert is linked to it), and none for a decommissioned asset;
//   the site's managers (and that WO's assignee) are notified (B-11, B-98);
// - `cleared`: the rule's uncleared alert gets `cleared_at`.
//
// The rules are locked in id order, so concurrent ingest calls for one sensor are serialized
// and each rule's `evaluated_at` is read under the lock.

import type { Selectable } from 'kysely';
import { alertFiredRecipients } from '../../shared/domain/notifications.ts';
import { PM_BLOCKING_STATUSES, siteToday } from '../../shared/domain/pm.ts';
import { evaluateRule, type RuleTransition } from '../../shared/domain/rules.ts';
import { newId } from '../../shared/ids.ts';
import type { PmTemplateStep } from '../../shared/schemas/pm.ts';
import { audit } from '../audit.ts';
import type { Db } from '../db/connection.ts';
import type { RulesTable } from '../db/schema.ts';
import { notify, siteManagerIds } from '../modules/notifications/service.ts';
import { notifyWorkOrder } from '../modules/workorders/notify.ts';

type Rule = Selectable<RulesTable>;
type Reading = { sensor_id: string; at: Date; value: number };

const SYSTEM = { type: 'system' } as const;

export async function evaluateRules(
  trx: Db,
  now: Date,
  readings: readonly Reading[],
): Promise<void> {
  if (readings.length === 0) return;
  const sensorIds = [...new Set(readings.map((r) => r.sensor_id))];
  const rules = await trx
    .selectFrom('rules')
    .selectAll()
    .where('sensor_id', 'in', sensorIds)
    .where('is_active', '=', true)
    .where('archived_at', 'is', null)
    .orderBy('id')
    .forUpdate()
    .execute();
  if (rules.length === 0) return;

  for (const rule of rules) {
    const current = {
      state: rule.state,
      pending_since: rule.pending_since,
      evaluated_at: rule.evaluated_at,
    };
    const result = evaluateRule(
      rule,
      current,
      readings.filter((r) => r.sensor_id === rule.sensor_id),
    );
    // Every reading was at or before the rule's mark: nothing changed.
    if (result.state === current) continue;
    // Bookkeeping, not an edit: no version bump, no audit (B-96).
    await trx
      .updateTable('rules')
      .set({
        state: result.state.state,
        pending_since: result.state.pending_since,
        evaluated_at: result.state.evaluated_at,
      })
      .where('id', '=', rule.id)
      .execute();
    for (const transition of result.transitions) {
      if (transition.kind === 'fired') await fire(trx, now, rule, transition);
      else await clear(trx, now, rule, transition);
    }
  }
}

async function fire(trx: Db, now: Date, rule: Rule, t: RuleTransition): Promise<void> {
  const alert = await trx
    .insertInto('alerts')
    .values({
      id: newId(),
      site_id: rule.site_id,
      rule_id: rule.id,
      fired_at: t.at,
      value: t.value,
      created_at: now,
      updated_at: now,
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  const asset = await trx
    .selectFrom('sensors as s')
    .innerJoin('assets as a', 'a.id', 's.asset_id')
    .select(['a.id', 'a.code', 'a.status'])
    .where('s.id', '=', rule.sensor_id)
    .executeTakeFirstOrThrow();
  let woId: string | null = null;
  let woAssigneeId: string | null = null;
  let woCreated = false;
  if (rule.action === 'alert_wo') {
    if (asset.status !== 'decommissioned') {
      const open = await trx
        .selectFrom('work_orders as w')
        .innerJoin('alerts as a', 'a.id', 'w.alert_id')
        .select(['w.id', 'w.assignee_id'])
        .where('a.rule_id', '=', rule.id)
        .where('w.status', 'in', PM_BLOCKING_STATUSES)
        .orderBy('w.created_at', 'desc')
        .orderBy('w.id', 'desc')
        .limit(1)
        .executeTakeFirst();
      if (open) {
        woId = open.id;
        woAssigneeId = open.assignee_id;
      } else {
        woId = await createWorkOrder(trx, now, rule, asset.id, alert.id);
        woCreated = true;
      }
      await trx.updateTable('alerts').set({ wo_id: woId }).where('id', '=', alert.id).execute();
    }
  }

  await audit(
    trx,
    { now, actor: SYSTEM },
    {
      action: 'alert.fire',
      entity_type: 'alert',
      entity_id: alert.id,
      site_id: rule.site_id,
      details: {
        rule_id: rule.id,
        sensor_id: rule.sensor_id,
        fired_at: t.at.toISOString(),
        value: t.value,
        wo_id: woId,
        wo_created: woCreated,
      },
    },
  );
  // B-11: the site's managers, and the assignee of the open WO the alert joined (a new one has
  // none). Not for clearing.
  await notify(trx, now, {
    user_ids: alertFiredRecipients({
      siteManagerIds: await siteManagerIds(trx, rule.site_id),
      woAssigneeId,
    }),
    kind: 'alert_fired',
    site_id: rule.site_id,
    entity_type: 'alert',
    entity_id: alert.id,
    params: { asset: asset.code, rule: rule.name },
  });
}

async function clear(trx: Db, now: Date, rule: Rule, t: RuleTransition): Promise<void> {
  const cleared = await trx
    .updateTable('alerts')
    .set({ cleared_at: t.at, updated_at: now })
    .where('rule_id', '=', rule.id)
    .where('cleared_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
  if (!cleared) return;
  await audit(
    trx,
    { now, actor: SYSTEM },
    {
      action: 'alert.clear',
      entity_type: 'alert',
      entity_id: cleared.id,
      site_id: rule.site_id,
      details: {
        rule_id: rule.id,
        cleared_at: t.at.toISOString(),
        value: t.value,
        reason: 'reading',
      },
    },
  );
}

/**
 * The rule's work order (B-96): with a PM template, preventive work with the template's title,
 * description, estimate and checklist (condition-based PM), due and planned today (B-99);
 * otherwise corrective work titled with the rule's name, unplanned. Unassigned, no category.
 */
async function createWorkOrder(
  trx: Db,
  now: Date,
  rule: Rule,
  assetId: string,
  alertId: string,
): Promise<string> {
  const template = rule.pm_template_id
    ? await trx
        .selectFrom('pm_templates')
        .selectAll()
        .where('id', '=', rule.pm_template_id)
        .executeTakeFirstOrThrow()
    : null;
  const steps = (template?.checklist ?? []) as PmTemplateStep[];
  // Condition-based PM is due and planned on the site's today, like meter PM, so it shows on
  // the calendar and counts in PM compliance (B-99).
  let today: string | null = null;
  if (template) {
    const site = await trx
      .selectFrom('sites')
      .select('time_zone')
      .where('id', '=', rule.site_id)
      .executeTakeFirstOrThrow();
    today = siteToday(now, site.time_zone);
  }

  const wo = await trx
    .insertInto('work_orders')
    .values({
      id: newId(),
      site_id: rule.site_id,
      asset_id: assetId,
      kind: template ? 'preventive' : 'corrective',
      title: template ? template.name : rule.name,
      description: template ? template.description : '',
      priority: rule.wo_priority ?? 'medium',
      estimated_minutes: template ? template.estimated_minutes : null,
      planned_start_on: today,
      due_on: today,
      created_by: null,
      alert_id: alertId,
      created_at: now,
      updated_at: now,
    })
    .returningAll()
    .executeTakeFirstOrThrow();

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
    { now, actor: SYSTEM },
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
        estimated_minutes: wo.estimated_minutes,
        planned_start_on: wo.planned_start_on,
        due_on: wo.due_on,
        rule_id: rule.id,
        alert_id: alertId,
        pm_template_id: template?.id ?? null,
        checklist_steps: steps.length,
      },
    },
  );
  // A Critical WO notifies the site's managers (B-11, B-70); there is no assignee.
  await notifyWorkOrder(trx, now, { before: null, after: wo, actorId: null });
  return wo.id;
}
