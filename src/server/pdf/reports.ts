// The PDF reports of B-16 as pdfmake documents (DECISIONS B-75): work-order list, PM compliance,
// MTTR, technician workload and asset history. Builders are pure: they take what the report
// services return plus the export context, so tests can read their text without rendering.
// The work-order detail is in work-order.ts.

import { t } from '../../shared/i18n/index.ts';
import type { AssetHistoryEntry } from '../../shared/schemas/assets.ts';
import type { PmComplianceItem, PmComplianceReport } from '../../shared/schemas/pm.ts';
import type {
  AssetHistoryReport,
  MttrReport,
  WorkloadReport,
} from '../../shared/schemas/reports.ts';
import { type WorkOrderListItem, woNumber } from '../../shared/schemas/work-orders.ts';
import type { ExportMeta } from '../http/export.ts';
import {
  type Definition,
  heading,
  note,
  PDF_MAX_ROWS,
  reportDocument,
  siteInstant,
  table,
} from './layout.ts';

type Common = { installationName: string; meta: ExportMeta };

function percent(rate: number | null): string {
  return rate === null ? '—' : `${Math.round(rate * 100)}%`;
}

function minutes(value: number | null): string {
  return value === null ? '—' : `${Math.round(value)} min`;
}

// --- Work-order list ----------------------------------------------------------------------

export function workOrderListDocument(
  options: Common & { items: WorkOrderListItem[]; total: number; siteCodes: Map<string, string> },
): Definition {
  const shown = options.items.slice(0, PDF_MAX_ROWS);
  return reportDocument({
    ...options,
    orientation: 'landscape',
    truncated: { shown: shown.length, total: options.total },
    content: [
      table(
        [
          'Number',
          'Site',
          'Title',
          'Kind',
          'Priority',
          'Status',
          'Asset',
          'Assigned to',
          'Planned',
          'Due',
        ],
        shown.map((wo) => [
          woNumber(wo.number),
          options.siteCodes.get(wo.site_id) ?? '',
          wo.title,
          t(`wo.kind.${wo.kind}`),
          t(`wo.priority.${wo.priority}`),
          t(`wo.status.${wo.status}`),
          wo.asset_code,
          wo.assignee_name,
          wo.planned_start_on,
          wo.due_on,
        ]),
        { widths: [52, 40, '*', 56, 46, 60, 70, 80, 54, 54] },
      ),
    ],
  });
}

// --- PM compliance ------------------------------------------------------------------------

const POPULATION: Record<PmComplianceItem['compliance'], string> = {
  on_time: 'On time',
  late: 'Late',
  open: 'Open',
  cancelled: 'Cancelled',
};

export function pmComplianceDocument(
  options: Common & { report: PmComplianceReport; items: PmComplianceItem[]; total: number },
): Definition {
  const { report } = options;
  const counts = (r: PmComplianceReport['totals']) => [
    r.due,
    r.on_time,
    r.late,
    r.open,
    r.cancelled,
  ];
  const shown = options.items.slice(0, PDF_MAX_ROWS);
  return reportDocument({
    ...options,
    orientation: 'portrait',
    truncated: { shown: shown.length, total: options.total },
    content: [
      {
        text: `PM compliance ${percent(report.totals.rate)}`,
        bold: true,
        fontSize: 14,
        margin: [0, 0, 0, 4],
      },
      note(
        `${report.totals.on_time} of ${report.totals.due} PM work orders due in the period were completed on time: by their due date plus ${report.grace_days} grace days. Open work stays in the count; cancelled work is shown apart.`,
      ),
      table(
        ['Site', 'Rate', 'Due', 'On time', 'Late', 'Open', 'Cancelled'],
        [
          ...report.sites.map((s) => [s.site_code, percent(s.rate), ...counts(s)]),
          ['Total', percent(report.totals.rate), ...counts(report.totals)],
        ],
        { right: [1, 2, 3, 4, 5, 6] },
      ),
      heading('Work orders'),
      table(
        ['Number', 'Asset', 'Title', 'Due', 'Deadline', 'Completed', 'Result'],
        shown.map((i) => [
          woNumber(i.number),
          i.asset_code,
          i.title,
          i.due_on,
          i.deadline_on,
          i.completed_on,
          POPULATION[i.compliance],
        ]),
        { widths: [52, 60, '*', 54, 54, 54, 50] },
      ),
    ],
  });
}

// --- MTTR ---------------------------------------------------------------------------------

