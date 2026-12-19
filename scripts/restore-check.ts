// `npm run test:restore` (PLT-02, PLT-05; ARCHITECTURE §6.4, §15): exercises the documented
// export and restore on a real instance and fails at the first difference.
//
//   1. A source instance on a new database (`manqi_restore_src`) and data directory: ManQI's
//      own start-up migrates it, the demo plant is loaded, and an invented admin adds a work
//      order with a photo and a stocked part through the API.
//   2. Two exports of it: an automatic backup made by the backup code (custom format, PLT-05)
//      and the full export of PLT-02 (`pg_dump --format=plain --no-owner --no-privileges`),
//      each with a copy of the files directory.
//   3. Each is restored into an empty database (`pg_restore` / `psql`) and a new data directory,
//      then compared with the source: row counts of every table, sequence values, SHA-256 of
//      every file.
//   4. ManQI starts on each restored instance without migrating, and a smoke test signs in,
//      reads the work order, downloads the photo and creates the next work order.
//
// Uses the test PostgreSQL server (MANQI_TEST_DATABASE_URL, default the local compose
// `postgres`) and the PostgreSQL client tools: MANQI_PG_DUMP, with `psql` and `pg_restore`
// next to it, else all three from PATH. Every database and directory it creates is removed
// at the end.

import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cp, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { sql } from 'kysely';
import { createDb, type Db } from '../src/server/db/connection.ts';
import { hashPassword } from '../src/server/modules/auth/service.ts';
import { backupNow } from '../src/server/modules/backup/service.ts';
import { loadDemoPlant } from '../src/server/seed/demo-plant.ts';
import { newId } from '../src/shared/ids.ts';
import { createTestDb, databaseUrl } from '../tests/helpers/testDatabase.ts';

const run = promisify(execFile);
const ROOT = path.resolve(import.meta.dirname, '..');

const SOURCE = 'manqi_restore_src';
const RESTORED = { custom: 'manqi_restore_custom', plain: 'manqi_restore_plain' } as const;
type Format = keyof typeof RESTORED;

/** `pg_dump`, `psql` and `pg_restore`: next to MANQI_PG_DUMP when it is set, else on PATH. */
function clientTool(name: 'pg_dump' | 'psql' | 'pg_restore'): string {
  const pgDump = process.env.MANQI_PG_DUMP;
  if (!pgDump) return name;
  if (name === 'pg_dump') return pgDump;
  return path.join(path.dirname(pgDump), `${name}${path.extname(pgDump)}`);
}

/** The connection for the client tools: the URL without its password, which goes in PGPASSWORD. */
function connection(url: string): { dbname: string; env: NodeJS.ProcessEnv } {
  const u = new URL(url);
  const password = decodeURIComponent(u.password);
  u.password = '';
  return { dbname: u.toString(), env: { ...process.env, PGPASSWORD: password } };
}

function step(message: string): void {
  process.stdout.write(`- ${message}\n`);
}

function fail(message: string): never {
  throw new Error(message);
}

async function recreateDatabase(name: string): Promise<void> {
  const admin = createTestDb();
  try {
    await sql`drop database if exists ${sql.id(name)} with (force)`.execute(admin);
    await sql`create database ${sql.id(name)}`.execute(admin);
  } finally {
    await admin.destroy();
  }
}

