import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Migrator } from 'kysely/migration';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import type { Db } from '../../src/server/db/connection.ts';
import { pendingMigrations } from '../../src/server/db/migrate.ts';
import { migrations } from '../../src/server/db/migrations/index.ts';
import { verifyPassword } from '../../src/server/modules/auth/service.ts';
import { insertUser } from '../factories.ts';
import { createFreshDatabase, type FreshDatabase } from '../helpers/testDatabase.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');

/** The environment without the developer's own MANQI_* variables. */
function envWith(vars: Record<string, string>): NodeJS.ProcessEnv {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('MANQI_')),
  );
  return { ...clean, ...vars };
}

type Run = { code: number; stdout: string; stderr: string };

/** Runs a short-lived entry point (`npm run manqi -- …`) as a real process. */
async function run(script: string, args: string[], env: Record<string, string>): Promise<Run> {
  try {
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      [path.join(ROOT, script), ...args],
      { cwd: ROOT, env: envWith(env) },
    );
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code: number; stdout: string; stderr: string };
    return { code: e.code, stdout: e.stdout, stderr: e.stderr };
  }
}

describe('manqi migrate (cli.ts)', () => {
  let fresh: FreshDatabase;
  beforeAll(async () => {
    fresh = await createFreshDatabase();
  });
  afterAll(() => fresh.drop());

  test('applies pending migrations, then reports up to date', async () => {
    const env = { MANQI_DATABASE_URL: fresh.url };
    const first = await run('src/server/cli.ts', ['migrate'], env);
    expect(first).toEqual({
      code: 0,
      stdout:
        'Applied migrations: 0001_platform, 0002_identity, 0003_op_ids, 0004_api_key_op_id, 0005_assets, 0006_work, 0007_site_portal, 0008_wo_photos, 0009_labor_checklist_results, 0010_failure_codes, 0011_parent_wo, 0012_wo_asset_idx, 0013_pm, 0014_inventory, 0015_low_stock, 0016_notifications, 0017_push, 0018_sync_ops, 0019_telemetry, 0020_rollup_pending, 0021_rules, 0022_meter_pm, 0023_backup_notifications, 0024_oidc, 0025_user_locale, 0026_more_locales\n',
      stderr: '',
    });
    expect(await pendingMigrations(fresh.db)).toEqual([]);

    const second = await run('src/server/cli.ts', ['migrate'], env);
    expect(second).toEqual({ code: 0, stdout: 'Database schema is up to date.\n', stderr: '' });
  });

  test('create-admin creates an admin with a printed temporary password', async () => {
    const env = { MANQI_DATABASE_URL: fresh.url, MANQI_PUBLIC_URL: 'https://manqi.example.test' };
    const result = await run(
      'src/server/cli.ts',
      ['create-admin', '--email', 'Root@Example.test', '--name', 'Root Admin'],
      env,
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    const match = /^Temporary password: (\S+)$/m.exec(result.stdout);
    const password = match?.[1] ?? '';
    expect(password.length).toBeGreaterThanOrEqual(12);
    expect(result.stdout).toContain('Created admin root@example.test.');
    expect(result.stdout).toContain('https://manqi.example.test');

    const user = await fresh.db
      .selectFrom('users')
      .selectAll()
      .where('email', '=', 'root@example.test')
      .executeTakeFirstOrThrow();
    expect(user).toMatchObject({ name: 'Root Admin', role: 'admin', is_password_temporary: true });
    expect(await verifyPassword(password, user.password_hash)).toBe(true);
    const audit = await fresh.db
      .selectFrom('audit_events')
      .selectAll()
      .where('entity_id', '=', user.id)
      .executeTakeFirstOrThrow();
    expect(audit).toMatchObject({
      actor_type: 'system',
      action: 'user.create',
      details: { role: 'admin', email: 'root@example.test', via: 'cli' },
    });

    // The same email again is refused; nothing else is created.
    const again = await run(
      'src/server/cli.ts',
      ['create-admin', '--email', 'root@example.test', '--name', 'Other'],
      env,
    );
    expect(again).toMatchObject({ code: 1, stdout: '' });
    expect(again.stderr).toContain('A user with email root@example.test already exists.');
    expect(await fresh.db.selectFrom('users').select('id').execute()).toHaveLength(1);
  });

  test('create-admin validates its arguments', async () => {
    const env = { MANQI_DATABASE_URL: fresh.url };
    for (const args of [
      ['create-admin'],
      ['create-admin', '--email', 'not-an-email', '--name', 'X'],
      ['create-admin', '--email', 'x@example.test'],
      ['create-admin', '--email', 'x@example.test', '--name', 'X', '--role', 'admin'],
    ]) {
      const result = await run('src/server/cli.ts', args, env);
      expect(result.code, args.join(' ')).toBe(2);
      expect(result.stderr).toContain('Usage: manqi create-admin --email <email> --name <name>');
    }
  });

  test('unknown or missing command prints usage and exits with 2', async () => {
    for (const args of [['frobnicate'], []]) {
      const result = await run('src/server/cli.ts', args, { MANQI_DATABASE_URL: fresh.url });
      expect(result.code).toBe(2);
      expect(result.stderr).toContain('Usage: manqi <command>');
      expect(result.stderr).toContain('migrate');
    }
  });

  test('invalid configuration exits with 1 and the config message', async () => {
    const result = await run('src/server/cli.ts', ['migrate'], {});
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('MANQI_DATABASE_URL is required');
  });
});

// ── main.ts: a long-running server ──────────────────────────────

type LogLine = Record<string, unknown> & { level: number; msg: string };

type Server = {
  logs: LogLine[];
  stderr: () => string;
  /** Resolves with the exit code. */
  exited: Promise<number | null>;
  waitForLog: (match: (line: LogLine) => boolean, timeoutMs?: number) => Promise<LogLine>;
  stop: () => Promise<void>;
};

const running: ChildProcess[] = [];

function startServer(env: Record<string, string>): Server {
  const child = spawn(process.execPath, [path.join(ROOT, 'src/server/main.ts')], {
    cwd: ROOT,
    env: envWith(env),
  });
  running.push(child);

  const logs: LogLine[] = [];
  const waiters: Array<() => void> = [];
  let stdoutBuffer = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdoutBuffer += chunk;
    let newline = stdoutBuffer.indexOf('\n');
    while (newline >= 0) {
      const text = stdoutBuffer.slice(0, newline);
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      if (text.trim() !== '') logs.push(JSON.parse(text));
      newline = stdoutBuffer.indexOf('\n');
    }
    for (const wake of waiters.splice(0)) wake();
  });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));

  return {
    logs,
    stderr: () => stderr,
    exited,
    waitForLog: (match, timeoutMs = 15_000) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`log line not seen; logs: ${JSON.stringify(logs)} ${stderr}`)),
          timeoutMs,
        );
        const check = () => {
          const found = logs.find(match);
          if (found) {
            clearTimeout(timer);
            resolve(found);
          } else {
            waiters.push(check);
          }
        };
        check();
        void exited.then(() => {
          // Process ended: give pending stdout one last chance, then fail.
          setTimeout(check, 50);
        });
      }),
    stop: async () => {
      if (child.exitCode === null) child.kill();
      await exited;
    },
  };
}

