// PDF report documents (DECISIONS B-16, B-75): what the pages say, read from the document
// definitions, and that they render.

import { describe, expect, test } from 'vitest';
import type { AssetHistoryEntry } from '../../shared/schemas/assets.ts';
import type { WoEvent, WorkOrderListItem } from '../../shared/schemas/work-orders.ts';
import type { ExportMeta } from '../http/export.ts';
import { renderPdf } from './engine.ts';
import {
  cellText,
  type Definition,
  headerLines,
  PDF_MAX_ROWS,
  siteInstant,
  table,
  utcMinute,
} from './layout.ts';
import { describeEntry, workOrderListDocument } from './reports.ts';
import { type WorkOrderPdfData, workOrderDocument } from './work-order.ts';

const META: ExportMeta = {
  title: 'Work orders',
  period: null,
  filters: { site: 'ALPHA', status: 'open' },
  generated_at: '2026-12-02T10:00:00.000Z',
  generated_by: 'Mia Manager',
};

/** Every text string in a document definition, in order. */
function texts(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap(texts);
  if (node && typeof node === 'object') {
    const record = node as Record<string, unknown>;
    return [
      ...(typeof record.text === 'string' ? [record.text] : []),
      ...Object.entries(record)
        .filter(([key]) => key !== 'text' && key !== 'image')
        .flatMap(([, value]) => texts(value)),
    ];
  }
  return [];
}

function header(document: Definition): string[] {
  return texts((document.header as () => unknown)());
}

function wo(overrides: Partial<WorkOrderListItem> = {}): WorkOrderListItem {
  return {
    id: 'wo-1',
    number: 7,
    site_id: 'site-a',
    asset_id: null,
    category_id: null,
    request_id: null,
    kind: 'corrective',
    title: 'Replace the seal',
    description: '',
    priority: 'high',
    status: 'open',
    hold_reason: null,
    assignee_id: null,
    planned_start_on: null,
    due_on: '2026-12-01',
    estimated_minutes: null,
    failure_problem_id: null,
    failure_cause_id: null,
    failure_remedy_id: null,
    parent_wo_id: null,
    created_by: null,
    version: 1,
    created_at: '2026-11-01T08:00:00.000Z',
    updated_at: '2026-11-01T08:00:00.000Z',
    asset_code: 'PUMP-1',
    asset_name: 'Pump 1',
    assignee_name: null,
    parent_number: null,
    ...overrides,
  };
}

describe('layout', () => {
  test('header: installation, title, period and filters, who and when (B-16)', () => {
    expect(headerLines('Plant maintenance', META, null)).toEqual([
      'Plant maintenance — Work orders',
      'Filters: site=ALPHA; status=open',
      'Generated 2026-12-02 10:00 UTC by Mia Manager',
    ]);
    const period = { ...META, period: { from: '2026-11-01', to: '2026-11-30' }, filters: {} };
    expect(headerLines('ManQI', period, { shown: 2000, total: 2000 })[1]).toBe(
      'Period: 2026-11-01 to 2026-11-30 · Filters: none',
    );
    expect(headerLines('ManQI', META, { shown: 2000, total: 2345 })[3]).toBe(
      'Showing 2,000 of 2,345 rows. Narrow the filters or use CSV for all rows.',
    );
  });

  test('cells, times and tables', () => {
    expect([cellText(null), cellText(''), cellText(3), cellText(true), cellText(false)]).toEqual([
      '—',
      '—',
      '3',
      'Yes',
      'No',
    ]);
    expect(utcMinute('2026-12-02T10:05:59.000Z')).toBe('2026-12-02 10:05 UTC');
    expect(siteInstant('2026-12-02T10:05:00.000Z', 'Europe/Rome')).toBe('2 Dec 2026, 11:05');
    const t = table(['Name', 'Count'], [['a', 1]], { right: [1] }) as {
      table: { body: unknown[][]; widths: unknown[] };
    };
    expect(t.table.widths).toEqual(['*', '*']);
    expect(t.table.body[1]).toEqual(['a', { text: '1', alignment: 'right' }]);
  });

  test('footer numbers the pages', () => {
    const document = workOrderListDocument({
      installationName: 'ManQI',
      meta: META,
      items: [],
      total: 0,
      siteCodes: new Map(),
    });
    expect((document.footer as (p: number, n: number) => { text: string })(2, 5).text).toBe(
      'Page 2 of 5',
    );
  });
});

describe('work-order list', () => {
  test('one row per work order, landscape; at most 2,000 rows with a note', () => {
    const items = Array.from({ length: PDF_MAX_ROWS + 1 }, (_, i) => wo({ number: i + 1 }));
    const document = workOrderListDocument({
      installationName: 'ManQI',
      meta: META,
      items,
      total: 2500,
      siteCodes: new Map([['site-a', 'ALPHA']]),
    });
    expect(document.pageOrientation).toBe('landscape');
    const body = (document.content as { table: { body: unknown[][] } }[])[0]?.table.body ?? [];
    expect(body).toHaveLength(PDF_MAX_ROWS + 1);
    expect(texts(body[1])).toEqual([
      'WO-000001',
      'ALPHA',
      'Replace the seal',
      'Corrective',
      'High',
      'Open',
      'PUMP-1',
      '—',
      '—',
      '2026-12-01',
    ]);
    expect(header(document)).toContain(
      'Showing 2,000 of 2,500 rows. Narrow the filters or use CSV for all rows.',
    );
  });
});

