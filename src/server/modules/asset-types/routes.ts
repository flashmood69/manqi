// /api/v1/asset-types. Reading: any signed-in user (asset forms, request category
// preselection). Changes: Admin and Manager (PRD §13).

import type { FastifyInstance } from 'fastify';
import {
  assetTypeListQuerySchema,
  createAssetTypeSchema,
  updateAssetTypeSchema,
} from '../../../shared/schemas/asset-types.ts';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { EXPORT_MAX_ROWS, sendExport } from '../../http/export.ts';
import {
  createAssetType,
  getAssetType,
  listAssetTypes,
  setAssetTypeArchived,
  updateAssetType,
  workCategoryCodes,
} from './service.ts';

export async function assetTypesRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/asset-types', async (request, reply) => {
    const user = authorize(request, 'asset_types.view');
    const query = assetTypeListQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    if (!query.format) return listAssetTypes(ctx, query);
    const { items } = await listAssetTypes(ctx, { ...query, limit: EXPORT_MAX_ROWS, offset: 0 });
    const categories = await workCategoryCodes(ctx);
    return sendExport(reply, {
      now: request.now,
      name: 'asset-types',
      context: { db, user, title: 'Asset types', query },
      format: query.format,
      items,
      csv: {
        header: ['code', 'name', 'default_work_category', 'field_defs', 'archived'],
        row: (a) => [
          a.code,
          a.name,
          a.default_work_category_id === null
            ? null
            : (categories.get(a.default_work_category_id) ?? null),
          JSON.stringify(a.field_defs),
          a.archived_at !== null,
        ],
      },
    });
  });

  app.get('/asset-types/:id', async (request) => {
    const user = authorize(request, 'asset_types.view');
    const { id } = idParamsSchema.parse(request.params);
    return getAssetType({ db, now: request.now, user }, id);
  });

  app.post('/asset-types', async (request, reply) => {
    const user = authorize(request, 'asset_types.manage');
    const body = createAssetTypeSchema.parse(request.body);
    const type = await createAssetType({ db, now: request.now, user }, body);
    reply.status(201);
    return type;
  });

  app.patch('/asset-types/:id', async (request) => {
    const user = authorize(request, 'asset_types.manage');
    const { id } = idParamsSchema.parse(request.params);
    const body = updateAssetTypeSchema.parse(request.body);
    return updateAssetType({ db, now: request.now, user }, id, body);
  });

  app.post('/asset-types/:id/archive', async (request) => {
    const user = authorize(request, 'asset_types.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setAssetTypeArchived({ db, now: request.now, user }, id, true);
  });

  app.post('/asset-types/:id/restore', async (request) => {
    const user = authorize(request, 'asset_types.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setAssetTypeArchived({ db, now: request.now, user }, id, false);
  });
}
