// Every error leaves the server as `{ error: { code, message, details } }` (ARCHITECTURE §8).

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { AppError, type ErrorBody, type ErrorCode } from '../../shared/errors.ts';

function send(
  reply: FastifyReply,
  status: number,
  code: ErrorCode,
  message: string,
  details: Record<string, unknown> = {},
): FastifyReply {
  const body: ErrorBody = { error: { code, message, details } };
  return reply.status(status).send(body);
}

/** Client errors raised by Fastify or its plugins (bad JSON, body too large, rate limit …). */
const CODE_FOR_CLIENT_STATUS: Record<number, ErrorCode> = {
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'VERSION_CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  429: 'RATE_LIMITED',
};

export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((err, request, reply) => {
    if (err instanceof AppError) {
      request.log.info({ code: err.code }, err.message);
      return send(reply, err.status, err.code, err.message, err.details);
    }
    if (err instanceof ZodError) {
      const issues = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
      request.log.info({ code: 'VALIDATION_FAILED', issues }, 'Validation failed');
      return send(reply, 400, 'VALIDATION_FAILED', 'The request is invalid.', { issues });
    }
    const status = (err as { statusCode?: unknown }).statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      const code = CODE_FOR_CLIENT_STATUS[status] ?? 'BAD_REQUEST';
      const message = err instanceof Error ? err.message : 'Bad request';
      request.log.info({ code }, message);
      return send(reply, status, code, message);
    }
    request.log.error({ err }, 'Unhandled error');
    return send(reply, 500, 'INTERNAL_ERROR', 'Internal server error');
  });
}

/** The JSON 404 for unknown API routes and files. */
export function sendNotFound(request: FastifyRequest, reply: FastifyReply): FastifyReply {
  return send(reply, 404, 'NOT_FOUND', `Route ${request.method} ${request.url} not found`);
}

export { send as sendError };
