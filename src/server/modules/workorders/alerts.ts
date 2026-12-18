// The alerts linked to a work order (PRD IOT-05, DECISIONS B-94, B-96): the alert that created
// a rule-generated WO and the later episodes of the same rule while the WO was open. They are
// the WO's provenance (rule, reading) and stand in for timeline entries, like part movements
// (B-61). Readable by whoever may view the WO.

import type { WoAlert } from '../../../shared/schemas/rules.ts';
import { readableWorkOrder, type WorkOrdersContext } from './service.ts';

/** Oldest first, so the alert that created the WO (if any) comes first. */
export async function listWoAlerts(ctx: WorkOrdersContext, woId: string): Promise<WoAlert[]> {
  const wo = await readableWorkOrder(ctx, woId);
  const rows = await ctx.db
    .selectFrom('alerts as a')
    .innerJoin('rules as r', 'r.id', 'a.rule_id')
    .innerJoin('sensors as s', 's.id', 'r.sensor_id')
    .select([
      'a.id',
      'a.rule_id',
      'r.name as rule_name',
      's.id as sensor_id',
      's.sensor_key',
      's.unit',
      'r.operator',
      'r.threshold',
      'a.fired_at',
      'a.value',
      'a.cleared_at',
      'a.acknowledged_at',
    ])
    .where('a.wo_id', '=', woId)
    .orderBy('a.fired_at')
    .orderBy('a.id')
    .execute();
  return rows.map((r) => ({
    ...r,
    fired_at: r.fired_at.toISOString(),
    cleared_at: r.cleared_at?.toISOString() ?? null,
    acknowledged_at: r.acknowledged_at?.toISOString() ?? null,
    is_origin: r.id === wo.alert_id,
  }));
}
