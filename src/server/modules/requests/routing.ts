// Request routing (PRD WO-11, DECISIONS B-30, B-44): which Managers and Admins review the
// requests of a site and work category. Edited by Admins and Managers of the site; the rule
// itself is `routeRequest()` in shared/domain/requests.ts.

import { can } from '../../../shared/domain/permissions.ts';
import {
  canBeRouted,
  type RequestRoute,
  type RouteUser,
  routeRequest,
} from '../../../shared/domain/requests.ts';
import { AppError } from '../../../shared/errors.ts';
import type { SetRoute, SiteRouting } from '../../../shared/schemas/requests.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import type { RequestsContext } from './service.ts';

function notFound(id: string): AppError {
  return new AppError('NOT_FOUND', 'Site not found.', { id });
}

/** The routes of `siteIds` (null: every site). */
async function loadRoutes(db: Db, siteIds: readonly string[] | null): Promise<RequestRoute[]> {
  let q = db.selectFrom('request_routes').select(['site_id', 'category_id', 'user_id']);
  if (siteIds !== null) q = q.where('site_id', 'in', siteIds);
  return q.orderBy('site_id').orderBy('category_id').orderBy('user_id').execute();
}

/**
 * Users routing needs to know: the given ids, every Admin, and the Managers of `siteIds`
 * (null: of every site), each with their sites and names.
 */
async function loadRouteUsers(
  db: Db,
  userIds: readonly string[],
  siteIds: readonly string[] | null,
): Promise<(RouteUser & { name: string })[]> {
  const rows = await db
    .selectFrom('users as u')
    .leftJoin('user_sites as us', 'us.user_id', 'u.id')
    .select(['u.id', 'u.name', 'u.role', 'u.disabled_at', 'us.site_id'])
    .where((eb) => {
      const managers =
        siteIds === null
          ? eb('u.role', '=', 'manager')
          : siteIds.length === 0
            ? eb.lit(false)
            : eb.and([
                eb('u.role', '=', 'manager'),
                eb.exists(
                  eb
                    .selectFrom('user_sites as s')
                    .select('s.user_id')
                    .whereRef('s.user_id', '=', 'u.id')
                    .where('s.site_id', 'in', siteIds),
                ),
              ]);
      return eb.or([
        eb('u.role', '=', 'admin'),
        managers,
        ...(userIds.length > 0 ? [eb('u.id', 'in', userIds)] : []),
      ]);
    })
    .orderBy('u.name')
    .orderBy('u.id')
    .execute();
  const users = new Map<string, RouteUser & { name: string; site_ids: string[] }>();
  for (const row of rows) {
    let user = users.get(row.id);
    if (!user) {
      user = {
        id: row.id,
        name: row.name,
        role: row.role,
        disabled: row.disabled_at !== null,
        site_ids: [],
      };
      users.set(row.id, user);
    }
    if (row.site_id !== null) user.site_ids.push(row.site_id);
  }
  return [...users.values()];
}

/** The site, if the user may edit its routing; otherwise not found. */
async function routableSite(ctx: RequestsContext, db: Db, siteId: string) {
  const site = await db
    .selectFrom('sites')
    .select(['id', 'archived_at'])
    .where('id', '=', siteId)
    .executeTakeFirst();
  if (!site || !can(ctx.user, 'requests.routing', { site_id: site.id })) throw notFound(siteId);
  return site;
}

async function siteRouting(db: Db, siteId: string): Promise<SiteRouting> {
  const routes = await loadRoutes(db, [siteId]);
  const users = await loadRouteUsers(
    db,
    routes.map((r) => r.user_id),
    [siteId],
  );
  const routed = new Set(routes.map((r) => r.user_id));
  const byCategory = new Map<string, string[]>();
  for (const route of routes) {
    byCategory.set(route.category_id, [
      ...(byCategory.get(route.category_id) ?? []),
      route.user_id,
    ]);
  }
  return {
    routes: [...byCategory].map(([category_id, user_ids]) => ({ category_id, user_ids })),
    // Who may be chosen, plus routed users who no longer can (shown so they can be removed).
    candidates: users
      .filter((u) => canBeRouted(u, siteId) || routed.has(u.id))
      .map((u) => ({ id: u.id, name: u.name, role: u.role, routable: canBeRouted(u, siteId) })),
  };
}

/** The routing of one site: routed users per category, and who may be chosen. */
export async function getSiteRouting(ctx: RequestsContext, siteId: string): Promise<SiteRouting> {
  await routableSite(ctx, ctx.db, siteId);
  return siteRouting(ctx.db, siteId);
}

