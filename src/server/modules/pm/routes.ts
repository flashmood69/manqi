// /api/v1/pm-templates, /pm-schedules, /pm-forecast and /pm-compliance (PRD PM-01–05;
// DECISIONS B-18, B-55–B-60). Compliance is a report: Admins and Managers of the site.
// Templates are global: staff read them, Admins and Managers change them. Schedules belong to a
// site: its staff read them, its Admins and Managers change them (PRD §13 "PM templates and
// schedules").

import type { FastifyInstance } from 'fastify';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import {
  createPmScheduleSchema,
  createPmTemplateSchema,
  pmComplianceItemsQuerySchema,
  pmComplianceQuerySchema,
  pmForecastQuerySchema,
  pmScheduleListQuerySchema,
  pmTemplateListQuerySchema,
  updatePmScheduleSchema,
  updatePmTemplateSchema,
} from '../../../shared/schemas/pm.ts';
import { woNumber } from '../../../shared/schemas/work-orders.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { codesById, EXPORT_MAX_ROWS, exportMeta, ratio, sendExport } from '../../http/export.ts';
import { renderPdf } from '../../pdf/engine.ts';
import { PDF_MAX_ROWS, type PdfOptions, sendPdf } from '../../pdf/layout.ts';
import { pmComplianceDocument } from '../../pdf/reports.ts';
import { getPmCompliance, listPmComplianceItems } from './compliance.ts';
import { getPmForecast } from './forecast.ts';
import {
  createPmSchedule,
  getPmSchedule,
  listPmSchedules,
  setPmScheduleArchived,
  updatePmSchedule,
} from './schedules.ts';
import {
  createPmTemplate,
  getPmTemplate,
  listPmTemplates,
  setPmTemplateArchived,
  updatePmTemplate,
} from './templates.ts';