afterEach(async () => {
  for (const child of running.splice(0)) {
    if (child.exitCode === null) child.kill();
  }
});

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

describe('start-up (main.ts)', () => {
  let fresh: FreshDatabase;
  let dataDir: string;
  beforeAll(async () => {
    fresh = await createFreshDatabase();
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'manqi-startup-test-'));
  });
  afterAll(async () => {
    await fresh.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  async function baseEnv(): Promise<Record<string, string>> {
    return {
      MANQI_DATABASE_URL: fresh.url,
      MANQI_PUBLIC_URL: 'http://localhost:3000',
      MANQI_DATA_DIR: path.join(dataDir, 'data'),
      MANQI_MQTT_MODE: 'off',
      MANQI_PORT: String(await freePort()),
    };
  }

  test('with MANQI_AUTO_MIGRATE=false and pending migrations, refuses to start', async () => {
    const server = startServer({ ...(await baseEnv()), MANQI_AUTO_MIGRATE: 'false' });
    expect(await server.exited).toBe(1);
    const fatal = server.logs.find((l) => l.level === 60);
    expect(fatal?.msg).toBe(
      'The database has pending migrations (0001_platform, 0002_identity, 0003_op_ids, 0004_api_key_op_id, 0005_assets, 0006_work, 0007_site_portal, 0008_wo_photos, 0009_labor_checklist_results, 0010_failure_codes, 0011_parent_wo, 0012_wo_asset_idx, 0013_pm, 0014_inventory, 0015_low_stock, 0016_notifications, 0017_push, 0018_sync_ops, 0019_telemetry, 0020_rollup_pending, 0021_rules, 0022_meter_pm, 0023_backup_notifications, 0024_oidc, 0025_user_locale, 0026_more_locales) and MANQI_AUTO_MIGRATE is false. Run `npm run manqi -- migrate` first.',
    );
    expect(await pendingMigrations(fresh.db)).toEqual([
      '0001_platform',
      '0002_identity',
      '0003_op_ids',
      '0004_api_key_op_id',
      '0005_assets',
      '0006_work',
      '0007_site_portal',
      '0008_wo_photos',
      '0009_labor_checklist_results',
      '0010_failure_codes',
      '0011_parent_wo',
      '0012_wo_asset_idx',
      '0013_pm',
      '0014_inventory',
      '0015_low_stock',
      '0016_notifications',
      '0017_push',
      '0018_sync_ops',
      '0019_telemetry',
      '0020_rollup_pending',
      '0021_rules',
      '0022_meter_pm',
      '0023_backup_notifications',
      '0024_oidc',
      '0025_user_locale',
      '0026_more_locales',
    ]);
  });

  test('migrates by default, creates the data directory and serves /health/ready', async () => {
    const env = await baseEnv();
    const server = startServer(env);
    const migrated = await server.waitForLog((l) => l.msg === 'Applied database migrations');
    expect(migrated.migrations).toEqual([
      '0001_platform',
      '0002_identity',
      '0003_op_ids',
      '0004_api_key_op_id',
      '0005_assets',
      '0006_work',
      '0007_site_portal',
      '0008_wo_photos',
      '0009_labor_checklist_results',
      '0010_failure_codes',
      '0011_parent_wo',
      '0012_wo_asset_idx',
      '0013_pm',
      '0014_inventory',
      '0015_low_stock',
      '0016_notifications',
      '0017_push',
      '0018_sync_ops',
      '0019_telemetry',
      '0020_rollup_pending',
      '0021_rules',
      '0022_meter_pm',
      '0023_backup_notifications',
      '0024_oidc',
      '0025_user_locale',
      '0026_more_locales',
    ]);
    // No users yet: the one-time setup token is printed, with the address to use it at.
    const setup = await server.waitForLog((l) => l.msg.startsWith('First-run setup'));
    expect(setup.level).toBe(40);
    expect(setup.msg).toMatch(
      /^First-run setup: open http:\/\/localhost:3000\/setup and enter the setup token [A-Za-z0-9_-]{24}$/,
    );
    await server.waitForLog((l) => l.msg.startsWith('Server listening'));

    const res = await fetch(`http://127.0.0.1:${env.MANQI_PORT}/health/ready`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: 'ready',
      checks: { scheduler: { status: 'ok' } },
    });
    expect(await pendingMigrations(fresh.db)).toEqual([]);

    // The QR label secret exists from the first start (B-28) and is never logged.
    const secret = await fresh.db
      .selectFrom('settings')
      .select('setting_value')
      .where('setting_key', '=', 'qr.secret')
      .executeTakeFirstOrThrow();
    expect(Buffer.from(secret.setting_value as string, 'base64')).toHaveLength(32);
    expect(
      server.logs.some((l) => JSON.stringify(l).includes(secret.setting_value as string)),
    ).toBe(false);

    // The scheduler started and ran its first job.
    await expect
      .poll(async () => {
        const row = await fresh.db
          .selectFrom('job_state')
          .select('last_status')
          .where('job_name', '=', 'pm.generate')
          .executeTakeFirst();
        return row?.last_status;
      })
      .toBe('succeeded');
    await server.stop();
  });

  test('with MANQI_AUTO_MIGRATE=false and an up-to-date database, starts', async () => {
    const env: Record<string, string> = { ...(await baseEnv()), MANQI_AUTO_MIGRATE: 'false' };
    const server = startServer(env);
    await server.waitForLog((l) => l.msg.startsWith('Server listening'));
    const res = await fetch(`http://127.0.0.1:${env.MANQI_PORT}/health`);
    expect(res.status).toBe(200);
    expect(server.logs.some((l) => l.msg === 'Applied database migrations')).toBe(false);
    await server.stop();
  });

  test('once a user exists, no setup token is printed', async () => {
    await insertUser(fresh.db, { role: 'admin' });
    const server = startServer(await baseEnv());
    await server.waitForLog((l) => l.msg.startsWith('Server listening'));
    expect(server.logs.some((l) => l.msg.startsWith('First-run setup'))).toBe(false);
    await server.stop();
  });

  test('logs configuration warnings', async () => {
    const env = await baseEnv();
    const server = startServer({ ...env, MANQI_PUBLIC_URL: '' });
    const warning = await server.waitForLog((l) => l.level === 40);
    expect(warning.msg).toMatch(/^MANQI_PUBLIC_URL is not set; using http:\/\/localhost:\d+\./);
    await server.waitForLog((l) => l.msg.startsWith('Server listening'));
    await server.stop();
  });

  test('invalid configuration exits with 1 and a plain-text message', async () => {
    const server = startServer({ ...(await baseEnv()), MANQI_PORT: 'abc' });
    expect(await server.exited).toBe(1);
    expect(server.stderr()).toContain('MANQI_PORT must be a whole number between 1 and 65535');
  });

  test('an unreachable database exits with 1 and does not log the password', async () => {
    const server = startServer({
      ...(await baseEnv()),
      MANQI_DATABASE_URL: 'postgres://manqi:secret-pw@127.0.0.1:1/manqi',
    });
    expect(await server.exited).toBe(1);
    const fatal = server.logs.find((l) => l.level === 60);
    expect(fatal?.msg).toBe('Start-up failed');
    expect(JSON.stringify(server.logs) + server.stderr()).not.toContain('secret-pw');
  });
});

