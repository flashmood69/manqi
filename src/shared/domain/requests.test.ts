import { describe, expect, test } from 'vitest';
import {
  canBeRouted,
  publicRequestStatus,
  type RequestRoute,
  type RouteUser,
  routeRequest,
} from './requests.ts';

const SITE = 'site-a';
const OTHER_SITE = 'site-b';
const WATER = 'cat-water';
const POWER = 'cat-power';

function user(id: string, role: RouteUser['role'], overrides: Partial<RouteUser> = {}): RouteUser {
  return { id, role, disabled: false, site_ids: [SITE], ...overrides };
}

const facility = user('m-facility', 'manager');
const maintenance = user('m-maintenance', 'manager');
const admin = user('admin', 'admin', { site_ids: [] });
const otherSiteManager = user('m-other', 'manager', { site_ids: [OTHER_SITE] });
const users = [facility, maintenance, admin, otherSiteManager];

function route(categoryId: string, userId: string, siteId = SITE): RequestRoute {
  return { site_id: siteId, category_id: categoryId, user_id: userId };
}

describe('canBeRouted', () => {
  test('enabled admins anywhere, enabled managers of the site', () => {
    expect(canBeRouted(admin, SITE)).toBe(true);
    expect(canBeRouted(facility, SITE)).toBe(true);
    expect(canBeRouted(otherSiteManager, SITE)).toBe(false);
    expect(canBeRouted({ ...facility, disabled: true }, SITE)).toBe(false);
    expect(canBeRouted({ ...admin, disabled: true }, SITE)).toBe(false);
    expect(canBeRouted(user('t', 'technician'), SITE)).toBe(false);
    expect(canBeRouted(user('r', 'requester'), SITE)).toBe(false);
  });
});

describe('routeRequest', () => {
  test('goes to the routed users of the site and category, sorted', () => {
    const routes = [
      route(WATER, 'm-facility'),
      route(WATER, 'admin'),
      route(POWER, 'm-maintenance'),
    ];
    expect(routeRequest({ site_id: SITE, category_id: WATER }, routes, users)).toEqual({
      user_ids: ['admin', 'm-facility'],
      fallback: false,
    });
    expect(routeRequest({ site_id: SITE, category_id: POWER }, routes, users)).toEqual({
      user_ids: ['m-maintenance'],
      fallback: false,
    });
  });

  test('routes of another site do not count', () => {
    const routes = [route(WATER, 'm-other', OTHER_SITE)];
    expect(routeRequest({ site_id: SITE, category_id: WATER }, routes, users)).toEqual({
      user_ids: ['m-facility', 'm-maintenance'],
      fallback: true,
    });
  });

  test('falls back to the enabled managers of the site', () => {
    const routes = [route(WATER, 'm-facility')];
    const fallback = { user_ids: ['m-facility', 'm-maintenance'], fallback: true };
    // No category.
    expect(routeRequest({ site_id: SITE, category_id: null }, routes, users)).toEqual(fallback);
    // No route for the category.
    expect(routeRequest({ site_id: SITE, category_id: POWER }, routes, users)).toEqual(fallback);
    // The only routed user can no longer take it.
    const disabled = [{ ...facility, disabled: true }, maintenance, admin];
    expect(routeRequest({ site_id: SITE, category_id: WATER }, routes, disabled)).toEqual({
      user_ids: ['m-maintenance'],
      fallback: true,
    });
    const movedAway = [{ ...facility, site_ids: [OTHER_SITE] }, maintenance];
    expect(routeRequest({ site_id: SITE, category_id: WATER }, routes, movedAway)).toEqual({
      user_ids: ['m-maintenance'],
      fallback: true,
    });
    const demoted = [{ ...facility, role: 'technician' as const }, maintenance];
    expect(routeRequest({ site_id: SITE, category_id: WATER }, routes, demoted)).toEqual({
      user_ids: ['m-maintenance'],
      fallback: true,
    });
    // A routed user missing from `users` is ignored.
    expect(routeRequest({ site_id: SITE, category_id: WATER }, routes, [maintenance])).toEqual({
      user_ids: ['m-maintenance'],
      fallback: true,
    });
  });

  test('a site without managers: nobody, flagged as fallback', () => {
    expect(routeRequest({ site_id: 'empty', category_id: null }, [], users)).toEqual({
      user_ids: [],
      fallback: true,
    });
  });

  test('duplicate users are listed once', () => {
    const routes = [route(WATER, 'm-facility'), route(WATER, 'm-facility')];
    expect(
      routeRequest({ site_id: SITE, category_id: WATER }, routes, [facility, facility]),
    ).toEqual({
      user_ids: ['m-facility'],
      fallback: false,
    });
    expect(routeRequest({ site_id: SITE, category_id: null }, [], [facility, facility])).toEqual({
      user_ids: ['m-facility'],
      fallback: true,
    });
  });
});

describe('publicRequestStatus', () => {
  test('new and rejected as they are; converted by the state of its work order', () => {
    expect(publicRequestStatus('new', null)).toBe('new');
    expect(publicRequestStatus('rejected', null)).toBe('rejected');
    for (const wo of ['open', 'in_progress', 'on_hold', null]) {
      expect(publicRequestStatus('converted', wo)).toBe('accepted');
    }
    for (const wo of ['completed', 'verified', 'cancelled']) {
      expect(publicRequestStatus('converted', wo)).toBe('done');
    }
  });
});