async function dropDatabase(name: string): Promise<void> {
  const admin = createTestDb();
  try {
    await sql`drop database if exists ${sql.id(name)} with (force)`.execute(admin);
  } finally {
    await admin.destroy();
  }
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

// --- A running ManQI ----------------------------------------------------------------------

type Instance = { base: string; stop: () => Promise<void> };

/** Starts `src/server/main.ts` on `database` and `dataDir` and waits until it is ready. */
async function startManqi(
  database: string,
  dataDir: string,
  options: { autoMigrate: boolean },
): Promise<Instance> {
  const port = await freePort();
  const base = `http://localhost:${port}`;
  // Fixed settings, so a developer's own MANQI_* variables cannot change the instance.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('MANQI_')),
  );
  const child: ChildProcess = spawn(process.execPath, [path.join(ROOT, 'src/server/main.ts')], {
    cwd: ROOT,
    env: {
      ...env,
      MANQI_DATABASE_URL: databaseUrl(database),
      MANQI_DATA_DIR: dataDir,
      MANQI_PORT: String(port),
      MANQI_PUBLIC_URL: base,
      MANQI_MQTT_MODE: 'off',
      MANQI_AUTO_MIGRATE: String(options.autoMigrate),
      MANQI_LOG_LEVEL: 'warn',
      ...(process.env.MANQI_PG_DUMP ? { MANQI_PG_DUMP: process.env.MANQI_PG_DUMP } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout?.setEncoding('utf8').on('data', (c: string) => {
    output += c;
  });
  child.stderr?.setEncoding('utf8').on('data', (c: string) => {
    output += c;
  });
  const exited = new Promise<void>((resolve) => child.on('exit', () => resolve()));

  const deadline = Date.now() + 60_000;
  for (;;) {
    if (child.exitCode !== null) fail(`ManQI on ${database} stopped during start-up:\n${output}`);
    try {
      const res = await fetch(`${base}/health/ready`);
      if (res.status === 200) break;
    } catch {
      // Not listening yet.
    }
    if (Date.now() > deadline) {
      child.kill();
      fail(`ManQI on ${database} was not ready within 60 s:\n${output}`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return {
    base,
    stop: async () => {
      if (child.exitCode === null) child.kill();
      await exited;
    },
  };
}

type Api = <T>(method: string, url: string, body?: unknown, type?: string) => Promise<T>;

/** Signs in and returns a JSON API client with the session cookie and a same-site Origin. */
async function signIn(base: string, email: string, password: string): Promise<Api> {
  const login = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ email, password }),
  });
  if (login.status !== 200) fail(`Sign-in failed: ${login.status} ${await login.text()}`);
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  return async <T>(method: string, url: string, body?: unknown, type = 'application/json') => {
    const res = await fetch(`${base}/api/v1${url}`, {
      method,
      headers: {
        cookie,
        origin: base,
        ...(body === undefined ? {} : { 'content-type': type }),
      },
      body:
        body === undefined
          ? undefined
          : type === 'application/json'
            ? JSON.stringify(body)
            : new Uint8Array(body as Buffer),
    });
    if (res.status >= 400) fail(`${method} ${url}: ${res.status} ${await res.text()}`);
    const contentType = res.headers.get('content-type') ?? '';
    return (
      contentType.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer())
    ) as T;
  };
}

// --- Source data --------------------------------------------------------------------------

type SourceFacts = {
  wo_id: string;
  wo_number: number;
  title: string;
  photo_id: string;
  /** SHA-256 of the uploaded photo. */
  photo_sha256: string;
};

const ADMIN_EMAIL = 'restore-check@example.test';

async function addAdmin(db: Db, password: string): Promise<void> {
  const now = new Date();
  await db
    .insertInto('users')
    .values({
      id: newId(),
      email: ADMIN_EMAIL,
      name: 'Restore Check',
      role: 'admin',
      password_hash: await hashPassword(password),
      created_at: now,
      updated_at: now,
    })
    .execute();
}

/** A work order with a photo and a stocked part, through the API like a user would. */
async function addWork(api: Api): Promise<SourceFacts> {
  const assets = await api<{ items: { id: string; site_id: string }[] }>('GET', '/assets?limit=1');
  const asset = assets.items[0] ?? fail('The demo plant has no assets');
  const title = 'Restore check: replace the inlet filter';
  const wo = await api<{ id: string; number: number }>('POST', '/work-orders', {
    op_id: newId(),
    site_id: asset.site_id,
    asset_id: asset.id,
    title,
    description: 'Created by the restore check.',
  });

  // A JPEG by its magic bytes; the content is fixed so its checksum is too.
  const photoId = newId();
  const photo = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2048, 7)]);
  await api('PUT', `/files/${photoId}`, photo, 'image/jpeg');
  await api('POST', `/work-orders/${wo.id}/photos`, { op_id: newId(), file_id: photoId });

  const units = await api<{ items: { id: string }[] }>('GET', '/lookups?category=unit');
  const unit = units.items[0] ?? fail('The demo plant has no units');
  const part = await api<{ id: string }>('POST', '/parts', {
    op_id: newId(),
    code: 'RESTORE-FLT',
    name: 'Inlet filter (restore check)',
    unit_id: unit.id,
  });
  await api('PUT', `/parts/${part.id}/stock/${asset.site_id}`, { reorder_point: 2 });
  await api('POST', `/parts/${part.id}/movements`, {
    op_id: newId(),
    site_id: asset.site_id,
    movement_type: 'receive',
    quantity: 12.5,
  });
  return {
    wo_id: wo.id,
    wo_number: wo.number,
    title,
    photo_id: photoId,
    photo_sha256: createHash('sha256').update(photo).digest('hex'),
  };
}

