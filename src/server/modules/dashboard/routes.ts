// /api/v1/dashboard (PRD RPT-01, DECISIONS B-72): the operations dashboard of the user's sites.
// Staff of the site (PRD §13: technicians get the site dashboard too); Requesters have none.

import type { FastifyInstance } from 'fastify';
import { dashboardQuerySchema } from '../../../shared/schemas/dashboard.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { getDashboard } from './service.ts';

export async function dashboardRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/dashboard', async (request) => {
    const user = authorize(request, 'dashboard.view');
    const query = dashboardQuerySchema.parse(request.query);
    return getDashboard({ db, now: request.now, user }, query);
  });
}
