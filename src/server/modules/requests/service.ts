// Work requests (PRD WO-06, WO-11, DECISIONS B-02, B-05, B-30, B-38, B-43): in-app submission
// by any signed-in user of the site, reading (requesters their own, staff their sites), and the
// review by Managers and Admins of the site: recategorize, convert into a work order, reject.
// The public portal (B-05, B-27, B-28) is a separate task; routing (B-30) is in routing.ts.

import { can } from '../../../shared/domain/permissions.ts';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import {
  type ConvertRequest,
  type CreateRequest,
  type RecategorizeRequest,
  type RejectRequest,
  type RequestDefaults,
  type RequestListQuery,
  titleFromDescription,
  type WorkRequest,
} from '../../../shared/schemas/requests.ts';
import type { WorkOrder } from '../../../shared/schemas/work-orders.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import { siteScope } from '../../http/authorize.ts';
import { checkCategory, insertWorkOrder, toWorkOrder } from '../workorders/service.ts';
import { notifyRequestRecategorized, notifyRequestSubmitted } from './notify.ts';
import { routedPairs } from './routing.ts';

export type RequestsContext = { db: Db; now: Date; user: SessionUser };

function invalid(path: string, message: string): AppError {
  return new AppError('VALIDATION_FAILED', 'The request is invalid.', {
    issues: [{ path, message }],
  });
}

function notFound(id: string): AppError {
  return new AppError('NOT_FOUND', 'Work request not found.', { id });
}

function decided(status: string): AppError {
  return new AppError('REQUEST_DECIDED', 'The request was already converted or rejected.', {
    status,
  });
}

/** Requests with the names lists show: asset, requester, and the WO they became. */
function requestsQuery(db: Db) {
  return db
    .selectFrom('work_requests as r')
    .leftJoin('assets as a', 'a.id', 'r.asset_id')
    .leftJoin('users as u', 'u.id', 'r.requested_by')
    .leftJoin('work_orders as wo', 'wo.request_id', 'r.id')
    .selectAll('r')
    .select([
      'a.code as asset_code',
      'a.name as asset_name',
      'u.name as user_name',
      'wo.id as work_order_id',
      'wo.number as work_order_number',
    ]);
}

type RequestRow = Awaited<ReturnType<ReturnType<typeof requestsQuery>['execute']>>[number];

function toRequest(row: RequestRow): WorkRequest {
  return {
    id: row.id,
    number: row.number,
    site_id: row.site_id,
    asset_id: row.asset_id,
    asset_code: row.asset_code,
    asset_name: row.asset_name,
    category_id: row.category_id,
    description: row.description,
    source: row.source,
    requested_by: row.requested_by,
    requester_name: row.user_name ?? row.reporter_name ?? '',
    reporter_contact: row.reporter_contact,
    status: row.status,
    decided_by: row.decided_by,
    decided_at: row.decided_at?.toISOString() ?? null,
    reject_reason: row.reject_reason,
    work_order_id: row.work_order_id,
    work_order_number: row.work_order_number,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

async function loadRequest(db: Db, id: string): Promise<WorkRequest> {
  return toRequest(await requestsQuery(db).where('r.id', '=', id).executeTakeFirstOrThrow());
}

/** Whether the user may see the request: their own, or any of their sites for staff. */
function canView(user: SessionUser, row: { site_id: string; requested_by: string | null }) {
  return can(user, 'requests.view', { site_id: row.site_id, owner_id: row.requested_by });
}

/**
 * The category of a new or recategorized request: required whenever an active work category
 * exists (B-30); a chosen one must be active.
 */
export async function checkRequestCategory(trx: Db, categoryId: string | null): Promise<void> {
  if (categoryId !== null) return checkCategory(trx, categoryId);
  const any = await trx
    .selectFrom('lookups')
    .select('id')
    .where('category', '=', 'work_category')
    .where('archived_at', 'is', null)
    .executeTakeFirst();
  if (any) throw invalid('category_id', 'is required');
}

/** Submits a request in-app; a retry with the same op_id returns the request it created. */
export async function createRequest(
  ctx: RequestsContext,
  input: CreateRequest,
): Promise<WorkRequest> {
  if (!can(ctx.user, 'requests.submit', { site_id: input.site_id })) {
    throw new AppError('FORBIDDEN', 'You are not allowed to do this.', {
      action: 'requests.submit',
    });
  }
  return ctx.db.transaction().execute(async (trx) => {
    const existing = await trx
      .selectFrom('work_requests')
      .select('id')
      .where('op_id', '=', input.op_id)
      .executeTakeFirst();
    if (existing) return loadRequest(trx, existing.id);

    const site = await trx
      .selectFrom('sites')
      .select('id')
      .where('id', '=', input.site_id)
      .where('archived_at', 'is', null)
      .executeTakeFirst();
    if (!site) throw invalid('site_id', 'must be an active site');
    if (input.asset_id !== null) {
      const asset = await trx
        .selectFrom('assets')
        .select('id')
        .where('id', '=', input.asset_id)
        .where('site_id', '=', input.site_id)
        .where('archived_at', 'is', null)
        .executeTakeFirst();
      if (!asset) throw invalid('asset_id', 'must be an active asset of the site');
    }
    await checkRequestCategory(trx, input.category_id);

    const row = await trx
      .insertInto('work_requests')
      .values({
        id: newId(),
        op_id: input.op_id,
        site_id: input.site_id,
        asset_id: input.asset_id,
        category_id: input.category_id,
        description: input.description,
        source: 'app',
        requested_by: ctx.user.id,
        created_at: ctx.now,
        updated_at: ctx.now,
      })
      .onConflict((oc) => oc.column('op_id').doNothing())
      .returning(['id', 'number', 'site_id'])
      .executeTakeFirst();
    if (!row) {
      // A concurrent retry with the same op_id won the insert.
      const winner = await trx
        .selectFrom('work_requests')
        .select('id')
        .where('op_id', '=', input.op_id)
        .executeTakeFirstOrThrow();
      return loadRequest(trx, winner.id);
    }
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'work_request.create',
        entity_type: 'work_request',
        entity_id: row.id,
        site_id: row.site_id,
        details: {
          number: row.number,
          source: 'app',
          asset_id: input.asset_id,
          category_id: input.category_id,
        },
      },
    );
    await notifyRequestSubmitted(trx, ctx.now, {
      request: { ...row, category_id: input.category_id, description: input.description },
      actorId: ctx.user.id,
    });
    return loadRequest(trx, row.id);
  });
}

