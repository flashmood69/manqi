// /api/v1/assets. Reading: every role, within their sites (requesters get code and name only).
// Changes: Admins, and Managers of the asset's site (PRD §13, DECISIONS B-33). Assets of other
// sites are reported as not found.

import type { FastifyInstance } from 'fastify';
import {
  assetListQuerySchema,
  assetStatusSchema,
  createAssetSchema,
  updateAssetSchema,
} from '../../../shared/schemas/assets.ts';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import {
  createAsset,
  getAsset,
  listAssets,
  setAssetArchived,
  setAssetStatus,
  updateAsset,
} from './service.ts';

export async function assetsRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/assets', async (request) => {
    const user = authorize(request, 'assets.view_basic');
    const query = assetListQuerySchema.parse(request.query);
    return listAssets({ db, now: request.now, user }, query);
  });

  app.get('/assets/:id', async (request) => {
    const user = authorize(request, 'assets.view_basic');
    const { id } = idParamsSchema.parse(request.params);
    return getAsset({ db, now: request.now, user }, id);
  });

  app.post('/assets', async (request, reply) => {
    // Role first; the site of the new asset is checked by the service.
    const user = authorize(request, 'assets.manage');
    const body = createAssetSchema.parse(request.body);
    const asset = await createAsset({ db, now: request.now, user }, body);
    reply.status(201);
    return asset;
  });

  app.patch('/assets/:id', async (request) => {
    const user = authorize(request, 'assets.manage');
    const { id } = idParamsSchema.parse(request.params);
    const body = updateAssetSchema.parse(request.body);
    return updateAsset({ db, now: request.now, user }, id, body);
  });

  app.post('/assets/:id/archive', async (request) => {
    const user = authorize(request, 'assets.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setAssetArchived({ db, now: request.now, user }, id, true);
  });

  app.post('/assets/:id/restore', async (request) => {
    const user = authorize(request, 'assets.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setAssetArchived({ db, now: request.now, user }, id, false);
  });

  app.post('/assets/:id/status', async (request) => {
    const user = authorize(request, 'assets.manage');
    const { id } = idParamsSchema.parse(request.params);
    const body = assetStatusSchema.parse(request.body);
    return setAssetStatus({ db, now: request.now, user }, id, body);
  });
}
