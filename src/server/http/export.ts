// List and report exports (DECISIONS B-10, B-74): `?format=csv` or `?format=json` downloads the
// whole filtered list or report as a file, with the same permissions and filters as the screen,
// and says what it contains: JSON carries `meta` (title, period, filters, generation time and
// user); report CSVs start with the same context as `#` rows. List CSVs keep the header on the
// first line so they can be imported again (B-26, B-37, B-65).

import type { FastifyReply } from 'fastify';
import { type CsvValue, stringifyCsv } from '../../shared/csv.ts';
import { can } from '../../shared/domain/permissions.ts';
import type { SessionUser } from '../../shared/schemas/auth.ts';
import type { Db } from '../db/connection.ts';

/** Most rows in one export; larger lists must be narrowed with filters. */
export const EXPORT_MAX_ROWS = 10_000;

/** `20261115T090000Z`: the UTC time in download file names. */
export function fileStamp(now: Date): string {
  return `${now.toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
}

export type ExportMeta = {
  title: string;
  /** Report period (site days), when the export has one. */
  period: { from: string; to: string } | null;
  /** The filters applied, `site_id` shown as `site` (its code). */
  filters: Record<string, string>;
  generated_at: string;
  generated_by: string;
};

/** Query keys that are not filters. */
const NOT_FILTERS = new Set(['format', 'limit', 'offset', 'from', 'to']);

/** The export context of a request: period, filters with readable site codes, who and when. */
export async function exportMeta(context: {
  db: Db;
  user: SessionUser;
  now: Date;
  title: string;
  query: Record<string, unknown>;
}): Promise<ExportMeta> {
  const filters: Record<string, string> = {};
  for (const [key, value] of Object.entries(context.query)) {
    if (NOT_FILTERS.has(key) || value === undefined || value === null || value === '') continue;
    // Only a site the user has is named; another site's id stays an id (no code leaks).
    if (
      key === 'site_id' &&
      typeof value === 'string' &&
      can(context.user, 'sites.view', { site_id: value })
    ) {
      const site = await context.db
        .selectFrom('sites')
        .select('code')
        .where('id', '=', value)
        .executeTakeFirst();
      filters.site = site?.code ?? value;
      continue;
    }
    filters[key] = Array.isArray(value) ? value.join(',') : String(value);
  }
  const { from, to } = context.query;
  return {
    title: context.title,
    period: typeof from === 'string' && typeof to === 'string' ? { from, to } : null,
    filters,
    generated_at: context.now.toISOString(),
    generated_by: context.user.name,
  };
}

/** Codes of every site or lookup by id, for export columns that show codes instead of ids. */
export async function codesById(db: Db, table: 'sites' | 'lookups'): Promise<Map<string, string>> {
  const rows = await db.selectFrom(table).select(['id', 'code']).execute();
  return new Map(rows.map((r) => [r.id, r.code]));
}

/** A rate from 0 to 1 with four decimals for CSV cells; empty when there is none. */
export function ratio(value: number | null): number | null {
  return value === null ? null : Math.round(value * 10_000) / 10_000;
}

/** Minutes with one decimal for CSV cells; empty when there are none. */
export function minutesCell(value: number | null): number | null {
  return value === null ? null : Math.round(value * 10) / 10;
}

/** The `#` rows a report CSV starts with (B-74), followed by an empty row. */
export function contextRows(meta: ExportMeta): CsvValue[][] {
  const filters = Object.entries(meta.filters)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
  return [
    [`# Report: ${meta.title}`],
    ...(meta.period ? [[`# Period: ${meta.period.from} to ${meta.period.to}`]] : []),
    [`# Filters: ${filters || 'none'}`],
    [`# Generated: ${meta.generated_at} by ${meta.generated_by}`],
    [],
  ];
}

/**
 * Sends `items` as a JSON or CSV attachment named `<name>-<UTC time>.<ext>`. `report` exports
 * put the context rows on top of the CSV and may add a `summary` (totals) to the JSON.
 */
export async function sendExport<T>(
  reply: FastifyReply,
  options: {
    now: Date;
    name: string;
    format: 'csv' | 'json';
    items: T[];
    csv: { header: string[]; row: (item: T) => CsvValue[] };
    context: { db: Db; user: SessionUser; title: string; query: Record<string, unknown> };
    report?: { summary?: unknown };
    /** CSV rows when they differ from `items`, e.g. with a total row; JSON keeps `items`. */
    csvRows?: T[];
  },
): Promise<string> {
  const meta = await exportMeta({ ...options.context, now: options.now });
  const file = `${options.name}-${fileStamp(options.now)}.${options.format}`;
  reply.header('content-disposition', `attachment; filename="${file}"`);
  if (options.format === 'json') {
    reply.header('content-type', 'application/json; charset=utf-8');
    const summary =
      options.report?.summary === undefined ? {} : { summary: options.report.summary };
    return JSON.stringify({ meta, ...summary, items: options.items }, null, 2);
  }
  reply.header('content-type', 'text/csv; charset=utf-8');
  const top = options.report ? contextRows(meta) : [];
  const rows = options.csvRows ?? options.items;
  return stringifyCsv([...top, options.csv.header, ...rows.map(options.csv.row)], {
    bom: true,
  });
}
