// /api/v1/lookups. Reading: any signed-in user (pickers everywhere). Changes: Admin and Manager.

import type { FastifyInstance } from 'fastify';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import {
  createLookupSchema,
  lookupListQuerySchema,
  updateLookupSchema,
} from '../../../shared/schemas/lookups.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { createLookup, listLookups, setLookupArchived, updateLookup } from './service.ts';

export async function lookupsRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/lookups', async (request) => {
    const user = authorize(request, 'lookups.view');
    const query = lookupListQuerySchema.parse(request.query);
    return listLookups({ db, now: request.now, user }, query);
  });

  app.post('/lookups', async (request, reply) => {
    const user = authorize(request, 'lookups.manage');
    const body = createLookupSchema.parse(request.body);
    const lookup = await createLookup({ db, now: request.now, user }, body);
    reply.status(201);
    return lookup;
  });

  app.patch('/lookups/:id', async (request) => {
    const user = authorize(request, 'lookups.manage');
    const { id } = idParamsSchema.parse(request.params);
    const body = updateLookupSchema.parse(request.body);
    return updateLookup({ db, now: request.now, user }, id, body);
  });

  app.post('/lookups/:id/archive', async (request) => {
    const user = authorize(request, 'lookups.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setLookupArchived({ db, now: request.now, user }, id, true);
  });

  app.post('/lookups/:id/restore', async (request) => {
    const user = authorize(request, 'lookups.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setLookupArchived({ db, now: request.now, user }, id, false);
  });
}
