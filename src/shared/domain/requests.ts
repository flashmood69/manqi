// Request routing (PRD WO-11, DECISIONS B-30, B-44). Pure: the caller loads the routes of the
// request's site and the users they and the fallback may name, and passes them in. Shared by the
// server (review queue "Routed to me", notifications in M8) and the routing screen.
//
// Routing never restricts access: any Manager or Admin of the site may still review any request
// of the site. It only decides who is told and whose queue shows the request.

import type { UserRole } from './permissions.ts';

/** One row of `request_routes`. */
export type RequestRoute = { site_id: string; category_id: string; user_id: string };

/** What routing needs to know about a user. */
export type RouteUser = {
  id: string;
  role: UserRole;
  disabled: boolean;
  /** Assigned sites (`user_sites`); ignored for admins. */
  site_ids: readonly string[];
};

/**
 * Whether `user` may be routed requests of `siteId`: an enabled Admin, or an enabled Manager of
 * that site (only they can convert or reject, B-02).
 */
export function canBeRouted(user: RouteUser, siteId: string): boolean {
  if (user.disabled) return false;
  if (user.role === 'admin') return true;
  return user.role === 'manager' && user.site_ids.includes(siteId);
}

export type Routing = {
  /** Who is told and whose "Routed to me" queue shows the request, sorted by id. */
  user_ids: string[];
  /** True when no routed user could take it and it went to the site's managers instead. */
  fallback: boolean;
};

/**
 * Who a request of `siteId` with `categoryId` goes to (B-30): the routed users of that site and
 * category who can still be routed; if there are none — no category, no route, or every routed
 * user is disabled, lost the site or the Manager role — every enabled Manager of the site.
 * `users` must include the routed users and the site's Managers; others are ignored.
 */
export function routeRequest(
  request: { site_id: string; category_id: string | null },
  routes: readonly RequestRoute[],
  users: readonly RouteUser[],
): Routing {
  const byId = new Map(users.map((u) => [u.id, u]));
  const routed = new Set<string>();
  if (request.category_id !== null) {
    for (const route of routes) {
      if (route.site_id !== request.site_id || route.category_id !== request.category_id) continue;
      const user = byId.get(route.user_id);
      if (user && canBeRouted(user, request.site_id)) routed.add(user.id);
    }
  }
  if (routed.size > 0) return { user_ids: [...routed].sort(), fallback: false };

  const managers = users
    .filter((u) => u.role === 'manager' && !u.disabled && u.site_ids.includes(request.site_id))
    .map((u) => u.id);
  return { user_ids: [...new Set(managers)].sort(), fallback: true };
}

/** The status a reporter sees on the public status page (B-05, B-45). */
export type PublicRequestStatus = 'new' | 'accepted' | 'rejected' | 'done';

/**
 * What the reporter is shown, never internal detail: `new` until reviewed, `rejected`, then
 * `accepted` while the work order is open and `done` once it is completed, verified or
 * cancelled (a cancelled WO closes the report from the reporter's point of view, B-45).
 */
export function publicRequestStatus(
  requestStatus: 'new' | 'converted' | 'rejected',
  workOrderStatus: string | null,
): PublicRequestStatus {
  if (requestStatus === 'new') return 'new';
  if (requestStatus === 'rejected') return 'rejected';
  return workOrderStatus === 'completed' ||
    workOrderStatus === 'verified' ||
    workOrderStatus === 'cancelled'
    ? 'done'
    : 'accepted';
}