export async function pmRoutes(
  app: FastifyInstance,
  options: { db: Db; pdf: PdfOptions },
): Promise<void> {
  const { db, pdf } = options;

  app.get('/pm-templates', async (request, reply) => {
    const user = authorize(request, 'pm_templates.view');
    const query = pmTemplateListQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    if (!query.format) return listPmTemplates(ctx, query);
    const { items } = await listPmTemplates(ctx, { ...query, limit: EXPORT_MAX_ROWS, offset: 0 });
    return sendExport(reply, {
      now: request.now,
      name: 'pm-templates',
      context: { db, user, title: 'PM templates', query },
      format: query.format,
      items,
      csv: {
        header: ['name', 'description', 'estimated_minutes', 'checklist', 'archived'],
        row: (p) => [
          p.name,
          p.description,
          p.estimated_minutes,
          JSON.stringify(p.checklist),
          p.archived_at !== null,
        ],
      },
    });
  });

  app.get('/pm-templates/:id', async (request) => {
    const user = authorize(request, 'pm_templates.view');
    const { id } = idParamsSchema.parse(request.params);
    return getPmTemplate({ db, now: request.now, user }, id);
  });

  app.post('/pm-templates', async (request, reply) => {
    const user = authorize(request, 'pm_templates.manage');
    const body = createPmTemplateSchema.parse(request.body);
    const template = await createPmTemplate({ db, now: request.now, user }, body);
    reply.status(201);
    return template;
  });

  app.patch('/pm-templates/:id', async (request) => {
    const user = authorize(request, 'pm_templates.manage');
    const { id } = idParamsSchema.parse(request.params);
    const body = updatePmTemplateSchema.parse(request.body);
    return updatePmTemplate({ db, now: request.now, user }, id, body);
  });

  app.post('/pm-templates/:id/archive', async (request) => {
    const user = authorize(request, 'pm_templates.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setPmTemplateArchived({ db, now: request.now, user }, id, true);
  });

  app.post('/pm-templates/:id/restore', async (request) => {
    const user = authorize(request, 'pm_templates.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setPmTemplateArchived({ db, now: request.now, user }, id, false);
  });

  app.get('/pm-schedules', async (request, reply) => {
    const user = authorize(request, 'pm.view');
    const query = pmScheduleListQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    if (!query.format) return listPmSchedules(ctx, query);
    const { items } = await listPmSchedules(ctx, { ...query, limit: EXPORT_MAX_ROWS, offset: 0 });
    return sendExport(reply, {
      now: request.now,
      name: 'pm-schedules',
      context: { db, user, title: 'PM schedules', query },
      format: query.format,
      items,
      csv: {
        header: [
          'asset',
          'asset_name',
          'template',
          'trigger',
          'recurrence',
          'interval_count',
          'interval_unit',
          'anchor_on',
          'next_due_on',
          'lead_days',
          'sensor',
          'meter_interval',
          'next_due_value',
          'priority',
          'assignee',
          'open_work_order',
          'archived',
        ],
        row: (p) => [
          p.asset_code,
          p.asset_name,
          p.template_name,
          p.trigger_type,
          p.recurrence,
          p.interval_count,
          p.interval_unit,
          p.anchor_on,
          p.next_due_on,
          p.lead_days,
          p.meter?.sensor_key ?? null,
          p.meter?.interval ?? null,
          p.meter?.next_due_value ?? null,
          p.priority,
          p.assignee_name,
          p.open_wo ? woNumber(p.open_wo.number) : null,
          p.archived_at !== null,
        ],
      },
    });
  });

  app.get('/pm-schedules/:id', async (request) => {
    const user = authorize(request, 'pm.view');
    const { id } = idParamsSchema.parse(request.params);
    return getPmSchedule({ db, now: request.now, user }, id);
  });

  app.post('/pm-schedules', async (request, reply) => {
    const user = authorize(request, 'pm.manage');
    const body = createPmScheduleSchema.parse(request.body);
    const schedule = await createPmSchedule({ db, now: request.now, user }, body);
    reply.status(201);
    return schedule;
  });

  app.patch('/pm-schedules/:id', async (request) => {
    const user = authorize(request, 'pm.manage');
    const { id } = idParamsSchema.parse(request.params);
    const body = updatePmScheduleSchema.parse(request.body);
    return updatePmSchedule({ db, now: request.now, user }, id, body);
  });

  app.post('/pm-schedules/:id/archive', async (request) => {
    const user = authorize(request, 'pm.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setPmScheduleArchived({ db, now: request.now, user }, id, true);
  });

  app.post('/pm-schedules/:id/restore', async (request) => {
    const user = authorize(request, 'pm.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setPmScheduleArchived({ db, now: request.now, user }, id, false);
  });

  app.get('/pm-forecast', async (request, reply) => {
    const user = authorize(request, 'pm.view');
    const query = pmForecastQuerySchema.parse(request.query);
    const forecast = await getPmForecast({ db, now: request.now, user }, query);
    if (!query.format) return forecast;
    const sites = await codesById(db, 'sites');
    return sendExport(reply, {
      now: request.now,
      name: 'pm-forecast',
      context: { db, user, title: 'PM forecast', query },
      format: query.format,
      items: forecast.items,
      csv: {
        header: [
          'due_on',
          'overdue',
          'estimated',
          'site',
          'asset',
          'asset_name',
          'template',
          'estimated_minutes',
          'priority',
          'assignee',
          'work_order',
        ],
        row: (i) => [
          i.due_on,
          i.overdue,
          i.estimated,
          sites.get(i.site_id) ?? i.site_id,
          i.asset_code,
          i.asset_name,
          i.template_name,
          i.estimated_minutes,
          i.priority,
          i.assignee_name,
          i.wo === null ? null : woNumber(i.wo.number),
        ],
      },
    });
  });

  app.get('/pm-compliance', async (request, reply) => {
    const user = authorize(request, 'reports.view');
    const query = pmComplianceQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    const report = await getPmCompliance(ctx, query);
    if (!query.format) return report;
    if (query.format === 'pdf') {
      const list = await listPmComplianceItems(ctx, {
        from: query.from,
        to: query.to,
        site_id: query.site_id,
        limit: PDF_MAX_ROWS,
        offset: 0,
      });
      const meta = await exportMeta({ db, user, now: request.now, title: 'PM compliance', query });
      const document = pmComplianceDocument({
        installationName: pdf.installationName,
        meta,
        report,
        items: list.items,
        total: list.total,
      });
      return sendPdf(reply, request.now, 'pm-compliance', await renderPdf(document));
    }
    // One row per site, then the total (B-74).
    const rows = [...report.sites, { ...report.totals, site_code: 'total' }];
    return sendExport(reply, {
      now: request.now,
      name: 'pm-compliance-summary',
      context: { db, user, title: 'PM compliance', query },
      format: query.format,
      items: report.sites,
      report: { summary: { grace_days: report.grace_days, totals: report.totals } },
      csv: {
        header: ['site', 'due', 'on_time', 'late', 'open', 'cancelled', 'rate'],
        row: (s) => [s.site_code, s.due, s.on_time, s.late, s.open, s.cancelled, ratio(s.rate)],
      },
      csvRows: rows,
    });
  });

  app.get('/pm-compliance/work-orders', async (request, reply) => {
    const user = authorize(request, 'reports.view');
    const query = pmComplianceItemsQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    if (!query.format) return listPmComplianceItems(ctx, query);
    const { items } = await listPmComplianceItems(ctx, {
      ...query,
      limit: EXPORT_MAX_ROWS,
      offset: 0,
    });
    return sendExport(reply, {
      now: request.now,
      name: 'pm-compliance',
      context: { db, user, title: 'PM compliance work orders', query },
      format: query.format,
      items,
      csv: {
        header: [
          'number',
          'site',
          'asset',
          'title',
          'status',
          'due_on',
          'deadline_on',
          'completed_on',
          'compliance',
        ],
        row: (i) => [
          woNumber(i.number),
          i.site_code,
          i.asset_code,
          i.title,
          i.status,
          i.due_on,
          i.deadline_on,
          i.completed_on,
          i.compliance,
        ],
      },
    });
  });
}
