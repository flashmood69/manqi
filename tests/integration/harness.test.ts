import { stat } from 'node:fs/promises';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { pendingMigrations } from '../../src/server/db/migrate.ts';
import {
  FACTORY_NOW,
  insertAuditEvent,
  insertFile,
  insertJobState,
  insertSetting,
} from '../factories.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';
import { createTestDb, TEMPLATE_DATABASE } from '../helpers/testDatabase.ts';

let a: TestApp;
let b: TestApp;
beforeAll(async () => {
  [a, b] = await Promise.all([createTestApp(), createTestApp()]);
});
afterAll(async () => {
  await Promise.all([a.close(), b.close()]);
});

async function databaseName(t: TestApp): Promise<string> {
  const { rows } = await sql<{ name: string }>`select current_database() as name`.execute(t.db);
  return rows[0]?.name ?? '';
}

describe('createTestApp', () => {
  test('each test app has its own migrated database copied from the template', async () => {
    const [nameA, nameB] = await Promise.all([databaseName(a), databaseName(b)]);
    expect(nameA).toMatch(/^manqi_test_[0-9a-f]{32}$/);
    expect(nameB).not.toBe(nameA);
    expect(await pendingMigrations(a.db)).toEqual([]);
    expect(await pendingMigrations(b.db)).toEqual([]);
    expect(TEMPLATE_DATABASE).toBe('manqi_test_template');
  });

  test('data written in one test app is invisible to the other', async () => {
    await insertSetting(a.db, { setting_key: 'isolation.check' });
    const inB = await b.db
      .selectFrom('settings')
      .selectAll()
      .where('setting_key', '=', 'isolation.check')
      .execute();
    expect(inB).toEqual([]);
  });

  test('serves requests against its database', async () => {
    const res = await a.app.inject({ method: 'GET', url: '/health/ready' });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('ready');
    expect((await stat(a.dataDir)).isDirectory()).toBe(true);
  });

  test('close() drops the database and removes the data directory', async () => {
    const t = await createTestApp();
    const name = await databaseName(t);
    const { dataDir } = t;
    await t.close();

    const admin = createTestDb();
    try {
      const { rows } = await sql`select 1 from pg_database where datname = ${name}`.execute(admin);
      expect(rows).toEqual([]);
    } finally {
      await admin.destroy();
    }
    await expect(stat(dataDir)).rejects.toThrow();
  });
});

describe('factories', () => {
  test('insert valid rows with defaults', async () => {
    const setting = await insertSetting(a.db);
    expect(setting.setting_value).toBe(true);
    expect(setting.updated_at).toEqual(FACTORY_NOW);

    const job = await insertJobState(a.db);
    expect(job.last_status).toBe('succeeded');

    const event = await insertAuditEvent(a.db);
    expect(event.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(event.actor_type).toBe('system');
    expect(event.details).toEqual({});

    const file = await insertFile(a.db);
    expect(file.storage_path).toBe(`test/${file.id}.jpg`);
    expect(file.owner_id).toBeNull();
  });

  test('take overrides', async () => {
    const file = await insertFile(a.db, { mime_type: 'application/pdf', size_bytes: 42 });
    expect(file).toMatchObject({ mime_type: 'application/pdf', size_bytes: 42 });

    const event = await insertAuditEvent(a.db, {
      actor_type: 'user',
      actor_id: '019a8c7e-0000-7000-8000-0000000000aa',
      details: JSON.stringify({ from: 1, to: 2 }),
    });
    expect(event).toMatchObject({ actor_type: 'user', details: { from: 1, to: 2 } });
  });

  test('generate unique keys, so several rows can be inserted', async () => {
    const [s1, s2] = await Promise.all([insertSetting(a.db), insertSetting(a.db)]);
    expect(s1.setting_key).not.toBe(s2.setting_key);
    const [j1, j2] = await Promise.all([insertJobState(a.db), insertJobState(a.db)]);
    expect(j1.job_name).not.toBe(j2.job_name);
  });
});
