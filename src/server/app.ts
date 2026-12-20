// Builds the Fastify instance used by main.ts and by the integration tests (ARCHITECTURE §4).
// It does not listen; the caller decides (main.ts) or uses app.inject() (tests).

import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import fastifyCookie from '@fastify/cookie';
import fastifyRateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { AppError } from '../shared/errors.ts';
import type { LogLevel } from './config.ts';
import type { Db } from './db/connection.ts';
import { createLocalFileStore } from './files/store.ts';
import { readSessionCookie, registerAuthentication } from './http/auth.ts';
import { registerErrorHandling, sendError, sendNotFound } from './http/errors.ts';
import { type MqttStatus, registerHealthRoutes, type SchedulerStatus } from './http/health.ts';
import { createLiveEventHub } from './http/live-events.ts';
import { isAllowedOrigin, securityHeaders } from './http/security.ts';
import { isPageRequest, registerWebApp } from './http/web.ts';
import { createIngestRuntime, type IngestRuntime } from './ingest/runtime.ts';
import { alertsRoutes } from './modules/alerts/routes.ts';
import { apiKeysRoutes } from './modules/api-keys/routes.ts';
import { assetTypesRoutes } from './modules/asset-types/routes.ts';
import { assetsRoutes } from './modules/assets/routes.ts';
import { auditRoutes } from './modules/audit/routes.ts';
import { authRoutes } from './modules/auth/routes.ts';
import { backupRoutes } from './modules/backup/routes.ts';
import { type BackupDeps, createBackupHealth } from './modules/backup/service.ts';
import { dashboardRoutes } from './modules/dashboard/routes.ts';
import {
  DEFAULT_EVENTS_TIMINGS,
  type EventsTimings,
  eventsRoutes,
} from './modules/events/routes.ts';
import { filesRoutes } from './modules/files/routes.ts';
import { ingestRoutes } from './modules/ingest/routes.ts';
import { inventoryRoutes } from './modules/inventory/routes.ts';
import { lookupsRoutes } from './modules/lookups/routes.ts';
import { notificationsRoutes } from './modules/notifications/routes.ts';
import { pmRoutes } from './modules/pm/routes.ts';
import { portalRoutes } from './modules/portal/routes.ts';
import { pushRoutes } from './modules/push/routes.ts';
import { reportsRoutes } from './modules/reports/routes.ts';
import { requestsRoutes } from './modules/requests/routes.ts';
import { rulesRoutes } from './modules/rules/routes.ts';
import { sensorsRoutes } from './modules/sensors/routes.ts';
import { settingsRoutes } from './modules/settings/routes.ts';
import { setupRoutes } from './modules/setup/routes.ts';
import type { SetupState } from './modules/setup/service.ts';
import { sitesRoutes } from './modules/sites/routes.ts';
import { ssoRoutes } from './modules/sso/routes.ts';
import { OIDC_CALLBACK_PATH } from './modules/sso/service.ts';
import { syncRoutes } from './modules/sync/routes.ts';
import { systemRoutes } from './modules/system/routes.ts';
import { usersRoutes } from './modules/users/routes.ts';
import { workOrdersRoutes } from './modules/workorders/routes.ts';
import type { PushSender } from './push/sender.ts';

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

/**
 * Fastify's request log fields, except that the SSO callback's query (a one-time code and the
 * state) is never logged (ARCHITECTURE §9, DECISIONS B-103).
 */
function serializeRequest(request: FastifyRequest) {
  const url = request.url.startsWith(OIDC_CALLBACK_PATH)
    ? request.url.replace(/\?.*$/, '?[REDACTED]')
    : request.url;
  return {
    method: request.method,
    url,
    host: request.host,
    remoteAddress: request.ip,
    remotePort: request.socket?.remotePort,
  };
}

