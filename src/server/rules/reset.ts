// Resetting rules (DECISIONS B-97): a changed condition, deactivating or archiving a rule, or
// archiving its sensor, puts the rule back to `normal` and clears its open alert at the time of
// the change. The rule keeps its `evaluated_at` mark, so only readings after it drive it again.
// Callers hold the rule rows locked (`FOR UPDATE`, in id order, after the sensor as ingest does).

import { resetClearedAt, resetRuleState } from '../../shared/domain/rules.ts';
import { type AuditActor, audit } from '../audit.ts';
import type { Db } from '../db/connection.ts';

export type ResetReason = 'rule_changed' | 'rule_deactivated' | 'rule_archived' | 'sensor_archived';

type ResettableRule = {
  id: string;
  site_id: string;
  state: 'normal' | 'pending' | 'firing';
  pending_since: Date | null;
  evaluated_at: Date | null;
};

export async function resetRule(
  trx: Db,
  ctx: { now: Date; actor: AuditActor },
  rule: ResettableRule,
  reason: ResetReason,
): Promise<void> {
  if (rule.state !== 'normal') {
    const next = resetRuleState(rule);
    await trx
      .updateTable('rules')
      .set({ state: next.state, pending_since: next.pending_since })
      .where('id', '=', rule.id)
      .execute();
  }
  const open = await trx
    .selectFrom('alerts')
    .select(['id', 'fired_at'])
    .where('rule_id', '=', rule.id)
    .where('cleared_at', 'is', null)
    .executeTakeFirst();
  if (!open) return;
  const clearedAt = resetClearedAt(ctx.now, open.fired_at);
  await trx
    .updateTable('alerts')
    .set({ cleared_at: clearedAt, updated_at: ctx.now })
    .where('id', '=', open.id)
    .execute();
  await audit(trx, ctx, {
    action: 'alert.clear',
    entity_type: 'alert',
    entity_id: open.id,
    site_id: rule.site_id,
    details: { rule_id: rule.id, cleared_at: clearedAt.toISOString(), reason },
  });
}
