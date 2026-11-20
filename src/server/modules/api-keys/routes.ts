// /api/v1/api-keys: Admin only (PRD §13). The secret appears in the create response only.

import type { FastifyInstance } from 'fastify';
import { AppError } from '../../../shared/errors.ts';
import { apiKeyListQuerySchema, createApiKeySchema } from '../../../shared/schemas/api-keys.ts';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { codesById, sendExport } from '../../http/export.ts';
import type { IngestRuntime } from '../../ingest/runtime.ts';
import { createApiKey, listApiKeys, revokeApiKey } from './service.ts';

export async function apiKeysRoutes(
  app: FastifyInstance,
  options: { db: Db; ingest: IngestRuntime },
): Promise<void> {
  const { db } = options;

  app.get('/api-keys', async (request, reply) => {
    const user = authorize(request, 'api_keys.manage');
    const query = apiKeyListQuerySchema.parse(request.query);
    const list = await listApiKeys({ db, now: request.now, user }, query);
    if (!query.format) return list;
    const sites = await codesById(db, 'sites');
    // Never the key itself: only its public prefix (B-25, B-74).
    return sendExport(reply, {
      now: request.now,
      name: 'api-keys',
      context: { db, user, title: 'API keys', query },
      format: query.format,
      items: list.items,
      csv: {
        header: [
          'name',
          'prefix',
          'sites',
          'created_by',
          'created_at',
          'last_used_at',
          'revoked_at',
        ],
        row: (k) => [
          k.name,
          k.prefix,
          k.site_ids.map((id) => sites.get(id) ?? id).join(' '),
          k.created_by_name,
          k.created_at,
          k.last_used_at,
          k.revoked_at,
        ],
      },
    });
  });

  app.post('/api-keys', async (request, reply) => {
    const user = authorize(request, 'api_keys.manage');
    const body = createApiKeySchema.parse(request.body);
    const created = await createApiKey({ db, now: request.now, user }, body);
    // The response carries a credential: never cache it.
    reply.status(201).header('cache-control', 'no-store');
    return created;
  });

  app.post('/api-keys/:id/revoke', async (request) => {
    const user = authorize(request, 'api_keys.manage');
    const { id } = idParamsSchema.parse(request.params);
    return revokeApiKey({ db, now: request.now, user }, id);
  });

  // The key's ingestion error report since the server started (contracts/iot.md §5, B-90).
  // Revoked keys too: their last rejections explain why a device stopped.
  app.get('/api-keys/:id/ingest-report', async (request) => {
    authorize(request, 'api_keys.manage');
    const { id } = idParamsSchema.parse(request.params);
    const key = await db
      .selectFrom('api_keys')
      .select('id')
      .where('id', '=', id)
      .executeTakeFirst();
    if (!key) throw new AppError('NOT_FOUND', 'API key not found.', { id });
    return options.ingest.report(id);
  });
}