describe('asset history entries', () => {
  const entry = (overrides: Partial<AssetHistoryEntry>): AssetHistoryEntry => ({
    id: 'e',
    type: 'work_order_status',
    occurred_at: '2026-11-01T08:00:00.000Z',
    actor_name: null,
    wo_id: 'w',
    wo_number: 7,
    wo_title: 'Seal',
    wo_kind: 'corrective',
    wo_status: 'completed',
    from_status: 'in_progress',
    to_status: 'completed',
    action: null,
    note: null,
    ...overrides,
  });

  test('say what happened, as on the asset page', () => {
    expect(describeEntry(entry({ type: 'work_order_created' }))).toBe(
      'WO-000007 Seal: created (Corrective)',
    );
    expect(describeEntry(entry({}))).toBe('WO-000007 Seal: completed');
    expect(describeEntry(entry({ to_status: 'verified' }))).toBe('WO-000007 Seal: verified');
    expect(describeEntry(entry({ to_status: 'cancelled' }))).toBe('WO-000007 Seal: cancelled');
    expect(describeEntry(entry({ from_status: 'completed', to_status: 'in_progress' }))).toBe(
      'WO-000007 Seal: reopened',
    );
    const asset = { wo_id: null, wo_number: null, wo_title: null, wo_kind: null };
    expect(
      describeEntry(
        entry({ ...asset, type: 'asset_status', from_status: 'operational', to_status: 'down' }),
      ),
    ).toBe('Status Operational → Down');
    expect(describeEntry(entry({ ...asset, type: 'asset_lifecycle', action: 'archive' }))).toBe(
      'Asset archived',
    );
  });
});

describe('work-order detail', () => {
  const event = (overrides: Partial<WoEvent>): WoEvent => ({
    id: 'e1',
    wo_id: 'wo-1',
    user_id: 'u',
    user_name: 'Tom Tech',
    event_type: 'status_change',
    from_status: 'in_progress',
    to_status: 'completed',
    hold_reason: null,
    body: null,
    file_id: null,
    minutes: null,
    labor_category_id: null,
    checklist_item_id: null,
    result: null,
    value: null,
    occurred_at: '2026-11-10T09:00:00.000Z',
    ...overrides,
  });
  const PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

  function data(overrides: Partial<WorkOrderPdfData> = {}): WorkOrderPdfData {
    return {
      wo: wo({ status: 'completed', failure_problem_id: 'p', description: 'Leaks at the shaft' }),
      site: { code: 'ALPHA', name: 'Alpha plant', time_zone: 'Europe/Rome' },
      labels: new Map([
        ['p', 'LEAK Leak'],
        ['mech', 'MECH Mechanical'],
      ]),
      checklist: [],
      events: [
        event({
          event_type: 'labor',
          from_status: null,
          to_status: null,
          minutes: 45,
          labor_category_id: 'mech',
        }),
        event({}),
      ],
      parts: [],
      photos: [],
      photosNotShown: 0,
      ...overrides,
    };
  }

  test('fields, failure codes, who completed it, labor and timeline', () => {
    const all = texts(
      workOrderDocument({ installationName: 'ManQI', meta: META, data: data() }).content,
    );
    expect(all).toContain('WO-000007 Replace the seal');
    expect(all).toContain('LEAK Leak');
    expect(all).toContain('Tom Tech, 10 Nov 2026, 10:00');
    expect(all).toContain('Labor (45 min)');
    expect(all).toContain('Logged 45 min · MECH Mechanical');
    expect(all).toContain('In progress → Completed');
    expect(all).toContain('Leaks at the shaft');
    expect(all).not.toContain('Photos');
  });

  test('preventive work shows the code PM; photos three per row, the rest counted', () => {
    const document = workOrderDocument({
      installationName: 'ManQI',
      meta: META,
      data: data({
        wo: wo({ kind: 'preventive' }),
        events: [],
        photos: [{ dataUrl: PNG }, { dataUrl: PNG }, { dataUrl: PNG }, { dataUrl: PNG }],
        photosNotShown: 2,
      }),
    });
    const all = texts(document.content);
    expect(all).toContain('PM');
    expect(all).toContain('No time logged.');
    expect(all).toContain('2 more photos in ManQI, not shown here.');
    const rows = (document.content as { columns?: unknown[] }[]).filter((c) => c.columns);
    expect(rows.map((r) => r.columns?.length)).toEqual([3, 1]);
  });

  test('renders a PDF with the photos', async () => {
    const pdf = await renderPdf(
      workOrderDocument({
        installationName: 'ManQI',
        meta: META,
        data: data({ photos: [{ dataUrl: PNG }] }),
      }),
    );
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.toString('latin1')).toContain('/Subtype /Image');
  });
});