export type AppOptions = {
  db: Db;
  /** The database of `db`; the real-time hub opens its own LISTEN connection to it. */
  databaseUrl: string;
  dataDir: string;
  /**
   * Database backups (B-100): `/health/ready` reports them as its `backup` check, and the
   * System page's /backups routes manage them. Unset (tests that do not test backups): neither.
   */
  backup?: Omit<BackupDeps, 'db' | 'databaseUrl'>;
  /** The server's time zone (backup time, System page); default the process's own. */
  timeZone?: string;
  /** The built SPA (`npm run build:web` → dist/web). */
  webDir: string;
  /** Reported by /health/ready. */
  scheduler: SchedulerStatus;
  logLevel: LogLevel;
  /** Built-in HTTPS (PEM contents); null when TLS is off or terminated by a reverse proxy. */
  https: { cert: string | Buffer; key: string | Buffer } | null;
  /** The clock; read once per request into `request.now`. Tests pass a fixed one. */
  now: () => Date;
  /** Base URL users open ManQI with (MANQI_PUBLIC_URL): trusted Origin, Secure cookie on https. */
  publicUrl: string;
  /** Base URL printed in QR labels (MANQI_PORTAL_URL, default publicUrl; B-27, B-28). */
  portalUrl: string;
  /** Shown in PDF report headers (MANQI_INSTALLATION_NAME, B-75); default "ManQI". */
  installationName?: string;
  /**
   * Reverse proxies trusted for X-Forwarded-For (MANQI_TRUST_PROXY, B-27): addresses or CIDR
   * ranges; empty trusts none, so request.ip is the connecting address.
   */
  trustProxy: readonly string[];
  /** First-run setup: holds the one-time token while no user exists (set by main.ts). */
  setup: SetupState;
  /**
   * Web Push (B-68): the sender the hub wakes when a notification commits, and whether push is
   * on (MANQI_PUSH_CONTACT). Unset: push off, nothing is sent.
   */
  push?: { sender: PushSender; enabled: boolean };
  /** Heartbeat and session re-check of event streams; tests shorten them. */
  liveEvents?: Partial<EventsTimings>;
  /** Log destination; default stdout. Tests pass a collector. */
  logStream?: { write: (line: string) => void };
  /**
   * Ingestion rate limits and error reports (B-90), shared with the MQTT broker when main.ts
   * passes the same one; default: this app's own.
   */
  ingest?: IngestRuntime;
  /** MQTT readiness (B-91); unset when MQTT is off. main.ts sets it once MQTT starts. */
  mqtt?: MqttStatus;
};

