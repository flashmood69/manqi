// /api/v1/work-orders. Reading: Admins, Managers and Technicians of the WO's site. Creating:
// staff (technicians corrective only, unplanned). Editing, assigning and planning: Admins and
// Managers of the site (PRD §13). Transitions: per B-02, checked by the shared state machine.
// WOs of other sites are reported as not found.

import type { FastifyInstance } from 'fastify';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import {
  createWorkOrderSchema,
  transitionWorkOrderSchema,
  updateWorkOrderSchema,
} from '../../../shared/schemas/work-orders.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { createWorkOrder, getWorkOrder, transitionWorkOrder, updateWorkOrder } from './service.ts';

export async function workOrdersRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/work-orders/:id', async (request) => {
    const user = authorize(request, 'work_orders.view');
    const { id } = idParamsSchema.parse(request.params);
    return getWorkOrder({ db, now: request.now, user }, id);
  });

  app.post('/work-orders', async (request, reply) => {
    // Role first; site, kind and planning fields are checked by the service.
    const user = authorize(request, 'work_orders.create');
    const body = createWorkOrderSchema.parse(request.body);
    const wo = await createWorkOrder({ db, now: request.now, user }, body);
    reply.status(201);
    return wo;
  });

  app.patch('/work-orders/:id', async (request) => {
    const user = authorize(request, 'work_orders.plan');
    const { id } = idParamsSchema.parse(request.params);
    const body = updateWorkOrderSchema.parse(request.body);
    return updateWorkOrder({ db, now: request.now, user }, id, body);
  });

  app.post('/work-orders/:id/transition', async (request) => {
    // Role first (staff); who may do which transition on this WO is checked by the service.
    const user = authorize(request, 'work_orders.view');
    const { id } = idParamsSchema.parse(request.params);
    const body = transitionWorkOrderSchema.parse(request.body);
    return transitionWorkOrder({ db, now: request.now, user }, id, body);
  });
}
