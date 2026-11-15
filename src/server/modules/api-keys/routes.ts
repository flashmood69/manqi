// /api/v1/api-keys: Admin only (PRD §13). The secret appears in the create response only.

import type { FastifyInstance } from 'fastify';
import { apiKeyListQuerySchema, createApiKeySchema } from '../../../shared/schemas/api-keys.ts';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { createApiKey, listApiKeys, revokeApiKey } from './service.ts';

export async function apiKeysRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/api-keys', async (request) => {
    const user = authorize(request, 'api_keys.manage');
    const query = apiKeyListQuerySchema.parse(request.query);
    return listApiKeys({ db, now: request.now, user }, query);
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
}
