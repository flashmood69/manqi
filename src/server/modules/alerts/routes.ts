// /api/v1/alerts: the alert log and acknowledging (PRD IOT-06; DECISIONS B-98). Staff of a site
// read and acknowledge its alerts (PRD §13); another site's alert is reported as not found.

import type { FastifyInstance } from 'fastify';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import { alertListQuerySchema } from '../../../shared/schemas/rules.ts';
import { woNumber } from '../../../shared/schemas/work-orders.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { EXPORT_MAX_ROWS, sendExport } from '../../http/export.ts';
import { acknowledgeAlert, listAlerts } from './service.ts';

export async function alertsRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/alerts', async (request, reply) => {
    const user = authorize(request, 'sensors.view');
    const query = alertListQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    if (!query.format) return listAlerts(ctx, query);
    const { items } = await listAlerts(ctx, { ...query, limit: EXPORT_MAX_ROWS, offset: 0 });
    return sendExport(reply, {
      now: request.now,
      name: 'alerts',
      context: { db, user, title: 'Alerts', query },
      format: query.format,
      items,
      csv: {
        header: [
          'site',
          'asset',
          'sensor',
          'rule',
          'value',
          'unit',
          'fired_at',
          'cleared_at',
          'acknowledged_at',
          'acknowledged_by',
          'work_order',
        ],
        row: (a) => [
          a.site_code,
          a.asset_code,
          a.sensor_key,
          a.rule_name,
          a.value,
          a.unit,
          a.fired_at,
          a.cleared_at,
          a.acknowledged_at,
          a.acknowledged_by_name,
          a.wo_number === null ? null : woNumber(a.wo_number),
        ],
      },
    });
  });

  app.post('/alerts/:id/acknowledge', async (request) => {
    const user = authorize(request, 'alerts.acknowledge');
    const { id } = idParamsSchema.parse(request.params);
    return acknowledgeAlert({ db, now: request.now, user }, id);
  });
}
