// GET /api/v1/audit-events: Admin (all) and Manager (own sites), PRD §13. Read-only.

import type { FastifyInstance } from 'fastify';
import { auditQuerySchema } from '../../../shared/schemas/audit.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { exportAuditEventsCsv, exportAuditEventsJson, listAuditEvents } from './service.ts';

export async function auditRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/audit-events', async (request, reply) => {
    const user = authorize(request, 'audit.view');
    const query = auditQuerySchema.parse(request.query);
    if (query.format === 'json') {
      const stamp = request.now.toISOString().slice(0, 19).replace(/[-:]/g, '');
      reply
        .header('content-type', 'application/json; charset=utf-8')
        .header('content-disposition', `attachment; filename="audit-events-${stamp}Z.json"`);
      return JSON.stringify(await exportAuditEventsJson({ db, user }, query), null, 2);
    }
    if (query.format === 'csv') {
      const stamp = request.now.toISOString().slice(0, 19).replace(/[-:]/g, '');
      reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="audit-events-${stamp}Z.csv"`);
      return exportAuditEventsCsv({ db, user }, query);
    }
    return listAuditEvents({ db, user }, query);
  });
}
