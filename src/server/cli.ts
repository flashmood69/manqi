// `npm run manqi -- <command>`: administrative commands. `npm run seed` is `manqi seed`.
// Output is plain text for a person at a terminal.

import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { AppError } from '../shared/errors.ts';
import { emailSchema } from '../shared/schemas/auth.ts';
import { personNameSchema } from '../shared/schemas/setup.ts';
import { type Config, ConfigError, loadConfig } from './config.ts';
import { createDb, type Db } from './db/connection.ts';
import { migrateToLatest, pendingMigrations } from './db/migrate.ts';
import { hashPassword } from './modules/auth/service.ts';
import { backupNow } from './modules/backup/service.ts';
import { createUser } from './modules/users/service.ts';
import { loadDemoActivity } from './seed/demo-activity.ts';
import { loadDemoPlant } from './seed/demo-plant.ts';

const USAGE = `Usage: manqi <command>

Commands:
  migrate        Apply pending database migrations
  create-admin   Create an administrator with a temporary password
                 (first admin, or recovery when no admin can sign in)
  seed           Load the invented demo plant (only into an installation without assets)
                 --with-activity: also demo users of every role (one shared password,
                 printed once), work orders, requests, PM, parts, sensors and rules
  backup         Back up the database now (pg_dump into MANQI_BACKUP_DIR, then retention)
`;

const CREATE_ADMIN_USAGE = 'Usage: manqi create-admin --email <email> --name <name>';

function describeError(err: unknown): string {
  if (err instanceof AggregateError && err.message === '') return describeError(err.errors[0]);
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}

function fail(message: string, exitCode = 1): never {
  process.stderr.write(`${message}\n`);
  process.exit(exitCode);
}

function readConfig(): Config {
  try {
    return loadConfig().config;
  } catch (err) {
    if (err instanceof ConfigError) fail(err.message);
    throw err;
  }
}

function openDb(config: Config): Db {
  return createDb({
    databaseUrl: config.databaseUrl,
    onPoolError: (err) => fail(`Database connection error: ${err.message}`),
  });
}

