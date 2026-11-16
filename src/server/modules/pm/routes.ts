// /api/v1/pm-templates (PRD PM-03, DECISIONS B-55, B-56). Templates are global: staff read
// them, Admins and Managers change them (PRD §13 "PM templates and schedules").

import type { FastifyInstance } from 'fastify';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import {
  createPmTemplateSchema,
  pmTemplateListQuerySchema,
  updatePmTemplateSchema,
} from '../../../shared/schemas/pm.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { EXPORT_MAX_ROWS, sendExport } from '../../http/export.ts';
import {
  createPmTemplate,
  getPmTemplate,
  listPmTemplates,
  setPmTemplateArchived,
  updatePmTemplate,
} from './templates.ts';

export async function pmRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/pm-templates', async (request, reply) => {
    const user = authorize(request, 'pm_templates.view');
    const query = pmTemplateListQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    if (!query.format) return listPmTemplates(ctx, query);
    const { items } = await listPmTemplates(ctx, { ...query, limit: EXPORT_MAX_ROWS, offset: 0 });
    return sendExport(reply, {
      now: request.now,
      name: 'pm-templates',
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
}
