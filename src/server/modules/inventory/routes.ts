// /api/v1/parts and /api/v1/assets/:id/parts (PRD INV-01, INV-02; DECISIONS B-15, B-61,
// B-62). The catalog is global: staff read it, Admins and Managers change it. Stock and asset
// links belong to a site: its staff read them, its Admins and Managers change them (PRD §13
// "Parts catalog, receive, adjust stock"). Each route first checks the action, then the
// service checks the site of the record.

import type { FastifyInstance } from 'fastify';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import {
  assetPartParamsSchema,
  createPartSchema,
  partListQuerySchema,
  partStockParamsSchema,
  setAssetPartSchema,
  setPartStockSchema,
  updatePartSchema,
} from '../../../shared/schemas/inventory.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { listAssetParts, setAssetPart } from './asset-parts.ts';
import {
  createPart,
  getPart,
  listParts,
  setPartArchived,
  setPartStock,
  updatePart,
} from './parts.ts';

export async function inventoryRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/parts', async (request) => {
    const user = authorize(request, 'parts_catalog.view');
    const query = partListQuerySchema.parse(request.query);
    return listParts({ db, now: request.now, user }, query);
  });

  app.get('/parts/:id', async (request) => {
    const user = authorize(request, 'parts_catalog.view');
    const { id } = idParamsSchema.parse(request.params);
    return getPart({ db, now: request.now, user }, id);
  });

  app.post('/parts', async (request, reply) => {
    const user = authorize(request, 'parts_catalog.manage');
    const body = createPartSchema.parse(request.body);
    const part = await createPart({ db, now: request.now, user }, body);
    reply.status(201);
    return part;
  });

  app.patch('/parts/:id', async (request) => {
    const user = authorize(request, 'parts_catalog.manage');
    const { id } = idParamsSchema.parse(request.params);
    const body = updatePartSchema.parse(request.body);
    return updatePart({ db, now: request.now, user }, id, body);
  });

  app.post('/parts/:id/archive', async (request) => {
    const user = authorize(request, 'parts_catalog.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setPartArchived({ db, now: request.now, user }, id, true);
  });

  app.post('/parts/:id/restore', async (request) => {
    const user = authorize(request, 'parts_catalog.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setPartArchived({ db, now: request.now, user }, id, false);
  });

  app.put('/parts/:id/stock/:site_id', async (request) => {
    const user = authorize(request, 'parts.manage');
    const { id, site_id } = partStockParamsSchema.parse(request.params);
    const body = setPartStockSchema.parse(request.body);
    return setPartStock({ db, now: request.now, user }, id, site_id, body);
  });

  app.get('/assets/:id/parts', async (request) => {
    const user = authorize(request, 'parts.view');
    const { id } = idParamsSchema.parse(request.params);
    return listAssetParts({ db, now: request.now, user }, id);
  });

  app.put('/assets/:id/parts/:part_id', async (request) => {
    const user = authorize(request, 'parts.manage');
    const { id, part_id } = assetPartParamsSchema.parse(request.params);
    const body = setAssetPartSchema.parse(request.body);
    return setAssetPart({ db, now: request.now, user }, id, part_id, body);
  });
}
