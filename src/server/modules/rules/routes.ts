// /api/v1/assets/:id/rules, /api/v1/sensors/:id/rules and /api/v1/rules/:id (PRD IOT-04;
// DECISIONS B-97). Staff of a site read its rules; its Admins and Managers change them (PRD §13
// "Sensors and rules"). Each route first checks the action, then the service checks the site of
// the record; a rule, sensor or asset of another site is reported as not found.

import type { FastifyInstance } from 'fastify';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import {
  assetRuleListQuerySchema,
  createRuleSchema,
  updateRuleSchema,
} from '../../../shared/schemas/rules.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { createRule, listAssetRules, setRuleArchived, updateRule } from './service.ts';

export async function rulesRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/assets/:id/rules', async (request) => {
    const user = authorize(request, 'sensors.view');
    const { id } = idParamsSchema.parse(request.params);
    const query = assetRuleListQuerySchema.parse(request.query);
    return listAssetRules({ db, now: request.now, user }, id, query);
  });

  app.post('/sensors/:id/rules', async (request, reply) => {
    const user = authorize(request, 'sensors.manage');
    const { id } = idParamsSchema.parse(request.params);
    const body = createRuleSchema.parse(request.body);
    const rule = await createRule({ db, now: request.now, user }, id, body);
    reply.status(201);
    return rule;
  });

  app.patch('/rules/:id', async (request) => {
    const user = authorize(request, 'sensors.manage');
    const { id } = idParamsSchema.parse(request.params);
    const body = updateRuleSchema.parse(request.body);
    return updateRule({ db, now: request.now, user }, id, body);
  });

  app.post('/rules/:id/archive', async (request) => {
    const user = authorize(request, 'sensors.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setRuleArchived({ db, now: request.now, user }, id, true);
  });

  app.post('/rules/:id/restore', async (request) => {
    const user = authorize(request, 'sensors.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setRuleArchived({ db, now: request.now, user }, id, false);
  });
}
