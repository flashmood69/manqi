// The audit log, read-only (PRD IAM-06, WO-10). Admins see every event; Managers see the
// events of their own sites, never site-less ones such as users, lookups or sign-ins
// (DECISIONS B-24). Nothing in ManQI updates or deletes audit events.

import { stringifyCsv } from '../../../shared/csv.ts';
import {
  AUDIT_EXPORT_MAX_ROWS,
  type AuditEventItem,
  type AuditQuery,
} from '../../../shared/schemas/audit.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { Db } from '../../db/connection.ts';
import { siteScope } from '../../http/authorize.ts';

export type AuditContext = { db: Db; user: SessionUser };

type Filters = Omit<AuditQuery, 'format' | 'limit' | 'offset'>;

/** The filtered, scoped query; null when the user can see nothing at all. */
function baseQuery(ctx: AuditContext, filters: Filters) {
  const scope = siteScope(ctx.user);
  if (scope !== null && scope.length === 0) return null;

  let q = ctx.db
    .selectFrom('audit_events as e')
    .leftJoin('users as u', (join) =>
      join.onRef('u.id', '=', 'e.actor_id').on('e.actor_type', '=', 'user'),
    )
    .leftJoin('api_keys as k', (join) =>
      join.onRef('k.id', '=', 'e.actor_id').on('e.actor_type', '=', 'api_key'),
    )
    .leftJoin('sites as s', 's.id', 'e.site_id');
  if (scope !== null) q = q.where('e.site_id', 'in', scope);
  if (filters.entity_type) q = q.where('e.entity_type', '=', filters.entity_type);
  if (filters.entity_id) q = q.where('e.entity_id', '=', filters.entity_id);
  if (filters.actor_id) q = q.where('e.actor_id', '=', filters.actor_id);
  if (filters.action) q = q.where('e.action', '=', filters.action);
  if (filters.site_id) q = q.where('e.site_id', '=', filters.site_id);
  if (filters.from) q = q.where('e.occurred_at', '>=', new Date(filters.from));
  if (filters.to) q = q.where('e.occurred_at', '<', new Date(filters.to));
  return q;
}

async function fetchItems(
  ctx: AuditContext,
  filters: Filters,
  limit: number,
  offset: number,
): Promise<AuditEventItem[]> {
  const q = baseQuery(ctx, filters);
  if (q === null) return [];
  const rows = await q
    .select((eb) => [
      'e.id',
      'e.occurred_at',
      'e.actor_type',
      'e.actor_id',
      eb.fn.coalesce('u.name', 'k.name').as('actor_name'),
      'e.action',
      'e.entity_type',
      'e.entity_id',
      'e.site_id',
      's.code as site_code',
      'e.details',
    ])
    .orderBy('e.occurred_at', 'desc')
    .orderBy('e.id', 'desc')
    .limit(limit)
    .offset(offset)
    .execute();
  return rows.map((r) => ({
    ...r,
    occurred_at: r.occurred_at.toISOString(),
    details: r.details,
  }));
}

export async function listAuditEvents(
  ctx: AuditContext,
  query: AuditQuery,
): Promise<ListResponse<AuditEventItem>> {
  const q = baseQuery(ctx, query);
  if (q === null) return { items: [], total: 0 };
  const { total } = await q
    .select((eb) => eb.fn.countAll<number>().as('total'))
    .executeTakeFirstOrThrow();
  return { items: await fetchItems(ctx, query, query.limit, query.offset), total };
}

/** The same filtered, scoped list as JSON, at most AUDIT_EXPORT_MAX_ROWS events. */
export async function exportAuditEventsJson(
  ctx: AuditContext,
  filters: Filters,
): Promise<{ items: AuditEventItem[]; truncated: boolean }> {
  const items = await fetchItems(ctx, filters, AUDIT_EXPORT_MAX_ROWS + 1, 0);
  return {
    items: items.slice(0, AUDIT_EXPORT_MAX_ROWS),
    truncated: items.length > AUDIT_EXPORT_MAX_ROWS,
  };
}

const CSV_HEADER = [
  'occurred_at',
  'actor_type',
  'actor_id',
  'actor_name',
  'action',
  'entity_type',
  'entity_id',
  'site_id',
  'site_code',
  'details',
];

/**
 * The same filtered, scoped list as CSV (DECISIONS B-10), newest first, at most
 * AUDIT_EXPORT_MAX_ROWS rows; a final line says when more events matched.
 */
export async function exportAuditEventsCsv(ctx: AuditContext, filters: Filters): Promise<string> {
  const items = await fetchItems(ctx, filters, AUDIT_EXPORT_MAX_ROWS + 1, 0);
  const truncated = items.length > AUDIT_EXPORT_MAX_ROWS;
  const rows = items
    .slice(0, AUDIT_EXPORT_MAX_ROWS)
    .map((e) => [
      e.occurred_at,
      e.actor_type,
      e.actor_id,
      e.actor_name,
      e.action,
      e.entity_type,
      e.entity_id,
      e.site_id,
      e.site_code,
      JSON.stringify(e.details),
    ]);
  if (truncated) {
    rows.push([
      `TRUNCATED: more than ${AUDIT_EXPORT_MAX_ROWS} events match; narrow the filters (e.g. dates) and export again.`,
    ]);
  }
  return stringifyCsv([CSV_HEADER, ...rows], { bom: true });
}
