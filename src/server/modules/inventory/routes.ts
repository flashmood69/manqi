// /api/v1/parts, /api/v1/assets/:id/parts and /api/v1/work-orders/:id/parts (PRD INV-01–03;
// DECISIONS B-15, B-61, B-62, B-63). The catalog is global: staff read it, Admins and Managers change it. Stock and asset
// links belong to a site: its staff read them, its Admins and Managers change them (PRD §13
// "Parts catalog, receive, adjust stock"). Each route first checks the action, then the
// service checks the site of the record.

import type { FastifyInstance } from 'fastify';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import {
  assetPartParamsSchema,
  createPartSchema,
  createStockMovementSchema,
  lowStockQuerySchema,
  movementListQuerySchema,
  partListQuerySchema,
  partStockParamsSchema,
  setAssetPartSchema,
  setPartStockSchema,
  updatePartSchema,
  woPartMovementSchema,
} from '../../../shared/schemas/inventory.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { listAssetParts, setAssetPart } from './asset-parts.ts';
import { listLowStock } from './low-stock.ts';
import {
  createStockMovement,
  listPartMovements,
  listWoPartMovements,
  recordWoPartMovement,
} from './movements.ts';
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

  // Stock at or below its reorder point in the user's sites (B-64).
  app.get('/parts/low-stock', async (request) => {
    const user = authorize(request, 'parts.view');
    const query = lowStockQuerySchema.parse(request.query);
    return listLowStock({ db, now: request.now, user }, query);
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

  // Stock movements (B-63): receive and adjust in a site; consume and return on a WO.
  app.get('/parts/:id/movements', async (request) => {
    const user = authorize(request, 'parts.view');
    const { id } = idParamsSchema.parse(request.params);
    const query = movementListQuerySchema.parse(request.query);
    return listPartMovements({ db, now: request.now, user }, id, query);
  });

  app.post('/parts/:id/movements', async (request, reply) => {
    const user = authorize(request, 'parts.manage');
    const { id } = idParamsSchema.parse(request.params);
    const body = createStockMovementSchema.parse(request.body);
    const result = await createStockMovement({ db, now: request.now, user }, id, body);
    reply.status(201);
    return result;
  });

  app.get('/work-orders/:id/parts', async (request) => {
    const user = authorize(request, 'work_orders.view');
    const { id } = idParamsSchema.parse(request.params);
    return listWoPartMovements({ db, now: request.now, user }, id);
  });

  app.post('/work-orders/:id/parts', async (request, reply) => {
    const user = authorize(request, 'work_orders.execute');
    const { id } = idParamsSchema.parse(request.params);
    const body = woPartMovementSchema.parse(request.body);
    const result = await recordWoPartMovement({ db, now: request.now, user }, id, body);
    reply.status(201);
    return result;
  });
}