/**
 * Sets the routed users of one site and work category (B-30): each must be an enabled Admin or
 * an enabled Manager of the site. An empty list removes the routing (requests then go to the
 * site's Managers). Audited when it changes.
 */
export async function setRoute(
  ctx: RequestsContext,
  siteId: string,
  categoryId: string,
  input: SetRoute,
): Promise<SiteRouting> {
  return ctx.db.transaction().execute(async (trx) => {
    await routableSite(ctx, trx, siteId);
    const category = await trx
      .selectFrom('lookups')
      .select(['id', 'archived_at'])
      .where('id', '=', categoryId)
      .where('category', '=', 'work_category')
      .executeTakeFirst();
    if (!category) {
      throw new AppError('VALIDATION_FAILED', 'The request is invalid.', {
        issues: [{ path: 'category_id', message: 'must be a work category' }],
      });
    }
    // An archived category can only be cleared.
    if (category.archived_at !== null && input.user_ids.length > 0) {
      throw new AppError('VALIDATION_FAILED', 'The request is invalid.', {
        issues: [{ path: 'category_id', message: 'must be an active work category' }],
      });
    }
    const users = await loadRouteUsers(trx, input.user_ids, [siteId]);
    for (const [index, id] of input.user_ids.entries()) {
      const user = users.find((u) => u.id === id);
      if (!user || !canBeRouted(user, siteId)) {
        throw new AppError('VALIDATION_FAILED', 'The request is invalid.', {
          issues: [
            {
              path: `user_ids.${index}`,
              message: 'must be an enabled manager of the site or an admin',
            },
          ],
        });
      }
    }

    const current = (
      await trx
        .selectFrom('request_routes')
        .select('user_id')
        .where('site_id', '=', siteId)
        .where('category_id', '=', categoryId)
        .orderBy('user_id')
        .forUpdate()
        .execute()
    ).map((r) => r.user_id);
    const next = [...input.user_ids].sort();
    if (current.length === next.length && current.every((id, i) => id === next[i])) {
      return siteRouting(trx, siteId);
    }

    const removed = current.filter((id) => !next.includes(id));
    if (removed.length > 0) {
      await trx
        .deleteFrom('request_routes')
        .where('site_id', '=', siteId)
        .where('category_id', '=', categoryId)
        .where('user_id', 'in', removed)
        .execute();
    }
    const added = next.filter((id) => !current.includes(id));
    if (added.length > 0) {
      await trx
        .insertInto('request_routes')
        .values(
          added.map((user_id) => ({
            site_id: siteId,
            category_id: categoryId,
            user_id,
            created_at: ctx.now,
          })),
        )
        .execute();
    }
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'request_route.update',
        entity_type: 'site',
        entity_id: siteId,
        site_id: siteId,
        details: { category_id: categoryId, from: current, to: next },
      },
    );
    return siteRouting(trx, siteId);
  });
}

/** Who a request of `siteId` and `categoryId` goes to (B-30): `routeRequest()` on the stored routes. */
export async function requestRecipients(
  db: Db,
  siteId: string,
  categoryId: string | null,
): Promise<string[]> {
  const routes = await loadRoutes(db, [siteId]);
  const users = await loadRouteUsers(
    db,
    routes.map((r) => r.user_id),
    [siteId],
  );
  return routeRequest({ site_id: siteId, category_id: categoryId }, routes, users).user_ids;
}

/**
 * The (site, category) pairs whose requests are routed to the user (B-30 "Routed to me"):
 * evaluated with `routeRequest()` for every site the user reviews and every work category,
 * plus "no category". A category of `null` stands for requests without one.
 */
export async function routedPairs(
  ctx: RequestsContext,
  siteIds: readonly string[] | null,
): Promise<{ site_id: string; category_id: string | null }[]> {
  if (!can(ctx.user, 'requests.review')) return [];
  const sites =
    siteIds ?? (await ctx.db.selectFrom('sites').select('id').execute()).map((s) => s.id);
  if (sites.length === 0) return [];
  const routes = await loadRoutes(ctx.db, sites);
  const users = await loadRouteUsers(
    ctx.db,
    routes.map((r) => r.user_id),
    sites,
  );
  const categories = (
    await ctx.db
      .selectFrom('lookups')
      .select('id')
      .where('category', '=', 'work_category')
      .execute()
  ).map((c) => c.id);

  const pairs: { site_id: string; category_id: string | null }[] = [];
  for (const site_id of sites) {
    for (const category_id of [...categories, null]) {
      const { user_ids } = routeRequest({ site_id, category_id }, routes, users);
      if (user_ids.includes(ctx.user.id)) pairs.push({ site_id, category_id });
    }
  }
  return pairs;
}
