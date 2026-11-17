// The page every PDF report shares (DECISIONS B-16, B-75): A4, a header on every page with the
// installation name, the report title, its period and filters, when and by whom it was made (and
// a note when rows were left out), and "Page x of y" at the foot. Builders return pdfmake
// document definitions; `renderPdf()` (engine.ts) turns them into bytes.

import type { FastifyReply } from 'fastify';
import type { FileStore } from '../files/store.ts';
import { type ExportMeta, fileStamp } from '../http/export.ts';

/** Most rows a PDF lists (B-16); CSV has no such limit. */
export const PDF_MAX_ROWS = 2000;

/** What PDF routes need besides the database. */
export type PdfOptions = { installationName: string; files: FileStore };

export type Cell = string | number | boolean | null | undefined;
export type Definition = Record<string, unknown>;

const MARGIN = 36;
const HEADER_HEIGHT = 74;
const GREY = '#555555';

/** `2026-12-02 10:00 UTC`. */
export function utcMinute(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

const instantFormats = new Map<string, Intl.DateTimeFormat>();

/** An instant in a site's time zone: `2 Dec 2026, 11:00`. */
export function siteInstant(iso: string, timeZone: string): string {
  let format = instantFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone,
    });
    instantFormats.set(timeZone, format);
  }
  return format.format(new Date(iso));
}

/** A table cell as text: numbers as they are, empty as a dash. */
export function cellText(value: Cell): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return String(value);
}

/** The header lines of a report (B-16). */
export function headerLines(
  installationName: string,
  meta: ExportMeta,
  truncated: { shown: number; total: number } | null,
): string[] {
  const filters = Object.entries(meta.filters)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
  const scope = [
    meta.period ? `Period: ${meta.period.from} to ${meta.period.to}` : null,
    `Filters: ${filters || 'none'}`,
  ]
    .filter((x) => x !== null)
    .join(' · ');
  return [
    `${installationName} — ${meta.title}`,
    scope,
    `Generated ${utcMinute(meta.generated_at)} by ${meta.generated_by}`,
    ...(truncated && truncated.total > truncated.shown
      ? [
          `Showing ${truncated.shown.toLocaleString('en')} of ${truncated.total.toLocaleString('en')} rows. Narrow the filters or use CSV for all rows.`,
        ]
      : []),
  ];
}

/** A whole report document around `content`. */
export function reportDocument(options: {
  installationName: string;
  meta: ExportMeta;
  orientation: 'portrait' | 'landscape';
  truncated?: { shown: number; total: number } | null;
  content: unknown[];
}): Definition {
  const lines = headerLines(options.installationName, options.meta, options.truncated ?? null);
  const [title, ...rest] = lines;
  return {
    pageSize: 'A4',
    pageOrientation: options.orientation,
    pageMargins: [MARGIN, HEADER_HEIGHT + 10, MARGIN, 40],
    info: { title: options.meta.title, creator: 'ManQI', producer: 'ManQI' },
    defaultStyle: { font: 'Roboto', fontSize: 9 },
    header: () => ({
      margin: [MARGIN, 20, MARGIN, 0],
      stack: [
        { text: title, bold: true, fontSize: 12 },
        ...rest.map((line, i) => ({
          text: line,
          fontSize: 8,
          color: i === 2 ? '#B00020' : GREY,
          bold: i === 2,
          margin: [0, 2, 0, 0],
        })),
      ],
    }),
    footer: (page: number, pages: number) => ({
      text: `Page ${page} of ${pages}`,
      alignment: 'right',
      fontSize: 8,
      color: GREY,
      margin: [MARGIN, 10, MARGIN, 0],
    }),
    content: options.content,
  };
}

/** A table with a bold header row that repeats on every page. */
export function table(
  headers: string[],
  rows: Cell[][],
  options: { widths?: (number | string)[]; right?: number[] } = {},
): Definition {
  const right = new Set(options.right ?? []);
  const cell = (value: Cell, i: number) =>
    right.has(i) ? { text: cellText(value), alignment: 'right' } : cellText(value);
  return {
    table: {
      headerRows: 1,
      widths: options.widths ?? headers.map(() => '*'),
      body: [
        headers.map((h, i) => ({
          text: h,
          bold: true,
          alignment: right.has(i) ? 'right' : 'left',
        })),
        ...rows.map((row) => row.map(cell)),
      ],
    },
    layout: 'lightHorizontalLines',
    fontSize: 8,
  };
}

/** A section heading. */
export function heading(text: string): Definition {
  return { text, bold: true, fontSize: 11, margin: [0, 12, 0, 4] };
}

/** A grey explanatory line, e.g. a KPI definition (RPT-06). */
export function note(text: string): Definition {
  return { text, fontSize: 8, color: GREY, margin: [0, 0, 0, 6] };
}

/** Sends a PDF as the attachment `<name>-<UTC time>.pdf`. */
export function sendPdf(reply: FastifyReply, now: Date, name: string, pdf: Buffer): Buffer {
  reply
    .header('content-type', 'application/pdf')
    .header('content-disposition', `attachment; filename="${name}-${fileStamp(now)}.pdf"`);
  return pdf;
}
