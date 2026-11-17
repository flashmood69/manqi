// /api/v1/parts, /api/v1/assets/:id/parts and /api/v1/work-orders/:id/parts (PRD INV-01–03;
// DECISIONS B-15, B-61, B-62, B-63). The catalog is global: staff read it, Admins and Managers change it. Stock and asset
// links belong to a site: its staff read them, its Admins and Managers change them (PRD §13
// "Parts catalog, receive, adjust stock"). Each route first checks the action, then the
// service checks the site of the record.

import type { FastifyInstance } from 'fastify';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import { importRequestSchema } from '../../../shared/schemas/import.ts';
import {
  assetPartParamsSchema,
  createPartSchema,
  createStockMovementSchema,
  movementListQuerySchema,
  partListQuerySchema,
  partStockParamsSchema,
  setAssetPartSchema,
  setPartStockSchema,
  stockListQuerySchema,
  updatePartSchema,
  woPartMovementSchema,
} from '../../../shared/schemas/inventory.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { EXPORT_MAX_ROWS, sendExport } from '../../http/export.ts';
import { headerColumns, runImport } from '../../import/framework.ts';
import { IMPORT_BODY_LIMIT } from '../sites/routes.ts';
import { listAssetParts, setAssetPart } from './asset-parts.ts';
import { partsImporter, STOCK_COLUMNS, stockImporter } from './csv.ts';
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
import { listStock } from './stock-list.ts';

export async function inventoryRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/parts', async (request, reply) => {
    const user = authorize(request, 'parts_catalog.view');
    const query = partListQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    if (!query.format) return listParts(ctx, query);
    const { items } = await listParts(ctx, { ...query, limit: EXPORT_MAX_ROWS, offset: 0 });
    // The CSV has exactly the import columns, so an export can be edited and imported again.
    return sendExport(reply, {
      now: request.now,
      name: 'parts',
      context: { db, user, title: 'Parts', query },
      format: query.format,
      items,
      csv: { header: ['code', 'name', 'unit'], row: (p) => [p.code, p.name, p.unit_code] },
    });
  });

  // CSV import of the catalog (PLT-04, B-26, B-65).
  app.post('/parts/import', { bodyLimit: IMPORT_BODY_LIMIT }, async (request) => {
    const user = authorize(request, 'parts_catalog.manage');
    const body = importRequestSchema.parse(request.body);
    const { report } = await runImport({ db, now: request.now, user }, partsImporter, body);
    return report;
  });

  // Every stock row of the user's sites (B-65); its CSV is the stock import's columns.
  app.get('/parts/stock', async (request, reply) => {
    const user = authorize(request, 'parts.view');
    const query = stockListQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    if (!query.format) return listStock(ctx, query, { lowOnly: false });
    const all = { ...query, limit: EXPORT_MAX_ROWS, offset: 0 };
    const { items } = await listStock(ctx, all, { lowOnly: false });
    return sendExport(reply, {
      now: request.now,
      name: 'stock',
      context: { db, user, title: 'Stock', query },
      format: query.format,
      items,
      csv: {
        header: [...STOCK_COLUMNS],
        row: (i) => [i.stock.site_code, i.code, i.stock.reorder_point, i.stock.on_hand],
      },
    });
  });

  // CSV import of stock: Admins any site, Managers rows of their own sites (B-65).
  app.post('/parts/stock/import', { bodyLimit: IMPORT_BODY_LIMIT }, async (request) => {
    const user = authorize(request, 'parts.manage');
    const body = importRequestSchema.parse(request.body);
    const importer = stockImporter(headerColumns(body.csv));
    const { report } = await runImport({ db, now: request.now, user }, importer, body);
    return report;
  });

  // Stock at or below its reorder point in the user's sites (B-64).
  app.get('/parts/low-stock', async (request, reply) => {
    const user = authorize(request, 'parts.view');
    const query = stockListQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    if (!query.format) return listStock(ctx, query, { lowOnly: true });
    const all = { ...query, limit: EXPORT_MAX_ROWS, offset: 0 };
    const { items } = await listStock(ctx, all, { lowOnly: true });
    return sendExport(reply, {
      now: request.now,
      name: 'low-stock',
      context: { db, user, title: 'Low stock', query },
      format: query.format,
      items,
      csv: {
        header: ['site', 'part', 'name', 'unit', 'on_hand', 'reorder_point', 'low_since'],
        row: (i) => [
          i.stock.site_code,
          i.code,
          i.name,
          i.unit_code,
          i.stock.on_hand,
          i.stock.reorder_point,
          i.stock.low_since,
        ],
      },
    });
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
