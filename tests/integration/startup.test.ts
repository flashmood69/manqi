import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { pendingMigrations } from '../../src/server/db/migrate.ts';
import { createFreshDatabase, type FreshDatabase } from '../helpers/testDatabase.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');

type Run = { code: number; stdout: string; stderr: string };

/** Runs a server entry point as a real process, like `npm start` / `npm run manqi`. */
async function run(script: string, args: string[], env: Record<string, string>): Promise<Run> {
  const cleanEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('MANQI_')),
  );
  try {
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      [path.join(ROOT, script), ...args],
      { cwd: ROOT, env: { ...cleanEnv, ...env } },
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
    expect(first).toEqual({ code: 0, stdout: 'Applied migrations: 0001_platform\n', stderr: '' });
    expect(await pendingMigrations(fresh.db)).toEqual([]);

    const second = await run('src/server/cli.ts', ['migrate'], env);
    expect(second).toEqual({ code: 0, stdout: 'Database schema is up to date.\n', stderr: '' });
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

describe('start-up (main.ts)', () => {
  let fresh: FreshDatabase;
  beforeAll(async () => {
    fresh = await createFreshDatabase();
  });
  afterAll(() => fresh.drop());

  test('with MANQI_AUTO_MIGRATE=false and pending migrations, refuses to start', async () => {
    const result = await run('src/server/main.ts', [], {
      MANQI_DATABASE_URL: fresh.url,
      MANQI_PUBLIC_URL: 'http://localhost:3000',
      MANQI_AUTO_MIGRATE: 'false',
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      'The database has pending migrations (0001_platform) and MANQI_AUTO_MIGRATE is false. Run `npm run manqi -- migrate` first.\n',
    );
    expect(await pendingMigrations(fresh.db)).toEqual(['0001_platform']);
  });

  test('migrates automatically by default', async () => {
    const result = await run('src/server/main.ts', [], {
      MANQI_DATABASE_URL: fresh.url,
      MANQI_PUBLIC_URL: 'http://localhost:3000',
    });
    expect(result).toEqual({
      code: 0,
      stdout: 'Applied migrations: 0001_platform\n',
      stderr: '',
    });
    expect(await pendingMigrations(fresh.db)).toEqual([]);
  });

  test('with MANQI_AUTO_MIGRATE=false and an up-to-date database, starts', async () => {
    const result = await run('src/server/main.ts', [], {
      MANQI_DATABASE_URL: fresh.url,
      MANQI_PUBLIC_URL: 'http://localhost:3000',
      MANQI_AUTO_MIGRATE: 'false',
    });
    expect(result).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  test('prints configuration warnings', async () => {
    const result = await run('src/server/main.ts', [], { MANQI_DATABASE_URL: fresh.url });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Warning: MANQI_PUBLIC_URL is not set');
  });

  test('invalid configuration exits with 1 before touching the database', async () => {
    const result = await run('src/server/main.ts', [], {
      MANQI_DATABASE_URL: fresh.url,
      MANQI_PORT: 'abc',
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('MANQI_PORT must be a whole number between 1 and 65535');
  });

  test('an unreachable database exits with 1 and a readable message', async () => {
    const result = await run('src/server/main.ts', [], {
      MANQI_DATABASE_URL: 'postgres://manqi:secret-pw@127.0.0.1:1/manqi',
      MANQI_PUBLIC_URL: 'http://localhost:3000',
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/^Start-up failed: /);
    expect(result.stderr).not.toContain('secret-pw');
  });
});
