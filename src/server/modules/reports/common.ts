// Shared bits of the report services (DECISIONS B-73): the context and the sites a report may
// read.

import type { SessionUser } from '../../../shared/schemas/auth.ts';
import type { Db } from '../../db/connection.ts';
import { siteScope } from '../../http/authorize.ts';

export type ReportsContext = { db: Db; now: Date; user: SessionUser };

/**
 * The sites a report reads: null = every site (Admins without a filter), else a list, empty when
 * the filter names a site the user does not have (reports then show nothing, as lists do).
 */
export function reportSites(user: SessionUser, siteId: string | undefined): string[] | null {
  const scope = siteScope(user);
  if (siteId === undefined) return scope === null ? null : [...scope];
  return scope === null || scope.includes(siteId) ? [siteId] : [];
}

/** Coarse bounds around site days, wide enough for every time zone (−12 h … +14 h). */
export function roughBounds(from: string, to: string): { lo: Date; hi: Date } {
  return {
    lo: new Date(Date.parse(`${from}T00:00:00Z`) - 15 * 3_600_000),
    hi: new Date(Date.parse(`${to}T00:00:00Z`) + (24 + 13) * 3_600_000),
  };
}
