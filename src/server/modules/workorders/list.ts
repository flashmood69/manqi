// Work-order lists (PRD PM-05, WO-11, DECISIONS B-03, B-10, B-18, B-46): the backlog with its
// filters, "my work" (`assignee_id=me`), the week calendar (`planned_from`/`planned_to`), and
// their CSV/JSON export; plus who a WO of a site can be assigned to.

import { sql } from 'kysely';
import { can } from '../../../shared/domain/permissions.ts';
import { AppError } from '../../../shared/errors.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import {
  type Assignee,
  type WorkOrderListItem,
  type WorkOrderListQuery,
  woNumber,
} from '../../../shared/schemas/work-orders.ts';
import type { Db } from '../../db/connection.ts';
import { likeContains } from '../../db/sql.ts';
import { siteScope } from '../../http/authorize.ts';
import { toWorkOrder, type WorkOrdersContext } from './service.ts';

/** Critical first (WO-02); used to sort the backlog. */
const priorityRank = sql<number>`case wo.priority
  when 'critical' then 0 when 'high' then 1 when 'medium' then 2 else 3 end`;

function filtered(ctx: WorkOrdersContext, scope: readonly string[] | null, q: WorkOrderListQuery) {
  let base = ctx.db
    .selectFrom('work_orders as wo')
    .leftJoin('assets as a', 'a.id', 'wo.asset_id')
    .leftJoin('users as u', 'u.id', 'wo.assignee_id')
    .leftJoin('work_orders as p', 'p.id', 'wo.parent_wo_id');
  if (scope !== null) base = base.where('wo.site_id', 'in', scope);
  if (q.site_id !== undefined) base = base.where('wo.site_id', '=', q.site_id);
  if (q.status !== undefined) base = base.where('wo.status', 'in', q.status);
  if (q.priority !== undefined) base = base.where('wo.priority', '=', q.priority);
  if (q.kind !== undefined) base = base.where('wo.kind', '=', q.kind);
  if (q.assignee_id === 'me') base = base.where('wo.assignee_id', '=', ctx.user.id);
  else if (q.assignee_id === 'none') base = base.where('wo.assignee_id', 'is', null);
  else if (q.assignee_id !== undefined) base = base.where('wo.assignee_id', '=', q.assignee_id);
  if (q.category_id !== undefined) base = base.where('wo.category_id', '=', q.category_id);
  if (q.asset_id !== undefined) base = base.where('wo.asset_id', '=', q.asset_id);
  if (q.parent_wo_id !== undefined) base = base.where('wo.parent_wo_id', '=', q.parent_wo_id);
  if (q.planned_from !== undefined) {
    base = base.where('wo.planned_start_on', '>=', q.planned_from);
  }
  if (q.planned_to !== undefined) base = base.where('wo.planned_start_on', '<=', q.planned_to);
  if (q.due_before !== undefined) base = base.where('wo.due_on', '<', q.due_before);
  if (q.q) {
    const term = likeContains(q.q);
    base = base.where((eb) =>
      eb.or([
        eb('wo.title', 'ilike', term),
        eb('a.code', 'ilike', term),
        eb('a.name', 'ilike', term),
      ]),
    );
  }
  return base;
}

/** Work orders of the user's sites matching the filters, in the chosen order (B-46). */
export async function listWorkOrders(
  ctx: WorkOrdersContext,
  query: WorkOrderListQuery,
): Promise<ListResponse<WorkOrderListItem>> {
  const scope = siteScope(ctx.user);
  if (scope !== null && scope.length === 0) return { items: [], total: 0 };
  const base = filtered(ctx, scope, query);
  const { total } = await base
    .select((eb) => eb.fn.countAll<number>().as('total'))
    .executeTakeFirstOrThrow();

  let ordered = base
    .selectAll('wo')
    .select([
      'a.code as asset_code',
      'a.name as asset_name',
      'u.name as assignee_name',
      'p.number as parent_number',
    ]);
  switch (query.sort) {
    case 'priority':
      ordered = ordered
        .orderBy(priorityRank)
        .orderBy('wo.due_on', (ob) => ob.asc().nullsLast())
        .orderBy('wo.number');
      break;
    case 'due_on':
      ordered = ordered.orderBy('wo.due_on', (ob) => ob.asc().nullsLast()).orderBy(priorityRank);
      break;
    case 'planned_start_on':
      ordered = ordered
        .orderBy('wo.planned_start_on', (ob) => ob.asc().nullsLast())
        .orderBy(priorityRank);
      break;
    case 'number':
      ordered = ordered.orderBy('wo.number');
      break;
    case '-number':
      ordered = ordered.orderBy('wo.number', 'desc');
      break;
  }
  const rows = await ordered.orderBy('wo.id').limit(query.limit).offset(query.offset).execute();
  return {
    items: rows.map((row) => ({
      ...toWorkOrder(row),
      asset_code: row.asset_code,
      asset_name: row.asset_name,
      assignee_name: row.assignee_name,
      parent_number: row.parent_number,
    })),
    total,
  };
}

/** CSV columns of the work-order export (B-10, B-46): codes and names, not ids. */
export async function workOrderCsv(db: Db) {
  const sites = new Map(
    (await db.selectFrom('sites').select(['id', 'code']).execute()).map((s) => [s.id, s.code]),
  );
  // Work categories and failure codes by id (lookup ids are unique across categories).
  const codes = new Map(
    (
      await db
        .selectFrom('lookups')
        .select(['id', 'code'])
        .where('category', 'in', [
          'work_category',
          'failure_problem',
          'failure_cause',
          'failure_remedy',
        ])
        .execute()
    ).map((c) => [c.id, c.code]),
  );
  const code = (id: string | null) => (id === null ? null : (codes.get(id) ?? null));
  return {
    header: [
      'number',
      'site',
      'title',
      'kind',
      'priority',
      'status',
      'hold_reason',
      'asset',
      'category',
      'assignee',
      'planned_start_on',
      'due_on',
      'estimated_minutes',
      'failure_problem',
      'failure_cause',
      'failure_remedy',
      'parent',
      'created_at',
    ],
    row: (wo: WorkOrderListItem) => [
      woNumber(wo.number),
      sites.get(wo.site_id) ?? '',
      wo.title,
      wo.kind,
      wo.priority,
      wo.status,
      wo.hold_reason,
      wo.asset_code,
      code(wo.category_id),
      wo.assignee_name,
      wo.planned_start_on,
      wo.due_on,
      wo.estimated_minutes,
      code(wo.failure_problem_id),
      code(wo.failure_cause_id),
      code(wo.failure_remedy_id),
      wo.parent_number === null ? null : woNumber(wo.parent_number),
      wo.created_at,
    ],
  };
}

/** Enabled technicians of a site the user may plan (B-03 "one technician"), by name. */
export async function listAssignees(ctx: WorkOrdersContext, siteId: string): Promise<Assignee[]> {
  if (!can(ctx.user, 'work_orders.plan', { site_id: siteId })) {
    throw new AppError('NOT_FOUND', 'Site not found.', { id: siteId });
  }
  return ctx.db
    .selectFrom('users as u')
    .innerJoin('user_sites as us', 'us.user_id', 'u.id')
    .select(['u.id', 'u.name'])
    .where('us.site_id', '=', siteId)
    .where('u.role', '=', 'technician')
    .where('u.disabled_at', 'is', null)
    .orderBy('u.name')
    .orderBy('u.id')
    .execute();
}
