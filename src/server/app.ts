// Builds the Fastify instance used by main.ts and by the integration tests (ARCHITECTURE §4).
// It does not listen; the caller decides (main.ts) or uses app.inject() (tests).

import http from 'node:http';
import https from 'node:https';
import Fastify, { type FastifyInstance } from 'fastify';
import type { LogLevel } from './config.ts';
import type { Db } from './db/connection.ts';
import { registerErrorHandling, sendError, sendNotFound } from './http/errors.ts';
import { registerHealthRoutes, type SchedulerStatus } from './http/health.ts';
import { securityHeaders } from './http/security.ts';
import { isPageRequest, registerWebApp } from './http/web.ts';

/**
 * Log fields that may hold credentials (ARCHITECTURE §9: logs never contain passwords,
 * session ids or API keys). Fastify's request serializer logs no headers; these paths also
 * catch objects that code logs explicitly.
 */
const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  'headers.authorization',
  'headers.cookie',
  'headers["set-cookie"]',
  'password',
  '*.password',
  'secret',
  '*.secret',
  'token',
  '*.token',
  'api_key',
  '*.api_key',
];

export type AppOptions = {
  db: Db;
  dataDir: string;
  /** The built SPA (`npm run build:web` → dist/web). */
  webDir: string;
  /** Reported by /health/ready. */
  scheduler: SchedulerStatus;
  logLevel: LogLevel;
  /** Built-in HTTPS (PEM contents); null when TLS is off or terminated by a reverse proxy. */
  https: { cert: string | Buffer; key: string | Buffer } | null;
  /** Log destination; default stdout. Tests pass a collector. */
  logStream?: { write: (line: string) => void };
};

export function buildApp(options: AppOptions): FastifyInstance {
  const tls = options.https;
  const app = Fastify({
    logger: {
      level: options.logLevel,
      redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
      ...(options.logStream ? { stream: options.logStream } : {}),
    },
    // One code path for HTTP and HTTPS; Fastify's types only know http.Server here.
    serverFactory: (handler) =>
      tls
        ? (https.createServer(tls, handler) as unknown as http.Server)
        : http.createServer(handler),
  });

  const headers = securityHeaders({ hsts: tls !== null });
  app.addHook('onRequest', async (_request, reply) => {
    reply.headers(headers);
  });

  registerErrorHandling(app);
  registerHealthRoutes(app, {
    db: options.db,
    dataDir: options.dataDir,
    scheduler: options.scheduler,
  });

  const web = registerWebApp(app, options.webDir);
  app.setNotFoundHandler((request, reply) => {
    if (!isPageRequest(request)) return sendNotFound(request, reply);
    if (web.built) return web.sendIndex(reply);
    return sendError(
      reply,
      404,
      'NOT_FOUND',
      'The web app is not built. Run `npm run build:web`, or use `npm run dev` during development.',
    );
  });
  return app;
}
