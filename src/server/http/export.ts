// List exports (DECISIONS B-10): `?format=csv` or `?format=json` downloads the whole filtered
// list as a file, with the same permissions and filters as the screen.

import type { FastifyReply } from 'fastify';
import { type CsvValue, stringifyCsv } from '../../shared/csv.ts';

/** Most rows in one export; larger lists must be narrowed with filters. */
export const EXPORT_MAX_ROWS = 10_000;

/** `20261115T090000Z`: the UTC time in download file names. */
export function fileStamp(now: Date): string {
  return `${now.toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
}

/** Sends `items` as a JSON or CSV attachment named `<name>-<UTC time>.<ext>`. */
export function sendExport<T>(
  reply: FastifyReply,
  options: {
    now: Date;
    name: string;
    format: 'csv' | 'json';
    items: T[];
    csv: { header: string[]; row: (item: T) => CsvValue[] };
  },
): string {
  const file = `${options.name}-${fileStamp(options.now)}.${options.format}`;
  reply.header('content-disposition', `attachment; filename="${file}"`);
  if (options.format === 'json') {
    reply.header('content-type', 'application/json; charset=utf-8');
    return JSON.stringify({ items: options.items }, null, 2);
  }
  reply.header('content-type', 'text/csv; charset=utf-8');
  return stringifyCsv([options.csv.header, ...options.items.map(options.csv.row)], { bom: true });
}