export function mttrDocument(options: Common & { report: MttrReport }): Definition {
  const { report } = options;
  const none = report.group === 'asset' ? 'No asset' : 'No location';
  const shown = report.rows.slice(0, PDF_MAX_ROWS);
  return reportDocument({
    ...options,
    orientation: 'portrait',
    truncated: { shown: shown.length, total: report.rows.length },
    content: [
      note(
        'Corrective work completed in the period, at its latest completion: the time spent in progress, without time on hold or time spent completed before a reopen. Times are when the steps were recorded.',
      ),
      table(
        [
          report.group === 'asset' ? 'Asset' : 'Location',
          'Name',
          'Site',
          'Repairs',
          'Mean',
          'Median',
        ],
        [
          ...shown.map((r) => [
            r.asset_code ?? none,
            r.asset_name,
            r.site_code,
            r.count,
            minutes(r.mean_minutes),
            minutes(r.median_minutes),
          ]),
          [
            'Total',
            '',
            '',
            report.totals.count,
            minutes(report.totals.mean_minutes),
            minutes(report.totals.median_minutes),
          ],
        ],
        { widths: [70, '*', 50, 50, 55, 55], right: [3, 4, 5] },
      ),
    ],
  });
}

// --- Technician workload ------------------------------------------------------------------

export function workloadDocument(options: Common & { report: WorkloadReport }): Definition {
  return reportDocument({
    ...options,
    orientation: 'portrait',
    content: [
      note(
        'Per technician in the period: work orders assigned to them, work orders they completed, the time they logged, and their work that is overdue now. Logged time is counted as entered.',
      ),
      table(
        ['Technician', 'Assigned', 'Completed', 'Time logged', 'Overdue now'],
        options.report.rows
          .slice(0, PDF_MAX_ROWS)
          .map((r) => [
            r.disabled ? `${r.name} (disabled)` : r.name,
            r.assigned,
            r.completed,
            minutes(r.labor_minutes),
            r.overdue_open,
          ]),
        { widths: ['*', 60, 60, 70, 70], right: [1, 2, 3, 4] },
      ),
    ],
  });
}

// --- Asset history ------------------------------------------------------------------------

/** What an entry says, as on the asset page (B-54). */
export function describeEntry(entry: AssetHistoryEntry): string {
  const wo =
    entry.wo_number === null ? '' : `${woNumber(entry.wo_number)} ${entry.wo_title ?? ''}: `;
  switch (entry.type) {
    case 'work_order_created':
      return (
        wo +
        t('assets.history.wo_created', { kind: entry.wo_kind ? t(`wo.kind.${entry.wo_kind}`) : '' })
      );
    case 'work_order_status':
      if (entry.from_status === 'completed' && entry.to_status === 'in_progress') {
        return wo + t('assets.history.wo_reopened');
      }
      if (entry.to_status === 'verified') return wo + t('assets.history.wo_verified');
      if (entry.to_status === 'cancelled') return wo + t('assets.history.wo_cancelled');
      return wo + t('assets.history.wo_completed');
    case 'asset_status':
      return t('assets.history.status', {
        from: entry.from_status ? t(`assets.status.${entry.from_status as 'down'}`) : '—',
        to: entry.to_status ? t(`assets.status.${entry.to_status as 'down'}`) : '—',
      });
    case 'asset_lifecycle':
      return entry.action === 'archive'
        ? t('assets.history.archived')
        : entry.action === 'restore'
          ? t('assets.history.restored')
          : t('assets.history.created');
  }
}

export function assetHistoryDocument(options: Common & { report: AssetHistoryReport }): Definition {
  const { report } = options;
  const zone = report.asset.time_zone;
  const withAsset = report.include_children;
  const shown = report.items.slice(0, PDF_MAX_ROWS);
  return reportDocument({
    ...options,
    orientation: 'portrait',
    truncated: { shown: shown.length, total: report.total },
    content: [
      {
        text: `${report.asset.code} ${report.asset.name} (${report.asset.site_code})`,
        bold: true,
        fontSize: 12,
        margin: [0, 0, 0, 4],
      },
      note(
        withAsset
          ? `This asset and everything below it (${report.assets} assets), newest first. Times in the site's time zone.`
          : "Newest first. Times in the site's time zone.",
      ),
      table(
        ['When', ...(withAsset ? ['Asset'] : []), 'What', 'By', 'Note'],
        shown.map((e) => [
          siteInstant(e.occurred_at, zone),
          ...(withAsset ? [e.asset_code] : []),
          describeEntry(e),
          e.actor_name ?? t('assets.history.system'),
          e.note,
        ]),
        { widths: withAsset ? [80, 60, '*', 70, 110] : [80, '*', 80, 130] },
      ),
    ],
  });
}
