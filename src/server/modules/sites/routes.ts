// /api/v1/sites. Reading: any signed-in user, limited to their sites. Changes: Admin only.

import type { FastifyInstance } from 'fastify';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import {
  createSiteSchema,
  siteListQuerySchema,
  updateSiteSchema,
} from '../../../shared/schemas/sites.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { createSite, listSites, setSiteArchived, updateSite } from './service.ts';

export async function sitesRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/sites', async (request) => {
    // The list itself is limited to the user's sites (listSites → siteScope).
    const user = authorize(request, 'sites.view');
    const query = siteListQuerySchema.parse(request.query);
    return listSites({ db, now: request.now, user }, query);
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
