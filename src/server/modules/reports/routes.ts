// /api/v1/reports/* (PRD RPT-02–04, AST-05; DECISIONS B-18, B-71, B-73). Reports are for Admins
// and Managers of the site (`reports.view`); the workload report also lets a technician see
// their own row (`workload.view`, PRD §13 "own workload"). Read-only.

import type { FastifyInstance } from 'fastify';
import {
  assetHistoryReportQuerySchema,
  backlogQuerySchema,
  mttrQuerySchema,
  pmTrendQuerySchema,
  workloadQuerySchema,
} from '../../../shared/schemas/reports.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { getAssetHistoryReport } from './asset-history.ts';
import { getBacklog } from './backlog.ts';
import { getMttr } from './mttr.ts';
import { getPmTrend } from './pm-trend.ts';
import { getWorkload } from './workload.ts';

export async function reportsRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/reports/pm-compliance-trend', async (request) => {
    const user = authorize(request, 'reports.view');
    const query = pmTrendQuerySchema.parse(request.query);
    return getPmTrend({ db, now: request.now, user }, query);
  });

  app.get('/reports/mttr', async (request) => {
    const user = authorize(request, 'reports.view');
    const query = mttrQuerySchema.parse(request.query);
    return getMttr({ db, now: request.now, user }, query);
  });

  app.get('/reports/workload', async (request) => {
    // Technicians pass too; the service limits them to their own row.
    const user = authorize(request, 'workload.view');
    const query = workloadQuerySchema.parse(request.query);
    return getWorkload({ db, now: request.now, user }, query);
  });

  app.get('/reports/backlog', async (request) => {
    const user = authorize(request, 'reports.view');
    const query = backlogQuerySchema.parse(request.query);
    return getBacklog({ db, now: request.now, user }, query);
  });

  app.get('/reports/asset-history', async (request) => {
    const user = authorize(request, 'reports.view');
    const query = assetHistoryReportQuerySchema.parse(request.query);
    return getAssetHistoryReport({ db, now: request.now, user }, query);
  });
}
