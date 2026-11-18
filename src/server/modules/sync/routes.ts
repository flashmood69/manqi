// /api/v1/sync (ARCHITECTURE §10, DECISIONS A-13, B-06, B-81): the offline technician module.
// `sync.use` (Admins, Managers, Technicians: those who execute work) opens both routes; every
// pushed op is checked again by the service it calls, against the server state at push time.

import type { FastifyInstance } from 'fastify';
import { syncPushSchema } from '../../../shared/schemas/sync.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { pullWorkPackage } from './pull.ts';
import { pushOps } from './push.ts';

export async function syncRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/sync/pull', async (request, reply) => {
    const user = authorize(request, 'sync.use');
    reply.header('cache-control', 'no-store');
    return pullWorkPackage({ db, now: request.now, user });
  });

  app.post('/sync/push', async (request) => {
    const user = authorize(request, 'sync.use');
    const body = syncPushSchema.parse(request.body);
    return pushOps({ db, now: request.now, user }, body.ops, (fields, message) =>
      request.log.error(fields, message),
    );
  });
}