// --- Comparison ---------------------------------------------------------------------------

type Snapshot = { rows: Record<string, number>; sequences: Record<string, number | null> };

async function snapshot(database: string): Promise<Snapshot> {
  const db = createDb({ databaseUrl: databaseUrl(database), onPoolError: () => undefined });
  try {
    const tables = await sql<{ name: string }>`
      select table_name as name from information_schema.tables
      where table_schema = 'public' and table_type = 'BASE TABLE'
      order by table_name`.execute(db);
    const rows: Record<string, number> = {};
    for (const { name } of tables.rows) {
      const count = await sql<{
        n: number;
      }>`select count(*)::int as n from ${sql.id(name)}`.execute(db);
      rows[name] = count.rows[0]?.n ?? 0;
    }
    const seqs = await sql<{ name: string; last_value: number | null }>`
      select sequencename as name, last_value from pg_sequences
      where schemaname = 'public' order by sequencename`.execute(db);
    const sequences = Object.fromEntries(seqs.rows.map((s) => [s.name, s.last_value]));
    return { rows, sequences };
  } finally {
    await db.destroy();
  }
}

/** SHA-256 of every file under `dir`, by path relative to it. */
async function checksums(dir: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    const rel = path.relative(dir, full).split(path.sep).join('/');
    result[rel] = createHash('sha256')
      .update(await readFile(full))
      .digest('hex');
  }
  return result;
}

function compare(
  label: string,
  expected: Record<string, unknown>,
  actual: Record<string, unknown>,
) {
  const keys = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort();
  const diffs = keys.filter((k) => expected[k] !== actual[k]);
  if (diffs.length > 0) {
    fail(
      `${label} differ:\n${diffs.map((k) => `  ${k}: expected ${expected[k]}, got ${actual[k]}`).join('\n')}`,
    );
  }
}

// --- The check ----------------------------------------------------------------------------

/**
 * ManQI backs up a new installation at its first tick (B-101 d): wait for that run to end
 * before stopping, so no `pg_dump` is cut off and nothing changes behind the comparison.
 */
async function waitForBackupRun(database: string): Promise<void> {
  const db = createDb({ databaseUrl: databaseUrl(database), onPoolError: () => undefined });
  try {
    const deadline = Date.now() + 120_000;
    for (;;) {
      const row = await db
        .selectFrom('job_state')
        .select('last_status')
        .where('job_name', '=', 'backup.daily')
        .executeTakeFirst();
      if (row && row.last_status !== 'running') return;
      if (Date.now() > deadline) fail(`The first backup on ${database} did not end within 2 min`);
      await new Promise((r) => setTimeout(r, 250));
    }
  } finally {
    await db.destroy();
  }
}

/** Builds the source instance and returns what the smoke tests look for. */
async function buildSource(sourceDir: string, password: string): Promise<SourceFacts> {
  const manqi = await startManqi(SOURCE, sourceDir, { autoMigrate: true });
  const db = createDb({ databaseUrl: databaseUrl(SOURCE), onPoolError: () => undefined });
  try {
    const seeded = await loadDemoPlant(db, new Date());
    if (!seeded.loaded) fail(`The demo plant did not load: ${seeded.reason}`);
    await addAdmin(db, password);
    const facts = await addWork(await signIn(manqi.base, ADMIN_EMAIL, password));
    await waitForBackupRun(SOURCE);
    return facts;
  } finally {
    await db.destroy();
    await manqi.stop();
  }
}

/** The two exports: an automatic backup (custom format) and the plain SQL full export. */
async function exportSource(work: string): Promise<Record<Format, string>> {
  const db = createDb({ databaseUrl: databaseUrl(SOURCE), onPoolError: () => undefined });
  try {
    const backup = await backupNow(
      {
        db,
        databaseUrl: databaseUrl(SOURCE),
        backupDir: path.join(work, 'backups'),
        pgDump: { file: clientTool('pg_dump'), args: [] },
      },
      () => new Date(),
      { info: () => {}, warn: () => {}, error: () => {} },
    );
    if (backup.status !== 'succeeded') fail(`The backup failed: ${JSON.stringify(backup)}`);
    const plain = path.join(work, 'manqi.sql');
    const src = connection(databaseUrl(SOURCE));
    await run(
      clientTool('pg_dump'),
      [
        '--format=plain',
        '--no-owner',
        '--no-privileges',
        `--file=${plain}`,
        `--dbname=${src.dbname}`,
      ],
      { env: src.env, windowsHide: true },
    );
    return { custom: path.join(work, 'backups', backup.result.file), plain };
  } finally {
    await db.destroy();
  }
}