/** What the form preselects for an asset of the user's sites (B-30). */
export async function requestDefaults(
  ctx: RequestsContext,
  assetId: string,
): Promise<RequestDefaults> {
  const row = await ctx.db
    .selectFrom('assets as a')
    .leftJoin('asset_types as t', 't.id', 'a.type_id')
    .leftJoin('lookups as c', (join) =>
      join.onRef('c.id', '=', 't.default_work_category_id').on('c.archived_at', 'is', null),
    )
    .select(['a.site_id', 'c.id as category_id'])
    .where('a.id', '=', assetId)
    .executeTakeFirst();
  if (!row || !can(ctx.user, 'assets.view_basic', { site_id: row.site_id })) {
    throw new AppError('NOT_FOUND', 'Asset not found.', { id: assetId });
  }
  return { category_id: row.category_id };
}

/** Requests the user may see, newest first: their own for requesters, their sites for staff. */
export async function listRequests(
  ctx: RequestsContext,
  query: RequestListQuery,
): Promise<ListResponse<WorkRequest>> {
  const scope = siteScope(ctx.user);
  if (scope !== null && scope.length === 0) return { items: [], total: 0 };

  let base = requestsQuery(ctx.db);
  if (scope !== null) base = base.where('r.site_id', 'in', scope);
  if (!can(ctx.user, 'requests.review') && ctx.user.role === 'requester') {
    base = base.where('r.requested_by', '=', ctx.user.id);
  }
  if (query.status !== undefined) base = base.where('r.status', '=', query.status);
  if (query.site_id !== undefined) base = base.where('r.site_id', '=', query.site_id);
  if (query.category_id !== undefined) {
    base = base.where('r.category_id', '=', query.category_id);
  }
  if (query.routed === 'me') {
    // The pairs come from routeRequest() (a business rule in TypeScript); SQL only filters.
    const pairs = await routedPairs(ctx, scope);
    if (pairs.length === 0) return { items: [], total: 0 };
    base = base.where((eb) =>
      eb.or(
        pairs.map((p) =>
          eb.and([
            eb('r.site_id', '=', p.site_id),
            p.category_id === null
              ? eb('r.category_id', 'is', null)
              : eb('r.category_id', '=', p.category_id),
          ]),
        ),
      ),
    );
  }
  const { total } = await base
    .clearSelect()
    .select((eb) => eb.fn.countAll<number>().as('total'))
    .executeTakeFirstOrThrow();
  const rows = await base
    .orderBy('r.created_at', 'desc')
    .orderBy('r.id', 'desc')
    .limit(query.limit)
    .offset(query.offset)
    .execute();
  return { items: rows.map(toRequest), total };
}

