// /api/v1/reports/* (PRD RPT-02–05, AST-05; DECISIONS B-18, B-71, B-73, B-74). Reports are for
// Admins and Managers of the site (`reports.view`); the workload report also lets a technician
// see their own row (`workload.view`, PRD §13 "own workload"). Read-only. `?format=csv|json`
// downloads the same report with its context (B-74).

import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  assetHistoryReportQuerySchema,
  backlogQuerySchema,
  mttrQuerySchema,
  pmTrendQuerySchema,
  workloadQuerySchema,
} from '../../../shared/schemas/reports.ts';
import { woNumber } from '../../../shared/schemas/work-orders.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { EXPORT_MAX_ROWS, exportMeta, minutesCell, ratio, sendExport } from '../../http/export.ts';
import { renderPdf } from '../../pdf/engine.ts';
import { type Definition, PDF_MAX_ROWS, type PdfOptions, sendPdf } from '../../pdf/layout.ts';
import { assetHistoryDocument, mttrDocument, workloadDocument } from '../../pdf/reports.ts';
import { getAssetHistoryReport } from './asset-history.ts';
import { getBacklog } from './backlog.ts';
import { getMttr } from './mttr.ts';
import { getPmTrend } from './pm-trend.ts';
import { getWorkload } from './workload.ts';

