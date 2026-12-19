// Starts ManQI: configuration → HTTP app (logger) → pre-migration backup → database
// migrations → listen → MQTT
// (embedded broker or external client, DECISIONS B-91) → scheduler. Logs are JSON lines on
// stdout; only an invalid
// configuration (before the logger exists) is reported as plain text on stderr.

import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.ts';
import { ConfigError, loadConfig } from './config.ts';
import { createDb } from './db/connection.ts';
import { appliedMigrations, migrateToLatest, pendingMigrations } from './db/migrate.ts';
import { createIngestRuntime } from './ingest/runtime.ts';
import { backupJob } from './jobs/backup.ts';
import { JOBS } from './jobs/index.ts';
import { createScheduler } from './jobs/scheduler.ts';
import { type BackupDeps, preMigrationBackup } from './modules/backup/service.ts';
import { createSetupState, hasUsers, newSetupToken } from './modules/setup/service.ts';
import { startBroker } from './mqtt/broker.ts';
import { startExternal } from './mqtt/external.ts';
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
  // Database backups (B-100): the daily job, the pre-migration backup and the readiness check.
  const backup: BackupDeps = {
    db,
    databaseUrl: config.databaseUrl,
    backupDir: config.backupDir,
    pgDump: { file: config.pgDump, args: [] },
  };
  // The backup time is the server's wall clock (B-100 point 1).
  const serverTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // The one place that reads the real clock for the scheduler; jobs get it as ctx.now.
  const scheduler = createScheduler({
    db,
    jobs: [...JOBS, pushJob(push), backupJob(backup, serverTimeZone)],
    now: () => new Date(),
  });
  // Rate limits and error reports per API key, shared by REST and MQTT ingestion (B-90, B-91).
  const ingest = createIngestRuntime();
  // Not ready until MQTT has started (below); MQTT off: no check.
  const mqttStatus = { ok: () => false };
  // Opened after migrations if the database has no users yet.
  const setup = createSetupState();
  const server = buildApp({
    db,
    databaseUrl: config.databaseUrl,
    dataDir: config.dataDir,
    backup,
    timeZone: serverTimeZone,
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
    ingest,
    ...(config.mqtt.mode === 'off' ? {} : { mqtt: mqttStatus }),
  });
  app = server;
  for (const warning of warnings) server.log.warn(warning);

  if (config.autoMigrate) {
    // A backup before changing the schema (B-101 a–c); when it cannot be taken, start-up stops.
    if ((await pendingMigrations(db)).length > 0) {
      let saved: Awaited<ReturnType<typeof preMigrationBackup>>;
      try {
        saved = await preMigrationBackup(backup, new Date(), (await appliedMigrations(db)).length);
      } catch (err) {
        server.log.fatal(
          { err },
          `The backup before the database migrations failed: ${err instanceof Error ? err.message : String(err)}. Fix the cause, or set MANQI_AUTO_MIGRATE=false and run \`npm run manqi -- migrate\` deliberately.`,
        );
        process.exit(1);
      }
      if (saved.status === 'saved') {
        server.log.info(
          { file: saved.result.file, size_bytes: saved.result.size_bytes },
          'Saved the backup before the database migrations',
        );
      } else if (saved.reason === 'backups_off') {
        server.log.info('No backup before the database migrations: automatic backups are off.');
      }
    }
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

  let stopMqtt = async (): Promise<void> => {};
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      server.log.info({ signal }, 'Shutting down');
      void scheduler
        .stop()
        .then(() => stopMqtt())
        .then(() => server.close())
        .then(() => db.destroy())
        .then(() => process.exit(0));
    });
  }

  await server.listen({ port: config.port, host: '0.0.0.0' });

  const mqttLog = server.log.child({ module: 'mqtt' });
  const mqttDeps = { db, now: () => new Date(), runtime: ingest, prefix: config.mqtt.topicPrefix };
  if (config.mqtt.mode === 'embedded') {
    // With TLS certificates the broker listens with TLS only: API keys are MQTT passwords.
    const broker = await startBroker({
      ...mqttDeps,
      port: tls ? config.mqtt.tlsPort : config.mqtt.port,
      tls,
      log: mqttLog,
    });
    mqttStatus.ok = broker.listening;
    stopMqtt = broker.close;
  } else if (config.mqtt.mode === 'external') {
    const external = startExternal({
      ...mqttDeps,
      url: config.mqtt.url as string,
      username: config.mqtt.username,
      password: config.mqtt.password,
      log: mqttLog,
    });
    mqttStatus.ok = external.connected;
    stopMqtt = external.close;
  } else {
    mqttLog.info('MQTT is off (MANQI_MQTT_MODE=off); REST ingestion still works.');
  }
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
