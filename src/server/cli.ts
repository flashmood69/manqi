// `npm run manqi -- <command>`: administrative commands (create-admin and backup come later).
// Output is plain text for a person at a terminal.

import { ConfigError, loadConfig } from './config.ts';
import { createDb } from './db/connection.ts';
import { migrateToLatest } from './db/migrate.ts';

const USAGE = `Usage: manqi <command>

Commands:
  migrate   Apply pending database migrations
`;

function describeError(err: unknown): string {
  if (err instanceof AggregateError && err.message === '') return describeError(err.errors[0]);
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}

function fail(message: string, exitCode = 1): never {
  process.stderr.write(`${message}\n`);
  process.exit(exitCode);
}

async function migrate(): Promise<void> {
  let config: ReturnType<typeof loadConfig>['config'];
  try {
    config = loadConfig().config;
  } catch (err) {
    if (err instanceof ConfigError) fail(err.message);
    throw err;
  }

  const db = createDb({
    databaseUrl: config.databaseUrl,
    onPoolError: (err) => fail(`Database connection error: ${err.message}`),
  });
  try {
    const applied = await migrateToLatest(db);
    process.stdout.write(
      applied.length > 0
        ? `Applied migrations: ${applied.join(', ')}\n`
        : 'Database schema is up to date.\n',
    );
  } finally {
    await db.destroy();
  }
}

const command = process.argv[2];
try {
  if (command === 'migrate') {
    await migrate();
  } else {
    fail(USAGE.trimEnd(), 2);
  }
} catch (err) {
  fail(`manqi ${command} failed: ${describeError(err)}`);
}
