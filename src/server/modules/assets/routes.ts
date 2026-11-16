// /api/v1/assets. Reading: every role, within their sites (requesters get code and name only).
// Changes: Admins, and Managers of the asset's site (PRD §13, DECISIONS B-33). Assets of other
// sites are reported as not found.

import type { FastifyInstance } from 'fastify';
import { parseCsv } from '../../../shared/csv.ts';
import { can } from '../../../shared/domain/permissions.ts';
import { AppError } from '../../../shared/errors.ts';
import type { AssetListItem } from '../../../shared/schemas/assets.ts';
import {
  assetHistoryQuerySchema,
  assetLabelQuerySchema,
  assetListQuerySchema,
  assetResolveQuerySchema,
  assetStatusSchema,
  createAssetSchema,
  updateAssetSchema,
} from '../../../shared/schemas/assets.ts';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import { importRequestSchema } from '../../../shared/schemas/import.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { EXPORT_MAX_ROWS, fileStamp, sendExport } from '../../http/export.ts';
import { runImport } from '../../import/framework.ts';
import { IMPORT_BODY_LIMIT } from '../sites/routes.ts';
import { assetCsv, assetsImporter, customFieldColumns } from './csv.ts';
import { assetHistory } from './history.ts';
import { assetLabelSheet, assetQrSvg, resolveAssetCode } from './labels.ts';
import {
  createAsset,
  getAsset,
  listAssets,
  setAssetArchived,
  setAssetStatus,
  updateAsset,
} from './service.ts';

/**
 * The file's column names (lower-case). The import needs them because a left-out column keeps
 * stored values while an empty cell clears them; a file that does not parse has none (the
 * framework reports why).
 */
function headerColumns(csv: string): Set<string> {
  try {
    const [header = []] = parseCsv(csv);
    return new Set(header.map((h) => h.trim().toLowerCase()));
  } catch {
    return new Set();
  }
}

export async function assetsRoutes(
  app: FastifyInstance,
  options: { db: Db; portalUrl: string },
): Promise<void> {
  const { db, portalUrl } = options;

  // What a scanned label /a/<CODE> opens (B-29). Static paths win over /assets/:id.
  app.get('/assets/resolve', async (request) => {
    const user = authorize(request, 'assets.view_basic');
    const { code } = assetResolveQuerySchema.parse(request.query);
    return resolveAssetCode({ db, user }, code);
  });

  // Printing labels: Admins and Managers of the asset's site (PRD §13, B-36).
  app.get('/assets/labels.pdf', async (request, reply) => {
    const user = authorize(request, 'assets.manage');
    const query = assetLabelQuerySchema.parse(request.query);
    const pdf = await assetLabelSheet({ db, now: request.now, portalUrl, user }, query);
    reply
      .header('content-type', 'application/pdf')
      .header(
        'content-disposition',
        `attachment; filename="asset-labels-${fileStamp(request.now)}.pdf"`,
      );
    return pdf;
  });

  app.get('/assets/:id/qr.svg', async (request, reply) => {
    const user = authorize(request, 'assets.manage');
    const { id } = idParamsSchema.parse(request.params);
    const svg = await assetQrSvg({ db, now: request.now, portalUrl, user }, id);
    // The image depends on the label secret: never cache it in shared caches.
    reply
      .header('content-type', 'image/svg+xml; charset=utf-8')
      .header('cache-control', 'private, no-cache');
    return svg;
  });

  app.get('/assets', async (request, reply) => {
    const user = authorize(request, 'assets.view_basic');
    const query = assetListQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    if (!query.format) return listAssets(ctx, query);
    // Exports carry full records: staff only (requesters see code and name, B-33, B-37).
    if (!can(user, 'assets.view')) {
      throw new AppError('FORBIDDEN', 'You are not allowed to do this.', { action: 'assets.view' });
    }
    const { items } = await listAssets(ctx, { ...query, limit: EXPORT_MAX_ROWS, offset: 0 });
    const staffItems = items as AssetListItem[];
    const csv = await assetCsv(db, staffItems);
    return sendExport(reply, {
      now: request.now,
      name: 'assets',
      format: query.format,
      items: staffItems,
      csv,
    });
  });

  // CSV import (PLT-04, B-26, B-37): Admins any site, Managers rows of their own sites.
  app.post('/assets/import', { bodyLimit: IMPORT_BODY_LIMIT }, async (request) => {
    const user = authorize(request, 'assets.manage');
    const body = importRequestSchema.parse(request.body);
    const importer = assetsImporter({
      cfColumns: await customFieldColumns(db),
      present: headerColumns(body.csv),
    });
    const { report } = await runImport({ db, now: request.now, user }, importer, body);
    return report;
  });

  app.get('/assets/:id', async (request) => {
    const user = authorize(request, 'assets.view_basic');
    const { id } = idParamsSchema.parse(request.params);
    return getAsset({ db, now: request.now, user }, id);
  });

  // Maintenance history (AST-05, B-54): staff of the asset's site; requesters see no history.
  app.get('/assets/:id/history', async (request) => {
    const user = authorize(request, 'assets.view');
    const { id } = idParamsSchema.parse(request.params);
    const query = assetHistoryQuerySchema.parse(request.query);
    return assetHistory({ db, now: request.now, user }, id, query);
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
