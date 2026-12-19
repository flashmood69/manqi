// /api/v1/system/status: the *System* section of the System page (M14). Admins only
// (`settings.manage`).

import type { FastifyInstance } from 'fastify';
import { authorize } from '../../http/authorize.ts';
import { type SystemDeps, systemStatus } from './service.ts';

export async function systemRoutes(app: FastifyInstance, options: SystemDeps): Promise<void> {
  app.get('/system/status', async (request) => {
    authorize(request, 'settings.manage');
    return systemStatus(options);
  });
}
