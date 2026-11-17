// The work-order detail PDF (DECISIONS B-16, B-75): fields, failure codes, who completed and
// verified it, the checklist with results, labor, parts, the timeline and photo thumbnails.
// `loadPhotos()` reads JPEG and PNG photos from the file store (never through a URL) and passes
// them to pdfmake as data URLs; WebP photos and those past the limit are counted instead.

import { t } from '../../shared/i18n/index.ts';
import type { StockMovement } from '../../shared/schemas/inventory.ts';
import type {
  ChecklistItem,
  WoEvent,
  WorkOrderListItem,
} from '../../shared/schemas/work-orders.ts';
import { woNumber } from '../../shared/schemas/work-orders.ts';
import type { Db } from '../db/connection.ts';
import type { FileStore } from '../files/store.ts';
import type { ExportMeta } from '../http/export.ts';
import {
  type Cell,
  type Definition,
  heading,
  note,
  reportDocument,
  siteInstant,
  table,
} from './layout.ts';

/** Most photos shown in one work-order PDF (B-75). */
export const PDF_MAX_PHOTOS = 12;
/** Thumbnail width: three per row on A4 portrait. */
const PHOTO_WIDTH = 155;

export type PdfPhoto = { dataUrl: string };

export type WorkOrderPdfData = {
  wo: WorkOrderListItem;
  site: { code: string; name: string; time_zone: string };
  /** Labels of the category, failure codes and labor categories by id. */
  labels: Map<string, string>;
  checklist: ChecklistItem[];
  events: WoEvent[];
  parts: StockMovement[];
  photos: PdfPhoto[];
  /** Photos not shown: past the limit, or in a format pdfmake cannot embed (WebP). */
  photosNotShown: number;
};

/** Reads the work order's photos (oldest first) for embedding. */
export async function loadPhotos(
  db: Db,
  files: FileStore,
  fileIds: string[],
): Promise<{ photos: PdfPhoto[]; notShown: number }> {
  if (fileIds.length === 0) return { photos: [], notShown: 0 };
  const rows = await db
    .selectFrom('files')
    .select(['id', 'storage_path', 'mime_type'])
    .where('id', 'in', fileIds)
    .execute();
  const byId = new Map(rows.map((r) => [r.id, r]));
  const photos: PdfPhoto[] = [];
  let notShown = 0;
  for (const id of fileIds) {
    const file = byId.get(id);
    const embeddable = file?.mime_type === 'image/jpeg' || file?.mime_type === 'image/png';
    if (!file || !embeddable || photos.length >= PDF_MAX_PHOTOS) {
      notShown += 1;
      continue;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of await files.read(file.storage_path)) chunks.push(chunk as Buffer);
    photos.push({
      dataUrl: `data:${file.mime_type};base64,${Buffer.concat(chunks).toString('base64')}`,
    });
  }
  return { photos, notShown };
}

function latest(events: WoEvent[], status: 'completed' | 'verified'): WoEvent | undefined {
  return events.filter((e) => e.event_type === 'status_change' && e.to_status === status).at(-1);
}

const RESULT: Record<string, string> = { ok: 'OK', not_ok: 'Not OK', n_a: 'N/A', value: 'Value' };

function eventText(e: WoEvent, data: WorkOrderPdfData): string {
  switch (e.event_type) {
    case 'status_change': {
      const to = e.to_status ? t(`wo.status.${e.to_status}`) : '';
      const reason = e.hold_reason ? ` (${e.hold_reason})` : '';
      return `${e.from_status ? t(`wo.status.${e.from_status}`) : ''} → ${to}${reason}${e.body ? `: ${e.body}` : ''}`;
    }
    case 'note':
      return e.body ?? '';
    case 'photo':
      return 'Added a photo';
    case 'labor': {
      const category = e.labor_category_id ? data.labels.get(e.labor_category_id) : null;
      return `Logged ${e.minutes ?? 0} min${category ? ` · ${category}` : ''}`;
    }
    case 'checklist_result': {
      const step = data.checklist.find((c) => c.id === e.checklist_item_id)?.label ?? 'step';
      const value = e.result === 'value' && e.value !== null ? ` ${e.value}` : '';
      return `${step}: ${RESULT[e.result ?? ''] ?? ''}${value}`;
    }
  }
}