async function migrate(): Promise<void> {
  const db = openDb(readConfig());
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

const createAdminArgs = z.object({ email: emailSchema, name: personNameSchema });

/**
 * Creates an admin with a generated temporary password, printed once; the admin must change it
 * at first sign-in. Works whether or not users exist (recovery, IAM-04). No password is ever
 * typed on the command line, so none ends up in shell history.
 */
async function createAdmin(args: string[]): Promise<void> {
  let parsed: z.infer<typeof createAdminArgs>;
  try {
    const { values } = parseArgs({
      args,
      options: { email: { type: 'string' }, name: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    });
    parsed = createAdminArgs.parse(values);
  } catch (err) {
    const reason =
      err instanceof z.ZodError
        ? err.issues.map((i) => `--${i.path.join('.')} ${i.message}`).join('; ')
        : describeError(err);
    fail(`${reason}\n${CREATE_ADMIN_USAGE}`, 2);
  }

  const config = readConfig();
  const db = openDb(config);
  try {
    const pending = await pendingMigrations(db);
    if (pending.length > 0) {
      fail('The database has pending migrations. Run `npm run manqi -- migrate` first.');
    }
    // 20 URL-safe characters (15 random bytes), above the 12-character minimum.
    const password = randomBytes(15).toString('base64url');
    const passwordHash = await hashPassword(password);
    // The CLI's own clock: there is no request; services still receive it as a value.
    const now = new Date();
    await db.transaction().execute((trx) =>
      createUser(
        trx,
        { now, actor: { type: 'system' } },
        {
          email: parsed.email,
          name: parsed.name,
          role: 'admin',
          password_hash: passwordHash,
          is_password_temporary: true,
        },
        { via: 'cli' },
      ),
    );
    process.stdout.write(
      [
        `Created admin ${parsed.email}.`,
        `Temporary password: ${password}`,
        `Sign in at ${config.publicUrl}; the password must be changed at first sign-in.`,
        '',
      ].join('\n'),
    );
  } catch (err) {
    if (err instanceof AppError && err.code === 'EMAIL_TAKEN') fail(err.message);
    throw err;
  } finally {
    await db.destroy();
  }
}

/**
 * Loads the demo plant (DECISIONS B-37); does nothing when the installation has assets. With
 * `--with-activity`, then the demo users and activity (B-113), which need the demo plant.
 */
async function seed(args: string[]): Promise<void> {
  let withActivity = false;
  try {
    const { values } = parseArgs({
      args,
      options: { 'with-activity': { type: 'boolean' } },
      strict: true,
      allowPositionals: false,
    });
    withActivity = values['with-activity'] === true;
  } catch (err) {
    fail(`${describeError(err)}\nUsage: manqi seed [--with-activity]`, 2);
  }
  const config = readConfig();
  const db = openDb(config);
  try {
    if ((await pendingMigrations(db)).length > 0) {
      fail('The database has pending migrations. Run `npm run manqi -- migrate` first.');
    }
    // The CLI's own clock, passed on as a value.
    const result = await loadDemoPlant(db, new Date());
    process.stdout.write(
      result.loaded
        ? `Loaded the demo plant: ${result.sites} sites, ${result.lookups} lookups, ${result.asset_types} asset types, ${result.assets} assets.\n`
        : `Nothing loaded: ${result.reason}. The demo plant only loads into an installation without assets.\n`,
    );
    if (!withActivity) return;
    const activity = await loadDemoActivity(db, new Date());
    if (!activity.loaded) {
      fail(`No demo activity loaded: ${activity.reason}.`);
    }
    const width = Math.max(...activity.accounts.map((a) => a.email.length));
    process.stdout.write(
      [
        `Loaded the demo activity: ${activity.work_orders} work orders, ${activity.requests} requests, ${activity.pm_schedules} PM schedules, ${activity.parts} parts, ${activity.sensors} sensors.`,
        '',
        'Demo accounts (all with the same password):',
        ...activity.accounts.map(
          (a) =>
            `  ${a.email.padEnd(width)}  ${a.role.padEnd(10)}  ${a.sites.length > 0 ? a.sites.join(', ') : 'all sites'}`,
        ),
        `Password: ${activity.password}`,
        `Sign in at ${config.publicUrl}. Keep the password: it is not shown again.`,
        '',
      ].join('\n'),
    );
  } finally {
    await db.destroy();
  }
}

/**
 * A backup now, with the same checks, retention and `job_state` record as the daily job
 * (B-100 point 3). Exits non-zero when it is skipped or fails; the admins are notified too.
 * The log lines of the job are not printed: the outcome below says the same.
 */
async function backup(): Promise<void> {
  const config = readConfig();
  const db = openDb(config);
  try {
    // Works with pending migrations too: back up first, then `manqi migrate` (B-101 a).
    const quiet = () => {};
    const outcome = await backupNow(
      {
        db,
        databaseUrl: config.databaseUrl,
        backupDir: config.backupDir,
        pgDump: { file: config.pgDump, args: [] },
      },
      // The CLI's own clock, passed on as a value.
      () => new Date(),
      { info: quiet, warn: quiet, error: quiet },
    );
    if (outcome.status === 'running') {
      fail('A backup is already running. Try again when it has finished.');
    }
    if (outcome.status === 'failed') fail(`Backup failed: ${outcome.error}`);
    const { file, size_bytes, deleted } = outcome.result;
    process.stdout.write(`Saved ${path.join(config.backupDir, file)} (${size_bytes} bytes).\n`);
    if (deleted.length > 0) process.stdout.write(`Removed older backups: ${deleted.join(', ')}\n`);
  } finally {
    await db.destroy();
  }
}

const command = process.argv[2];
try {
  if (command === 'migrate') {
    await migrate();
  } else if (command === 'create-admin') {
    await createAdmin(process.argv.slice(3));
  } else if (command === 'seed') {
    await seed(process.argv.slice(3));
  } else if (command === 'backup') {
    await backup();
  } else {
    fail(USAGE.trimEnd(), 2);
  }
} catch (err) {
  fail(`manqi ${command} failed: ${describeError(err)}`);
}
