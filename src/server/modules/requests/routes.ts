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
  routeParamsSchema,
  setRouteSchema,
} from '../../../shared/schemas/requests.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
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

  app.get('/work-requests', async (request) => {
    const user = authorize(request, 'requests.view');
    const query = requestListQuerySchema.parse(request.query);
    return listRequests({ db, now: request.now, user }, query);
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