export function workOrderDocument(options: {
  installationName: string;
  meta: ExportMeta;
  data: WorkOrderPdfData;
}): Definition {
  const { data } = options;
  const { wo, site } = data;
  const zone = site.time_zone;
  const label = (id: string | null) => (id === null ? null : (data.labels.get(id) ?? null));
  const completed = latest(data.events, 'completed');
  const verified = latest(data.events, 'verified');
  const field = (name: string, value: Cell) => [
    { text: name, color: '#555555' },
    value === null || value === undefined || value === '' ? '—' : String(value),
  ];
  const failure =
    wo.kind === 'preventive'
      ? [field('Failure code', 'PM')]
      : [
          field('Problem', label(wo.failure_problem_id)),
          field('Cause', label(wo.failure_cause_id)),
          field('Remedy', label(wo.failure_remedy_id)),
        ];
  const labor = data.events.filter((e) => e.event_type === 'labor');
  const laborMinutes = labor.reduce((sum, e) => sum + (e.minutes ?? 0), 0);

  const photoRows: Definition[] = [];
  for (let i = 0; i < data.photos.length; i += 3) {
    photoRows.push({
      columns: data.photos.slice(i, i + 3).map((p) => ({
        image: p.dataUrl,
        fit: [PHOTO_WIDTH, PHOTO_WIDTH],
        width: PHOTO_WIDTH + 8,
      })),
      margin: [0, 0, 0, 8],
    });
  }

  return reportDocument({
    ...options,
    orientation: 'portrait',
    content: [
      {
        text: `${woNumber(wo.number)} ${wo.title}`,
        bold: true,
        fontSize: 14,
        margin: [0, 0, 0, 6],
      },
      {
        table: {
          widths: [90, '*', 90, '*'],
          body: [
            [
              ...field('Site', `${site.code} ${site.name}`),
              ...field('Status', t(`wo.status.${wo.status}`)),
            ],
            [
              ...field('Kind', t(`wo.kind.${wo.kind}`)),
              ...field('Priority', t(`wo.priority.${wo.priority}`)),
            ],
            [
              ...field('Asset', wo.asset_code ? `${wo.asset_code} ${wo.asset_name ?? ''}` : null),
              ...field('Category', label(wo.category_id)),
            ],
            [
              ...field('Assigned to', wo.assignee_name),
              ...field(
                'Estimated',
                wo.estimated_minutes === null ? null : `${wo.estimated_minutes} min`,
              ),
            ],
            [...field('Planned start', wo.planned_start_on), ...field('Due', wo.due_on)],
            [
              ...field(
                'Completed',
                completed
                  ? `${completed.user_name}, ${siteInstant(completed.occurred_at, zone)}`
                  : null,
              ),
              ...field(
                'Verified',
                verified
                  ? `${verified.user_name}, ${siteInstant(verified.occurred_at, zone)}`
                  : null,
              ),
            ],
            [...(failure[0] ?? []), ...(failure[1] ?? ['', ''])],
            ...(failure[2] ? [[...failure[2], '', '']] : []),
            ...(wo.parent_number === null
              ? []
              : [[...field('Follow-up of', woNumber(wo.parent_number)), '', '']]),
          ],
        },
        layout: 'noBorders',
        fontSize: 9,
      },
      ...(wo.description ? [heading('Description'), { text: wo.description }] : []),
      ...(data.checklist.length > 0
        ? [
            heading('Checklist'),
            table(
              ['Step', 'Required', 'Result', 'By', 'When'],
              data.checklist.map((c) => [
                c.label,
                c.is_required,
                c.result === null
                  ? null
                  : `${RESULT[c.result]}${c.result === 'value' && c.value !== null ? ` ${c.value}` : ''}`,
                c.result_by_name,
                c.result_at ? siteInstant(c.result_at, zone) : null,
              ]),
              { widths: ['*', 45, 60, 80, 85] },
            ),
          ]
        : []),
      heading(`Labor (${laborMinutes} min)`),
      labor.length === 0
        ? note('No time logged.')
        : table(
            ['When', 'Who', 'Minutes', 'Category'],
            labor.map((e) => [
              siteInstant(e.occurred_at, zone),
              e.user_name,
              e.minutes,
              label(e.labor_category_id),
            ]),
            { widths: [90, '*', 50, 100], right: [2] },
          ),
      ...(data.parts.length > 0
        ? [
            heading('Parts'),
            table(
              ['When', 'Part', 'Movement', 'Quantity', 'Who'],
              data.parts.map((p) => [
                siteInstant(p.occurred_at, zone),
                `${p.part_code} ${p.part_name}`,
                p.movement_type,
                `${p.quantity} ${p.unit_code}`,
                p.user_name,
              ]),
              { widths: [90, '*', 60, 60, 80] },
            ),
          ]
        : []),
      heading('Timeline'),
      table(
        ['When', 'Who', 'What'],
        data.events.map((e) => [siteInstant(e.occurred_at, zone), e.user_name, eventText(e, data)]),
        { widths: [90, 90, '*'] },
      ),
      ...(data.photos.length > 0 || data.photosNotShown > 0
        ? [
            heading('Photos'),
            ...photoRows,
            ...(data.photosNotShown > 0
              ? [
                  note(
                    `${data.photosNotShown} more ${data.photosNotShown === 1 ? 'photo' : 'photos'} in ManQI, not shown here.`,
                  ),
                ]
              : []),
          ]
        : []),
    ],
  });
}
