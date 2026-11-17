// /api/v1/work-requests. Submitting: every signed-in user of the site. Reading: requesters their
// own requests, staff the requests of their sites. Review (recategorize, convert, reject):
// Admins and Managers of the site (PRD §13, DECISIONS B-02, B-30, B-43). Routing per site and
// category: Admins and Managers of the site (B-44). Records the user may not see are not found.

import type { FastifyInstance } from 'fastify';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import {
  convertRequestSchema,
  createRequestSchema,
  recategorizeRequestSchema,
  rejectRequestSchema,
  requestDefaultsQuerySchema,
  requestListQuerySchema,
  requestNumber,
  routeParamsSchema,
  setRouteSchema,
} from '../../../shared/schemas/requests.ts';
import { woNumber } from '../../../shared/schemas/work-orders.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { codesById, EXPORT_MAX_ROWS, sendExport } from '../../http/export.ts';
import { getSiteRouting, setRoute } from './routing.ts';
import {
  convertRequest,
  createRequest,
  getRequest,
  listRequests,
  recategorizeRequest,
  rejectRequest,
  requestDefaults,
} from './service.ts';

export async function requestsRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/work-requests', async (request, reply) => {
    const user = authorize(request, 'requests.view');
    const query = requestListQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    if (!query.format) return listRequests(ctx, query);
    // Exports are for staff (PRD §13 "Dashboards, reports, exports"), not Requesters (B-74).
    authorize(request, 'dashboard.view');
    const { items } = await listRequests(ctx, { ...query, limit: EXPORT_MAX_ROWS, offset: 0 });
    const sites = await codesById(db, 'sites');
    const categories = await codesById(db, 'lookups');
    return sendExport(reply, {
      now: request.now,
      name: 'work-requests',
      context: { db, user, title: 'Work requests', query },
      format: query.format,
      items,
      csv: {
        header: [
          'number',
          'site',
          'status',
          'created_at',
          'source',
          'requester',
          'contact',
          'asset',
          'category',
          'description',
          'decided_at',
          'reject_reason',
          'work_order',
        ],
        row: (r) => [
          requestNumber(r.number),
          sites.get(r.site_id) ?? r.site_id,
          r.status,
          r.created_at,
          r.source,
          r.requester_name,
          r.reporter_contact,
          r.asset_code,
          r.category_id === null ? null : (categories.get(r.category_id) ?? null),
          r.description,
          r.decided_at,
          r.reject_reason,
          r.work_order_number === null ? null : woNumber(r.work_order_number),
        ],
      },
    });
  });

  // Static path before /work-requests/:id.
  app.get('/work-requests/defaults', async (request) => {
    const user = authorize(request, 'requests.submit');
    const { asset_id } = requestDefaultsQuerySchema.parse(request.query);
    return requestDefaults({ db, now: request.now, user }, asset_id);
  });

  app.get('/work-requests/:id', async (request) => {
    const user = authorize(request, 'requests.view');
    const { id } = idParamsSchema.parse(request.params);
    return getRequest({ db, now: request.now, user }, id);
  });

  app.post('/work-requests', async (request, reply) => {
    // Role first; the site is checked by the service.
    const user = authorize(request, 'requests.submit');
    const body = createRequestSchema.parse(request.body);
    const created = await createRequest({ db, now: request.now, user }, body);
    reply.status(201);
    return created;
  });

  app.patch('/work-requests/:id', async (request) => {
    const user = authorize(request, 'requests.review');
    const { id } = idParamsSchema.parse(request.params);
    const body = recategorizeRequestSchema.parse(request.body);
    return recategorizeRequest({ db, now: request.now, user }, id, body);
  });

  app.post('/work-requests/:id/convert', async (request, reply) => {
    const user = authorize(request, 'requests.review');
    const { id } = idParamsSchema.parse(request.params);
    const body = convertRequestSchema.parse(request.body);
    const result = await convertRequest({ db, now: request.now, user }, id, body);
    reply.status(201);
    return result;
  });

  app.post('/work-requests/:id/reject', async (request) => {
    const user = authorize(request, 'requests.review');
    const { id } = idParamsSchema.parse(request.params);
    const body = rejectRequestSchema.parse(request.body);
    return rejectRequest({ db, now: request.now, user }, id, body);
  });

  app.get('/sites/:id/request-routes', async (request) => {
    const user = authorize(request, 'requests.routing');
    const { id } = idParamsSchema.parse(request.params);
    return getSiteRouting({ db, now: request.now, user }, id);
  });

  app.put('/sites/:id/request-routes/:category_id', async (request) => {
    const user = authorize(request, 'requests.routing');
    const { id, category_id } = routeParamsSchema.parse(request.params);
    const body = setRouteSchema.parse(request.body);
    return setRoute({ db, now: request.now, user }, id, category_id, body);
  });
}
