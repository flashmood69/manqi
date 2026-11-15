// /api/v1/public/*: the request portal for reporters without an account (DECISIONS B-05,
// B-27, B-28, B-45). These are the only API routes that answer without a session; a reverse
// proxy may publish exactly this prefix. Every route is rate limited per client address
// (behind a proxy, MANQI_TRUST_PROXY makes that the reporter's address).

import type { FastifyInstance } from 'fastify';
import { AppError } from '../../../shared/errors.ts';
import {
  labelParamsSchema,
  labelQuerySchema,
  portalAssetSearchSchema,
  portalRequestSchema,
  statusTokenParamsSchema,
} from '../../../shared/schemas/portal.ts';
import type { Db } from '../../db/connection.ts';
import {
  createPortalRequest,
  portalForm,
  portalRequestStatus,
  resolveLabel,
  searchPortalAssets,
} from './service.ts';

const HOUR = 60 * 60 * 1000;

/** Rate limits per client address: reports per B-05, lookups generous but bounded. */
export const PORTAL_RATE_LIMITS = {
  submit: { max: 5, timeWindow: HOUR },
  search: { max: 60, timeWindow: HOUR },
  read: { max: 120, timeWindow: HOUR },
} as const;

function limit(kind: keyof typeof PORTAL_RATE_LIMITS) {
  return {
    config: {
      rateLimit: {
        ...PORTAL_RATE_LIMITS[kind],
        errorResponseBuilder: () =>
          new AppError('RATE_LIMITED', 'Too many requests from this address. Try again later.'),
      },
    },
  };
}

export async function portalRoutes(
  app: FastifyInstance,
  options: { db: Db; publicUrl: string; portalUrl: string },
): Promise<void> {
  const { db, publicUrl, portalUrl } = options;
  const ctx = (now: Date) => ({ db, now, publicUrl, portalUrl });

  app.get('/public/form', limit('read'), async (request) => portalForm(ctx(request.now)));

  app.get('/public/labels/:code', limit('read'), async (request) => {
    const { code } = labelParamsSchema.parse(request.params);
    const { k } = labelQuerySchema.parse(request.query);
    return resolveLabel(ctx(request.now), code, k);
  });

  app.post('/public/assets/search', limit('search'), async (request) => {
    const body = portalAssetSearchSchema.parse(request.body);
    return searchPortalAssets(ctx(request.now), body);
  });

  app.post('/public/requests', limit('submit'), async (request, reply) => {
    const body = portalRequestSchema.parse(request.body);
    const created = await createPortalRequest(ctx(request.now), body);
    reply.status(201);
    return created;
  });

  app.get('/public/requests/:token', limit('read'), async (request) => {
    const { token } = statusTokenParamsSchema.parse(request.params);
    return portalRequestStatus(ctx(request.now), token);
  });
}
