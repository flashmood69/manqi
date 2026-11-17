// /api/v1/work-orders. Reading: Admins, Managers and Technicians of the WO's site. Creating:
// staff (technicians corrective only, unplanned). Editing, assigning and planning: Admins and
// Managers of the site (PRD §13). Transitions: per B-02, checked by the shared state machine.
// Checklist steps: defined by Admins and Managers; notes, photos, labor and checklist results:
// execution (B-42, B-49, B-50).
// WOs of other sites are reported as not found.

import type { FastifyInstance } from 'fastify';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import {
  addChecklistItemSchema,
  addNoteSchema,
  assigneesQuerySchema,
  attachPhotoSchema,
  checklistItemParamsSchema,
  createWorkOrderSchema,
  logLaborSchema,
  reorderChecklistSchema,
  setChecklistResultSchema,
  transitionWorkOrderSchema,
  updateChecklistItemSchema,
  updateWorkOrderSchema,
  workOrderListQuerySchema,
} from '../../../shared/schemas/work-orders.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { EXPORT_MAX_ROWS, sendExport } from '../../http/export.ts';
import {
  addChecklistItem,
  listChecklist,
  reorderChecklist,
  setChecklistResult,
  updateChecklistItem,
} from './checklist.ts';
import { addNote, attachPhoto, listEvents, logLabor } from './events.ts';
import { listAssignees, listWorkOrders, workOrderCsv } from './list.ts';
import { createWorkOrder, getWorkOrder, transitionWorkOrder, updateWorkOrder } from './service.ts';

export async function workOrdersRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/work-orders', async (request, reply) => {
    const user = authorize(request, 'work_orders.view');
    const query = workOrderListQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    if (!query.format) return listWorkOrders(ctx, query);
    const { items } = await listWorkOrders(ctx, { ...query, limit: EXPORT_MAX_ROWS, offset: 0 });
    return sendExport(reply, {
      now: request.now,
      name: 'work-orders',
      context: { db, user, title: 'Work orders', query },
      format: query.format,
      items,
      csv: await workOrderCsv(db),
    });
  });

  // Static path before /work-orders/:id.
  app.get('/work-orders/assignees', async (request) => {
    const user = authorize(request, 'work_orders.plan');
    const { site_id } = assigneesQuerySchema.parse(request.query);
    return listAssignees({ db, now: request.now, user }, site_id);
  });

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

  app.get('/work-orders/:id/checklist', async (request) => {
    const user = authorize(request, 'work_orders.view');
    const { id } = idParamsSchema.parse(request.params);
    return listChecklist({ db, now: request.now, user }, id);
  });

  app.post('/work-orders/:id/checklist', async (request, reply) => {
    const user = authorize(request, 'work_orders.plan');
    const { id } = idParamsSchema.parse(request.params);
    const body = addChecklistItemSchema.parse(request.body);
    const item = await addChecklistItem({ db, now: request.now, user }, id, body);
    reply.status(201);
    return item;
  });

  app.post('/work-orders/:id/checklist/order', async (request) => {
    const user = authorize(request, 'work_orders.plan');
    const { id } = idParamsSchema.parse(request.params);
    const body = reorderChecklistSchema.parse(request.body);
    return reorderChecklist({ db, now: request.now, user }, id, body);
  });

  app.patch('/work-orders/:id/checklist/:item_id', async (request) => {
    const user = authorize(request, 'work_orders.plan');
    const { id, item_id } = checklistItemParamsSchema.parse(request.params);
    const body = updateChecklistItemSchema.parse(request.body);
    return updateChecklistItem({ db, now: request.now, user }, id, item_id, body);
  });

  app.get('/work-orders/:id/events', async (request) => {
    const user = authorize(request, 'work_orders.view');
    const { id } = idParamsSchema.parse(request.params);
    return listEvents({ db, now: request.now, user }, id);
  });

  app.post('/work-orders/:id/notes', async (request, reply) => {
    // Role first; the assignee rule is checked on the WO by the service.
    const user = authorize(request, 'work_orders.execute');
    const { id } = idParamsSchema.parse(request.params);
    const body = addNoteSchema.parse(request.body);
    const note = await addNote({ db, now: request.now, user }, id, body);
    reply.status(201);
    return note;
  });

  app.post('/work-orders/:id/photos', async (request, reply) => {
    // Role first; the assignee rule and the file are checked by the service (B-49).
    const user = authorize(request, 'work_orders.execute');
    const { id } = idParamsSchema.parse(request.params);
    const body = attachPhotoSchema.parse(request.body);
    const event = await attachPhoto({ db, now: request.now, user }, id, body);
    reply.status(201);
    return event;
  });

  app.post('/work-orders/:id/labor', async (request, reply) => {
    // Role first; the assignee rule is checked on the WO by the service (B-50).
    const user = authorize(request, 'work_orders.execute');
    const { id } = idParamsSchema.parse(request.params);
    const body = logLaborSchema.parse(request.body);
    const event = await logLabor({ db, now: request.now, user }, id, body);
    reply.status(201);
    return event;
  });

  app.post('/work-orders/:id/checklist/:item_id/result', async (request) => {
    const user = authorize(request, 'work_orders.execute');
    const { id, item_id } = checklistItemParamsSchema.parse(request.params);
    const body = setChecklistResultSchema.parse(request.body);
    return setChecklistResult({ db, now: request.now, user }, id, item_id, body);
  });
}
