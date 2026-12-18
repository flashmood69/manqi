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
  woNumber,
  workOrderListQuerySchema,
} from '../../../shared/schemas/work-orders.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { codesById, EXPORT_MAX_ROWS, exportMeta, sendExport } from '../../http/export.ts';
import { renderPdf } from '../../pdf/engine.ts';
import { PDF_MAX_ROWS, type PdfOptions, sendPdf } from '../../pdf/layout.ts';
import { workOrderListDocument } from '../../pdf/reports.ts';
import { workOrderDocument } from '../../pdf/work-order.ts';
import { listWoAlerts } from './alerts.ts';
import {
  addChecklistItem,
  listChecklist,
  reorderChecklist,
  setChecklistResult,
  updateChecklistItem,
} from './checklist.ts';
import { addNote, attachPhoto, listEvents, logLabor } from './events.ts';
import { listAssignees, listWorkOrders, workOrderCsv } from './list.ts';
import { workOrderPdfData } from './report-pdf.ts';
import { createWorkOrder, getWorkOrder, transitionWorkOrder, updateWorkOrder } from './service.ts';

export async function workOrdersRoutes(
  app: FastifyInstance,
  options: { db: Db; pdf: PdfOptions },
): Promise<void> {
  const { db, pdf } = options;

  app.get('/work-orders', async (request, reply) => {
    const user = authorize(request, 'work_orders.view');
    const query = workOrderListQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    if (!query.format) return listWorkOrders(ctx, query);
    if (query.format === 'pdf') {
      const list = await listWorkOrders(ctx, { ...query, limit: PDF_MAX_ROWS, offset: 0 });
      const meta = await exportMeta({ db, user, now: request.now, title: 'Work orders', query });
      const document = workOrderListDocument({
        installationName: pdf.installationName,
        meta,
        items: list.items,
        total: list.total,
        siteCodes: await codesById(db, 'sites'),
      });
      return sendPdf(reply, request.now, 'work-orders', await renderPdf(document));
    }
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

  // The work order on paper (B-16, B-75): fields, checklist, labor, parts, timeline, photos.
  app.get('/work-orders/:id/report.pdf', async (request, reply) => {
    const user = authorize(request, 'work_orders.view');
    const { id } = idParamsSchema.parse(request.params);
    const ctx = { db, now: request.now, user };
    const wo = await getWorkOrder(ctx, id);
    const data = await workOrderPdfData(ctx, pdf.files, wo);
    const meta = await exportMeta({
      db,
      user,
      now: request.now,
      title: `Work order ${woNumber(wo.number)}`,
      query: { site_id: wo.site_id },
    });
    const render = (d: typeof data) =>
      renderPdf(workOrderDocument({ installationName: pdf.installationName, meta, data: d }));
    let bytes: Buffer;
    try {
      bytes = await render(data);
    } catch (error) {
      // Uploads are checked by their first bytes only (B-47): a damaged image must not cost the
      // whole report. Without photos it renders; they are counted as not shown (B-75).
      if (data.photos.length === 0) throw error;
      request.log.warn({ wo_id: wo.id }, 'Work-order PDF rendered without its photos');
      bytes = await render({
        ...data,
        photos: [],
        photosNotShown: data.photosNotShown + data.photos.length,
      });
    }
    return sendPdf(reply, request.now, `work-order-${wo.number}`, bytes);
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

  app.get('/work-orders/:id/alerts', async (request) => {
    const user = authorize(request, 'work_orders.view');
    const { id } = idParamsSchema.parse(request.params);
    return listWoAlerts({ db, now: request.now, user }, id);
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