export function buildApp(options: AppOptions): FastifyInstance {
  const tls = options.https;
  const app = Fastify({
    trustProxy: options.trustProxy.length > 0 ? [...options.trustProxy] : false,
    logger: {
      level: options.logLevel,
      redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
      serializers: { req: serializeRequest },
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

  // JSON is the only body type besides uploads: browsers send text/plain cross-site without a
  // CORS preflight, so it must not be parsed (ARCHITECTURE §9, CSRF).
  app.removeContentTypeParser('text/plain');

  // Cookies are parsed on demand (readSessionCookie), so hook order does not depend on when
  // the plugin loads; the plugin still serializes Set-Cookie.
  app.register(fastifyCookie, { hook: false });
  // Opt-in per route (login now; request portal and ingest later).
  app.register(fastifyRateLimit, { global: false });

  const publicOrigin = new URL(options.publicUrl).origin;
  const portalOrigin = new URL(options.portalUrl).origin;
  const cookie = { secure: publicOrigin.startsWith('https:') };
  app.addHook('onRequest', async (request) => {
    if (!request.url.startsWith('/api/')) return;
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return;
    const allowed = isAllowedOrigin({
      origin: request.headers.origin,
      host: request.headers.host,
      publicOrigin,
      portalOrigin,
      path: request.url,
      hasSessionCookie: readSessionCookie(app, request) !== null,
    });
    if (!allowed) throw new AppError('FORBIDDEN', 'Cross-site request refused.');
  });
  registerAuthentication(app, { db: options.db, now: options.now, cookie });

  registerHealthRoutes(app, {
    db: options.db,
    dataDir: options.dataDir,
    scheduler: options.scheduler,
    mqtt: options.mqtt,
    ...(options.backup ? { backup: createBackupHealth(options.db, options.backup) } : {}),
    now: options.now,
  });

  app.register(authRoutes, { prefix: '/api/v1', db: options.db, cookie });
  app.register(ssoRoutes, {
    prefix: '/api/v1',
    db: options.db,
    cookie,
    publicUrl: options.publicUrl,
  });
  app.register(setupRoutes, { prefix: '/api/v1', db: options.db, cookie, setup: options.setup });
  app.register(sitesRoutes, { prefix: '/api/v1', db: options.db });
  app.register(lookupsRoutes, { prefix: '/api/v1', db: options.db });
  app.register(assetTypesRoutes, { prefix: '/api/v1', db: options.db });
  app.register(assetsRoutes, {
    prefix: '/api/v1',
    db: options.db,
    portalUrl: options.portalUrl,
  });
  app.register(usersRoutes, { prefix: '/api/v1', db: options.db });
  app.register(settingsRoutes, { prefix: '/api/v1', db: options.db });
  app.register(auditRoutes, { prefix: '/api/v1', db: options.db });
  // Sensor ingestion (B-90): rate limits and error reports per API key, in memory.
  const ingestRuntime = options.ingest ?? createIngestRuntime();
  app.register(apiKeysRoutes, { prefix: '/api/v1', db: options.db, ingest: ingestRuntime });
  // Uploaded files in MANQI_DATA_DIR/files (DECISIONS A-08, B-47); PDFs embed photos from it.
  const files = createLocalFileStore(path.join(options.dataDir, 'files'));
  const pdf = { installationName: options.installationName ?? 'ManQI', files };
  app.register(workOrdersRoutes, { prefix: '/api/v1', db: options.db, pdf });
  app.register(requestsRoutes, { prefix: '/api/v1', db: options.db });
  app.register(pmRoutes, { prefix: '/api/v1', db: options.db, pdf });
  app.register(inventoryRoutes, { prefix: '/api/v1', db: options.db });
  app.register(sensorsRoutes, { prefix: '/api/v1', db: options.db });
  app.register(rulesRoutes, { prefix: '/api/v1', db: options.db });
  app.register(alertsRoutes, { prefix: '/api/v1', db: options.db });
  app.register(ingestRoutes, { prefix: '/api/v1', db: options.db, runtime: ingestRuntime });
  app.register(dashboardRoutes, { prefix: '/api/v1', db: options.db });
  app.register(reportsRoutes, { prefix: '/api/v1', db: options.db, pdf });
  app.register(notificationsRoutes, { prefix: '/api/v1', db: options.db });
  app.register(syncRoutes, { prefix: '/api/v1', db: options.db });
  app.register(pushRoutes, {
    prefix: '/api/v1',
    db: options.db,
    enabled: options.push?.enabled ?? false,
  });
  // Real-time invalidation (ARCHITECTURE §13, B-66): listens once the app is ready; open
  // streams end before the server closes, or close() would wait for them forever.
  const pushLog = app.log.child({ module: 'push' });
  const hub = createLiveEventHub({
    databaseUrl: options.databaseUrl,
    log: app.log.child({ module: 'live-events' }),
    onChange: (change) => {
      if (change.event.type === 'notification.changed') options.push?.sender.kick(pushLog);
    },
  });
  app.addHook('onReady', () => hub.start());
  app.addHook('preClose', () => hub.close());
  app.addHook('onClose', async () => {
    await options.push?.sender.idle();
  });
  app.register(eventsRoutes, {
    prefix: '/api/v1',
    db: options.db,
    hub,
    now: options.now,
    timings: { ...DEFAULT_EVENTS_TIMINGS, ...options.liveEvents },
  });
  app.register(filesRoutes, { prefix: '/api/v1', db: options.db, files });
  // The System page (M14): status for Admins, and backups when there is a backup directory.
  const timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  app.register(systemRoutes, {
    prefix: '/api/v1',
    db: options.db,
    dataDir: options.dataDir,
    timeZone,
    scheduler: options.scheduler,
    ...(options.mqtt ? { mqtt: options.mqtt } : {}),
  });
  if (options.backup) {
    app.register(backupRoutes, {
      prefix: '/api/v1',
      db: options.db,
      backup: { ...options.backup, databaseUrl: options.databaseUrl, timeZone },
      now: options.now,
    });
  }
  // The request portal: the only API routes that answer without a session (B-27).
  app.register(portalRoutes, {
    prefix: '/api/v1',
    db: options.db,
    publicUrl: options.publicUrl,
    portalUrl: options.portalUrl,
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
