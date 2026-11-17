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
import { EXPORT_MAX_ROWS, sendExport } from '../../http/export.ts';
import { createLookup, listLookups, setLookupArchived, updateLookup } from './service.ts';

export async function lookupsRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/lookups', async (request, reply) => {
    const user = authorize(request, 'lookups.view');
    const query = lookupListQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    if (!query.format) return listLookups(ctx, query);
    const { items } = await listLookups(ctx, { ...query, limit: EXPORT_MAX_ROWS, offset: 0 });
    return sendExport(reply, {
      now: request.now,
      name: 'lookups',
      context: { db, user, title: 'Lookups', query },
      format: query.format,
      items,
      csv: {
        header: ['category', 'code', 'label', 'sort_order', 'archived'],
        row: (l) => [l.category, l.code, l.label, l.sort_order, l.archived_at !== null],
      },
    });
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
