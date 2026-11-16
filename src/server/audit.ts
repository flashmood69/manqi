// Audit trail (PRD IAM-06, WO-10): every business mutation writes one `audit_events` row in the
// same transaction as the change, so the record and its audit commit or roll back together.
// Never put passwords, tokens or other secrets in `details`.
//
// Each row also notifies the real-time hub (ARCHITECTURE §13, DECISIONS B-66): PostgreSQL
// delivers a NOTIFY only when the transaction commits, so a rolled-back change sends nothing
// and no browser refetches before the change is visible. The payload is the entity type, id
// and site, never the details.

import { type Kysely, sql, type Transaction } from 'kysely';
import { newId } from '../shared/ids.ts';
import type { SessionUser } from '../shared/schemas/auth.ts';
import type { Database } from './db/schema.ts';

/** The PostgreSQL NOTIFY channel of changed records, listened to by `http/live-events.ts`. */
export const CHANGES_CHANNEL = 'manqi_changes';

export type AuditActor = { type: 'user' | 'api_key'; id: string } | { type: 'system' };

export type AuditEvent = {
  /** `<entity>.<verb>`, e.g. `site.update`. */
  action: string;
  entity_type: string;
  entity_id: string | null;
  /** Site of the record; null for records of no site (users, lookups, settings). */
  site_id?: string | null;
  details?: Record<string, unknown>;
};

/** The actor for a change made by a signed-in user. */
export function userActor(user: Pick<SessionUser, 'id'>): AuditActor {
  return { type: 'user', id: user.id };
}

export async function audit(
  db: Kysely<Database> | Transaction<Database>,
  ctx: { now: Date; actor: AuditActor },
  event: AuditEvent,
): Promise<void> {
  await db
    .insertInto('audit_events')
    .values({
      id: newId(),
      occurred_at: ctx.now,
      actor_type: ctx.actor.type,
      actor_id: ctx.actor.type === 'system' ? null : ctx.actor.id,
      action: event.action,
      entity_type: event.entity_type,
      entity_id: event.entity_id,
      site_id: event.site_id ?? null,
      details: JSON.stringify(event.details ?? {}),
    })
    // Same statement as the insert: one round trip, and identical payloads within one
    // transaction are delivered once.
    .returning(
      sql<string>`pg_notify(${CHANGES_CHANNEL}, json_build_object('entity', entity_type, 'id', entity_id, 'site_id', site_id)::text)`.as(
        'notified',
      ),
    )
    .execute();
}

/**
 * The fields of `after` that differ from `before`, as `{ field: { from, to } }`, for
 * `*.update` audit details.
 */
export function changedFields<T extends Record<string, unknown>>(
  before: T,
  after: Partial<T>,
): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const [key, to] of Object.entries(after)) {
    if (to !== undefined && before[key] !== to) changes[key] = { from: before[key], to };
  }
  return changes;
}