/** One request the user may see; others are reported as not found. */
export async function getRequest(ctx: RequestsContext, id: string): Promise<WorkRequest> {
  const row = await requestsQuery(ctx.db).where('r.id', '=', id).executeTakeFirst();
  if (!row || !canView(ctx.user, row)) throw notFound(id);
  return toRequest(row);
}

/** Locks a request the user may review (Managers and Admins of its site); others not found. */
async function lockReviewable(ctx: RequestsContext, trx: Db, id: string) {
  const row = await trx
    .selectFrom('work_requests')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!row || !can(ctx.user, 'requests.review', { site_id: row.site_id })) throw notFound(id);
  return row;
}

/** Changes the category of a new request (B-30); `version` must match. */
export async function recategorizeRequest(
  ctx: RequestsContext,
  id: string,
  input: RecategorizeRequest,
): Promise<WorkRequest> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockReviewable(ctx, trx, id);
    if (current.version !== input.version) {
      throw new AppError('VERSION_CONFLICT', 'The request was changed by someone else.', {
        current: await loadRequest(trx, id),
      });
    }
    if (current.status !== 'new') throw decided(current.status);
    if (input.category_id === current.category_id) return loadRequest(trx, id);
    await checkRequestCategory(trx, input.category_id);

    await trx
      .updateTable('work_requests')
      .set({
        category_id: input.category_id,
        version: current.version + 1,
        updated_at: ctx.now,
      })
      .where('id', '=', id)
      .execute();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'work_request.recategorize',
        entity_type: 'work_request',
        entity_id: id,
        site_id: current.site_id,
        details: { changes: { category_id: { from: current.category_id, to: input.category_id } } },
      },
    );
    await notifyRequestRecategorized(trx, ctx.now, {
      request: { ...current, category_id: input.category_id },
      beforeCategoryId: current.category_id,
      actorId: ctx.user.id,
    });
    return loadRequest(trx, id);
  });
}

/**
 * Converts a new request into a corrective work order (B-02, B-30): the WO inherits site,
 * asset, category and description, even if the asset or category was archived since; the
 * title defaults to the start of the description (B-38). A retry with the same op_id returns
 * the same pair.
 */
export async function convertRequest(
  ctx: RequestsContext,
  id: string,
  input: ConvertRequest,
): Promise<{ request: WorkRequest; work_order: WorkOrder }> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockReviewable(ctx, trx, id);
    const existing = await trx
      .selectFrom('work_orders')
      .selectAll()
      .where('op_id', '=', input.op_id)
      .executeTakeFirst();
    if (existing) {
      if (existing.request_id !== id) {
        throw invalid('op_id', 'was already used for another work order');
      }
      return { request: await loadRequest(trx, id), work_order: toWorkOrder(existing) };
    }
    if (current.status !== 'new') throw decided(current.status);

    const wo = await insertWorkOrder(ctx, trx, {
      op_id: input.op_id,
      site_id: current.site_id,
      asset_id: current.asset_id,
      category_id: current.category_id,
      request_id: id,
      kind: 'corrective',
      title: input.title ?? titleFromDescription(current.description),
      description: current.description,
      priority: input.priority,
    });
    // The request is locked, so only a concurrent use of this op_id elsewhere gets here.
    if (!wo) throw invalid('op_id', 'was already used for another work order');

    await trx
      .updateTable('work_requests')
      .set({
        status: 'converted',
        decided_by: ctx.user.id,
        decided_at: ctx.now,
        version: current.version + 1,
        updated_at: ctx.now,
      })
      .where('id', '=', id)
      .execute();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'work_request.convert',
        entity_type: 'work_request',
        entity_id: id,
        site_id: current.site_id,
        details: { work_order_id: wo.id, work_order_number: wo.number },
      },
    );
    return { request: await loadRequest(trx, id), work_order: toWorkOrder(wo) };
  });
}

/** Rejects a new request with a reason (B-02). Rejecting a rejected request changes nothing. */
export async function rejectRequest(
  ctx: RequestsContext,
  id: string,
  input: RejectRequest,
): Promise<WorkRequest> {
  return ctx.db.transaction().execute(async (trx) => {
    const current = await lockReviewable(ctx, trx, id);
    if (current.status === 'rejected') return loadRequest(trx, id);
    if (current.status !== 'new') throw decided(current.status);

    await trx
      .updateTable('work_requests')
      .set({
        status: 'rejected',
        reject_reason: input.reason,
        decided_by: ctx.user.id,
        decided_at: ctx.now,
        version: current.version + 1,
        updated_at: ctx.now,
      })
      .where('id', '=', id)
      .execute();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'work_request.reject',
        entity_type: 'work_request',
        entity_id: id,
        site_id: current.site_id,
        details: { reason: input.reason },
      },
    );
    return loadRequest(trx, id);
  });
}