/** Applies the migrations up to and including `last`, as an older release would have. */
async function migrateTo(db: Db, last: string): Promise<void> {
  const migrator = new Migrator({ db, provider: { getMigrations: async () => migrations } });
  const { error } = await migrator.migrateTo(last);
  if (error) throw error;
}

const MISSING_PG_DUMP = path.join(os.tmpdir(), 'no-such-dir', 'pg_dump-missing.exe');

describe('manqi backup (cli.ts)', () => {
  let fresh: FreshDatabase;
  let backupDir: string;
  beforeAll(async () => {
    fresh = await createFreshDatabase();
    backupDir = await mkdtemp(path.join(os.tmpdir(), 'manqi-cli-backups-'));
    await migrateTo(fresh.db, '0022_meter_pm');
  });
  afterAll(async () => {
    await fresh.drop();
    await rm(backupDir, { recursive: true, force: true });
  });

  test('saves a backup, also before `manqi migrate`', async () => {
    const result = await run('src/server/cli.ts', ['backup'], {
      MANQI_DATABASE_URL: fresh.url,
      MANQI_BACKUP_DIR: backupDir,
      ...(process.env.MANQI_PG_DUMP ? { MANQI_PG_DUMP: process.env.MANQI_PG_DUMP } : {}),
    });
    expect(result.code).toBe(0);
    const files = await readdir(backupDir);
    expect(files).toHaveLength(1);
    expect(result.stdout).toMatch(/^Saved .+ \(\d+ bytes\)\.\n$/);
    expect(result.stdout).toContain(path.join(backupDir, files[0] as string));
    expect(result.stderr).toBe('');
  });

  test('exits non-zero with the reason when the backup fails', async () => {
    const result = await run('src/server/cli.ts', ['backup'], {
      MANQI_DATABASE_URL: fresh.url,
      MANQI_BACKUP_DIR: backupDir,
      MANQI_PG_DUMP: MISSING_PG_DUMP,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/^Backup failed: pg_dump not found or not working: /);
    expect(await readdir(backupDir)).toHaveLength(1);
  });
});

describe('pre-migration backup at start-up (main.ts, B-101)', () => {
  let fresh: FreshDatabase;
  let dataDir: string;
  beforeAll(async () => {
    fresh = await createFreshDatabase();
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'manqi-premigration-test-'));
    // A database of the previous release: every migration but the newest applied.
    await migrateTo(fresh.db, '0025_user_locale');
  });
  afterAll(async () => {
    await fresh.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  async function env(extra: Record<string, string> = {}): Promise<Record<string, string>> {
    return {
      MANQI_DATABASE_URL: fresh.url,
      MANQI_PUBLIC_URL: 'http://localhost:3000',
      MANQI_DATA_DIR: path.join(dataDir, 'data'),
      MANQI_MQTT_MODE: 'off',
      MANQI_PORT: String(await freePort()),
      ...extra,
    };
  }

  test('a backup that cannot be taken stops start-up before migrating', async () => {
    const server = startServer(await env({ MANQI_PG_DUMP: MISSING_PG_DUMP }));
    expect(await server.exited).toBe(1);
    const fatal = server.logs.find((l) => l.level === 60);
    expect(fatal?.msg).toMatch(
      /^The backup before the database migrations failed: pg_dump not found or not working: .+ Fix the cause, or set MANQI_AUTO_MIGRATE=false and run `npm run manqi -- migrate` deliberately\.$/,
    );
    expect(await pendingMigrations(fresh.db)).toEqual(['0026_more_locales']);
  });

  test('the backup is saved, then the migrations run', async () => {
    const server = startServer(
      await env(process.env.MANQI_PG_DUMP ? { MANQI_PG_DUMP: process.env.MANQI_PG_DUMP } : {}),
    );
    const saved = await server.waitForLog(
      (l) => l.msg === 'Saved the backup before the database migrations',
    );
    const migrated = await server.waitForLog((l) => l.msg === 'Applied database migrations');
    expect(migrated.migrations).toEqual(['0026_more_locales']);
    expect(server.logs.indexOf(saved)).toBeLessThan(server.logs.indexOf(migrated));
    expect(await readdir(path.join(dataDir, 'data', 'backups'))).toContain(saved.file);
    await server.waitForLog((l) => l.msg.startsWith('Server listening'));
    await server.stop();
  });
});