export async function reportsRoutes(
  app: FastifyInstance,
  options: { db: Db; pdf: PdfOptions },
): Promise<void> {
  const { db, pdf } = options;

  /** Renders a report document and sends it as `<name>-<UTC time>.pdf`. */
  async function pdfReply(
    reply: FastifyReply,
    now: Date,
    name: string,
    build: (installationName: string) => Definition,
  ) {
    return sendPdf(reply, now, name, await renderPdf(build(pdf.installationName)));
  }

  app.get('/reports/pm-compliance-trend', async (request, reply) => {
    const user = authorize(request, 'reports.view');
    const query = pmTrendQuerySchema.parse(request.query);
    const report = await getPmTrend({ db, now: request.now, user }, query);
    if (!query.format) return report;
    return sendExport(reply, {
      now: request.now,
      name: 'pm-compliance-trend',
      context: { db, user, title: 'PM compliance trend', query },
      format: query.format,
      items: report.months,
      report: { summary: { grace_days: report.grace_days, totals: report.totals } },
      csvRows: [...report.months, { ...report.totals, month: 'total' }],
      csv: {
        header: ['month', 'due', 'on_time', 'late', 'open', 'cancelled', 'rate'],
        row: (m) => [m.month, m.due, m.on_time, m.late, m.open, m.cancelled, ratio(m.rate)],
      },
    });
  });

  app.get('/reports/mttr', async (request, reply) => {
    const user = authorize(request, 'reports.view');
    const query = mttrQuerySchema.parse(request.query);
    const report = await getMttr({ db, now: request.now, user }, query);
    if (!query.format) return report;
    if (query.format === 'pdf') {
      const meta = await exportMeta({
        db,
        user,
        now: request.now,
        title: `MTTR by ${query.group}`,
        query,
      });
      return pdfReply(reply, request.now, `mttr-by-${query.group}`, (installationName) =>
        mttrDocument({ installationName, meta, report }),
      );
    }
    const none = query.group === 'asset' ? 'No asset' : 'No location';
    return sendExport(reply, {
      now: request.now,
      name: `mttr-by-${query.group}`,
      context: { db, user, title: `MTTR by ${query.group}`, query },
      format: query.format,
      items: report.rows,
      report: { summary: { totals: report.totals } },
      csvRows: [
        ...report.rows,
        {
          ...report.totals,
          asset_id: null,
          asset_code: 'total',
          asset_name: null,
          asset_kind: null,
          site_code: null,
        },
      ],
      csv: {
        header: [query.group, 'name', 'kind', 'site', 'repairs', 'mean_minutes', 'median_minutes'],
        row: (r) => [
          r.asset_code,
          r.asset_code === null ? none : r.asset_name,
          r.asset_kind,
          r.site_code,
          r.count,
          minutesCell(r.mean_minutes),
          minutesCell(r.median_minutes),
        ],
      },
    });
  });

  app.get('/reports/workload', async (request, reply) => {
    // Technicians pass too; the service limits them to their own row.
    const user = authorize(request, 'workload.view');
    const query = workloadQuerySchema.parse(request.query);
    const report = await getWorkload({ db, now: request.now, user }, query);
    if (!query.format) return report;
    if (query.format === 'pdf') {
      const meta = await exportMeta({
        db,
        user,
        now: request.now,
        title: 'Technician workload',
        query,
      });
      return pdfReply(reply, request.now, 'workload', (installationName) =>
        workloadDocument({ installationName, meta, report }),
      );
    }
    return sendExport(reply, {
      now: request.now,
      name: 'workload',
      context: { db, user, title: 'Technician workload', query },
      format: query.format,
      items: report.rows,
      report: { summary: { all_technicians: report.all_technicians } },
      csv: {
        header: [
          'technician',
          'disabled',
          'assigned',
          'completed',
          'labor_minutes',
          'overdue_open',
        ],
        row: (r) => [r.name, r.disabled, r.assigned, r.completed, r.labor_minutes, r.overdue_open],
      },
    });
  });

  app.get('/reports/backlog', async (request, reply) => {
    const user = authorize(request, 'reports.view');
    const query = backlogQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    if (!query.format) return getBacklog(ctx, query);
    const report = await getBacklog(ctx, { ...query, limit: EXPORT_MAX_ROWS, offset: 0 });
    return sendExport(reply, {
      now: request.now,
      name: 'backlog',
      context: { db, user, title: 'Backlog aging', query },
      format: query.format,
      items: report.items,
      report: {
        summary: { totals: report.totals, sites: report.sites, total: report.items_total },
      },
      csv: {
        header: [
          'number',
          'site',
          'title',
          'priority',
          'status',
          'assignee',
          'asset',
          'created_on',
          'age_band',
        ],
        row: (w) => [
          woNumber(w.number),
          w.site_code,
          w.title,
          w.priority,
          w.status,
          w.assignee_name,
          w.asset_code,
          w.created_on,
          w.band,
        ],
      },
    });
  });

  app.get('/reports/asset-history', async (request, reply) => {
    const user = authorize(request, 'reports.view');
    const query = assetHistoryReportQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    if (!query.format) return getAssetHistoryReport(ctx, query);
    const report = await getAssetHistoryReport(ctx, {
      ...query,
      limit: query.format === 'pdf' ? PDF_MAX_ROWS : EXPORT_MAX_ROWS,
      offset: 0,
    });
    if (query.format === 'pdf') {
      const meta = await exportMeta({
        db,
        user,
        now: request.now,
        title: `Asset history: ${report.asset.code}`,
        query: { ...query, asset_id: report.asset.code },
      });
      return pdfReply(
        reply,
        request.now,
        `asset-history-${report.asset.code}`,
        (installationName) => assetHistoryDocument({ installationName, meta, report }),
      );
    }
    return sendExport(reply, {
      now: request.now,
      name: `asset-history-${report.asset.code}`,
      context: {
        db,
        user,
        title: `Asset history: ${report.asset.code}`,
        query: { ...query, asset_id: report.asset.code },
      },
      format: query.format,
      items: report.items,
      report: {
        summary: {
          asset: report.asset,
          include_children: report.include_children,
          assets: report.assets,
          total: report.total,
        },
      },
      csv: {
        header: [
          'occurred_at',
          'asset',
          'type',
          'work_order',
          'title',
          'from',
          'to',
          'action',
          'by',
          'note',
        ],
        row: (e) => [
          e.occurred_at,
          e.asset_code,
          e.type,
          e.wo_number === null ? null : woNumber(e.wo_number),
          e.wo_title,
          e.from_status,
          e.to_status,
          e.action,
          e.actor_name ?? 'System',
          e.note,
        ],
      },
    });
  });
}
