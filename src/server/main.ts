// Starts ManQI: configuration → HTTP app (logger) → database migrations → listen → scheduler.
// MQTT is added by a later task. Logs are JSON lines on stdout; only an invalid
// configuration (before the logger exists) is reported as plain text on stderr.

import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.ts';
import { ConfigError, loadConfig } from './config.ts';
import { createDb } from './db/connection.ts';
import { migrateToLatest, pendingMigrations } from './db/migrate.ts';
import { JOBS } from './jobs/index.ts';
import { createScheduler } from './jobs/scheduler.ts';
import { createSetupState, hasUsers, newSetupToken } from './modules/setup/service.ts';
import { createPushSender, pushJob } from './push/sender.ts';
import { vapidKeys } from './push/vapid.ts';
import { qrSecret } from './qr/secret.ts';

/** Built by `npm run build:web`; part of the install, not of the data directory. */
const WEB_DIR = path.resolve(import.meta.dirname, '../../dist/web');

function failPlain(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

let app: FastifyInstance | undefined;

async function main(): Promise<void> {
  let loaded: ReturnType<typeof loadConfig>;
  try {
    loaded = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) failPlain(err.message);
    throw err;
  }
  const { config, warnings } = loaded;

  const tls = config.tls
    ? { cert: await readFile(config.tls.certFile), key: await readFile(config.tls.keyFile) }
    : null;

  const db = createDb({
    databaseUrl: config.databaseUrl,
    onPoolError: (err) => app?.log.error({ err }, 'Idle database connection failed'),
  });
  // Web Push (B-68): woken by the real-time hub, and the notifications.push job as a fallback.
  const push = createPushSender({ db, contact: config.pushContact, now: () => new Date() });
  // The one place that reads the real clock for the scheduler; jobs get it as ctx.now.
  const scheduler = createScheduler({ db, jobs: [...JOBS, pushJob(push)], now: () => new Date() });
  // Opened after migrations if the database has no users yet.
  const setup = createSetupState();
  const server = buildApp({
    db,
    databaseUrl: config.databaseUrl,
    dataDir: config.dataDir,
    webDir: WEB_DIR,
    scheduler,
    logLevel: config.logLevel,
    https: tls,
    // The one place that reads the real clock for requests; services get it as ctx.now.
    now: () => new Date(),
    publicUrl: config.publicUrl,
    portalUrl: config.portalUrl,
    installationName: config.installationName,
    trustProxy: config.trustProxy,
    setup,
    push: { sender: push, enabled: config.pushContact !== null },
  });
  app = server;
  for (const warning of warnings) server.log.warn(warning);

  // M14 adds the pre-migration backup here.
  if (config.autoMigrate) {
    const applied = await migrateToLatest(db);
    if (applied.length > 0) server.log.info({ migrations: applied }, 'Applied database migrations');
  } else {
    const pending = await pendingMigrations(db);
    if (pending.length > 0) {
      server.log.fatal(
        `The database has pending migrations (${pending.join(', ')}) and MANQI_AUTO_MIGRATE is false. Run \`npm run manqi -- migrate\` first.`,
      );
      process.exit(1);
    }
  }

  // The QR label secret and the VAPID keys are created at first start (DECISIONS B-28, B-68).
  await qrSecret(db, new Date());
  await vapidKeys(db, new Date());
  if (config.pushContact === null) {
    server.log.info(
      'Web Push is off: set MANQI_PUSH_CONTACT (or an https MANQI_PUBLIC_URL). In-app notifications still work.',
    );
  }

  if (!(await hasUsers(db))) {
    setup.token = newSetupToken();
    // The one secret ManQI logs on purpose (ARCHITECTURE §9): useless once the first admin exists.
    server.log.warn(
      `First-run setup: open ${config.publicUrl}/setup and enter the setup token ${setup.token}`,
    );
  }

  await mkdir(config.dataDir, { recursive: true });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      server.log.info({ signal }, 'Shutting down');
      void scheduler
        .stop()
        .then(() => server.close())
        .then(() => db.destroy())
        .then(() => process.exit(0));
    });
  }

  await server.listen({ port: config.port, host: '0.0.0.0' });
  scheduler.start(server.log.child({ module: 'scheduler' }));
}

try {
  await main();
} catch (err) {
  if (app) {
    app.log.fatal({ err }, 'Start-up failed');
    process.exit(1);
  }
  failPlain(`Start-up failed: ${err instanceof Error ? err.message : String(err)}`);
}
