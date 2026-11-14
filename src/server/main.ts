// Starts ManQI: configuration → database → migrations → (HTTP server, scheduler, MQTT: later
// M1 tasks). Until the Fastify logger exists (app.ts task), messages are plain text lines.

import { ConfigError, loadConfig } from './config.ts';
import { createDb } from './db/connection.ts';
import { migrateToLatest, pendingMigrations } from './db/migrate.ts';

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function describe(err: unknown): string {
  if (err instanceof AggregateError && err.message === '') return describe(err.errors[0]);
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}

async function main(): Promise<void> {
  let loaded: ReturnType<typeof loadConfig>;
  try {
    loaded = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) fail(err.message);
    throw err;
  }
  const { config, warnings } = loaded;
  for (const warning of warnings) process.stdout.write(`Warning: ${warning}\n`);

  const db = createDb({
    databaseUrl: config.databaseUrl,
    onPoolError: (err) => fail(`Database connection error: ${err.message}`),
  });
  try {
    // M14 adds the pre-migration backup here.
    if (config.autoMigrate) {
      const applied = await migrateToLatest(db);
      if (applied.length > 0) {
        process.stdout.write(`Applied migrations: ${applied.join(', ')}\n`);
      }
    } else {
      const pending = await pendingMigrations(db);
      if (pending.length > 0) {
        fail(
          `The database has pending migrations (${pending.join(', ')}) and MANQI_AUTO_MIGRATE is false. Run \`npm run manqi -- migrate\` first.`,
        );
      }
    }
  } finally {
    await db.destroy();
  }
}

try {
  await main();
} catch (err) {
  fail(`Start-up failed: ${describe(err)}`);
}
