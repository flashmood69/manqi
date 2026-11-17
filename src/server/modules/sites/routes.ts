// /api/v1/sites. Reading: any signed-in user, limited to their sites. Changes: Admin only.

import type { FastifyInstance } from 'fastify';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import { importRequestSchema } from '../../../shared/schemas/import.ts';
import {
  createSiteSchema,
  siteListQuerySchema,
  updateSiteSchema,
} from '../../../shared/schemas/sites.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { EXPORT_MAX_ROWS, sendExport } from '../../http/export.ts';
import { runImport } from '../../import/framework.ts';
import { SITE_COLUMNS, sitesImporter } from './import.ts';
import { createSite, listSites, setSiteArchived, updateSite } from './service.ts';

/** Imports send the whole file as JSON text (at most 5 MB of CSV). */
export const IMPORT_BODY_LIMIT = 6 * 1024 * 1024;

export async function sitesRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/sites', async (request, reply) => {
    // The list itself is limited to the user's sites (listSites → siteScope).
    const user = authorize(request, 'sites.view');
    const query = siteListQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    if (!query.format) return listSites(ctx, query);
    const { items } = await listSites(ctx, { ...query, limit: EXPORT_MAX_ROWS, offset: 0 });
    // The CSV has exactly the import columns, so an export can be edited and imported again.
    return sendExport(reply, {
      now: request.now,
      name: 'sites',
      context: { db, user, title: 'Sites', query },
      format: query.format,
      items,
      csv: { header: [...SITE_COLUMNS], row: (s) => [s.code, s.name, s.time_zone] },
    });
  });

  app.post('/sites/import', { bodyLimit: IMPORT_BODY_LIMIT }, async (request) => {
    const user = authorize(request, 'sites.manage');
    const body = importRequestSchema.parse(request.body);
    const { report } = await runImport({ db, now: request.now, user }, sitesImporter, body);
    return report;
  });

  app.post('/sites', async (request, reply) => {
    const user = authorize(request, 'sites.manage');
    const body = createSiteSchema.parse(request.body);
    const site = await createSite({ db, now: request.now, user }, body);
    reply.status(201);
    return site;
  });

  app.patch('/sites/:id', async (request) => {
    const user = authorize(request, 'sites.manage');
    const { id } = idParamsSchema.parse(request.params);
    const body = updateSiteSchema.parse(request.body);
    return updateSite({ db, now: request.now, user }, id, body);
  });

  app.post('/sites/:id/archive', async (request) => {
    const user = authorize(request, 'sites.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setSiteArchived({ db, now: request.now, user }, id, true);
  });

  app.post('/sites/:id/restore', async (request) => {
    const user = authorize(request, 'sites.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setSiteArchived({ db, now: request.now, user }, id, false);
  });
}