async function restore(format: Format, dump: string, target: string): Promise<void> {
  const to = connection(databaseUrl(target));
  const options = { env: to.env, windowsHide: true };
  if (format === 'custom') {
    await run(
      clientTool('pg_restore'),
      [
        '--no-owner',
        '--no-privileges',
        '--single-transaction',
        '--exit-on-error',
        `--dbname=${to.dbname}`,
        dump,
      ],
      options,
    );
  } else {
    await run(
      clientTool('psql'),
      [
        '--no-psqlrc',
        '--quiet',
        '--set=ON_ERROR_STOP=1',
        '--single-transaction',
        `--file=${dump}`,
        `--dbname=${to.dbname}`,
      ],
      options,
    );
  }
}

/** Starts ManQI on the restored instance without migrating and uses it like a user. */
async function smokeTest(
  target: string,
  dataDir: string,
  facts: SourceFacts,
  password: string,
): Promise<number> {
  const manqi = await startManqi(target, dataDir, { autoMigrate: false });
  try {
    const api = await signIn(manqi.base, ADMIN_EMAIL, password);
    const wo = await api<{ title: string; number: number; site_id: string }>(
      'GET',
      `/work-orders/${facts.wo_id}`,
    );
    if (wo.title !== facts.title || wo.number !== facts.wo_number) {
      fail(`The restored work order differs: ${JSON.stringify(wo)}`);
    }
    const photo = await api<Buffer>('GET', `/files/${facts.photo_id}`);
    if (createHash('sha256').update(photo).digest('hex') !== facts.photo_sha256) {
      fail('The downloaded photo differs from the original');
    }
    const next = await api<{ number: number }>('POST', '/work-orders', {
      op_id: newId(),
      site_id: wo.site_id,
      title: 'Restore check: after the restore',
    });
    if (next.number !== facts.wo_number + 1) {
      fail(`The next work order got number ${next.number}, expected ${facts.wo_number + 1}`);
    }
    return next.number;
  } finally {
    await manqi.stop();
  }
}

async function main(): Promise<void> {
  const work = await mkdtemp(path.join(os.tmpdir(), 'manqi-restore-'));
  const sourceDir = path.join(work, 'source');
  // Invented admin with a password made for this run; never printed.
  const password = randomBytes(15).toString('base64url');
  const created: string[] = [SOURCE];
  try {
    step(`Source instance on ${SOURCE}`);
    await recreateDatabase(SOURCE);
    const facts = await buildSource(sourceDir, password);
    step(`Demo plant loaded; WO ${facts.wo_number} with a photo and a stocked part added`);

    const dumps = await exportSource(work);
    step('Exported: automatic backup (custom format) and full export (plain SQL)');

    const expected = await snapshot(SOURCE);
    const expectedFiles = await checksums(path.join(sourceDir, 'files'));
    if (!Object.values(expectedFiles).includes(facts.photo_sha256)) {
      fail('The uploaded photo is not in the files directory');
    }

    for (const format of ['custom', 'plain'] as const) {
      const target = RESTORED[format];
      created.push(target);
      await recreateDatabase(target);
      await restore(format, dumps[format], target);
      const targetDir = path.join(work, format);
      await cp(path.join(sourceDir, 'files'), path.join(targetDir, 'files'), { recursive: true });

      const actual = await snapshot(target);
      compare(`Row counts (${format})`, expected.rows, actual.rows);
      compare(`Sequences (${format})`, expected.sequences, actual.sequences);
      compare(
        `File checksums (${format})`,
        expectedFiles,
        await checksums(path.join(targetDir, 'files')),
      );
      step(
        `Restored ${format} into ${target}; these match: tables ${Object.keys(expected.rows).length}, sequences ${Object.keys(expected.sequences).length}, files ${Object.keys(expectedFiles).length}`,
      );

      const next = await smokeTest(target, targetDir, facts, password);
      step(`Smoke test (${format}): signed in, WO and photo read back, next WO is ${next}`);
    }
    process.stdout.write('Restore check passed.\n');
  } finally {
    for (const name of created) await dropDatabase(name);
    await rm(work, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (err) {
  process.stderr.write(
    `Restore check failed: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
}
