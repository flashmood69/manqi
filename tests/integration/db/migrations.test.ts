import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { isCheckViolation, isUniqueViolation } from '../../../src/server/db/errors.ts';
import { migrateToLatest, pendingMigrations } from '../../../src/server/db/migrate.ts';
import { createFreshDatabase, type FreshDatabase } from '../../helpers/testDatabase.ts';

let fresh: FreshDatabase;
beforeAll(async () => {
  fresh = await createFreshDatabase();
});
afterAll(() => fresh.drop());

const SHA = 'a'.repeat(64);
const FILE_ID = '019a8c7e-0000-7000-8000-000000000001';
const USER_ID = '019a8c7e-0000-7000-8000-0000000000aa';

describe('migration runner', () => {
  test('a new database has every migration pending', async () => {
    expect(await pendingMigrations(fresh.db)).toEqual(['0001_platform']);
  });

  test('migrateToLatest applies pending migrations and returns their names', async () => {
    expect(await migrateToLatest(fresh.db)).toEqual(['0001_platform']);
    expect(await pendingMigrations(fresh.db)).toEqual([]);
  });

  test('running again applies nothing', async () => {
    expect(await migrateToLatest(fresh.db)).toEqual([]);
  });
});

describe('0001_platform', () => {
  // The runner tests above migrate the database first (tests in a file run in order).

  test('creates the platform tables', async () => {
    const { rows } = await sql<{ table_name: string }>`
      select table_name from information_schema.tables
      where table_schema = 'public' and table_name not like 'kysely_%'
      order by table_name
    `.execute(fresh.db);
    expect(rows.map((r) => r.table_name)).toEqual([
      'audit_events',
      'files',
      'job_state',
      'settings',
    ]);
  });

  test('creates the indexes for audit filters and file owners', async () => {
    const { rows } = await sql<{ indexname: string }>`
      select indexname from pg_indexes
      where schemaname = 'public' and indexname not like '%_pkey' and indexname not like 'kysely_%'
      order by indexname
    `.execute(fresh.db);
    expect(rows.map((r) => r.indexname)).toEqual([
      'audit_events_actor_idx',
      'audit_events_entity_idx',
      'audit_events_occurred_idx',
      'files_owner_idx',
      'files_storage_path_key',
    ]);
  });

  test('settings stores jsonb values by key', async () => {
    const now = new Date('2026-11-14T10:00:00Z');
    await fresh.db
      .insertInto('settings')
      .values({ setting_key: 'backup.keep', setting_value: JSON.stringify(7), updated_at: now })
      .execute();
    await fresh.db
      .insertInto('settings')
      .values({
        setting_key: 'wo.flags',
        setting_value: JSON.stringify(['a', 'b']),
        updated_at: now,
      })
      .execute();
    const rows = await fresh.db.selectFrom('settings').selectAll().orderBy('setting_key').execute();
    expect(rows).toEqual([
      { setting_key: 'backup.keep', setting_value: 7, updated_at: now },
      { setting_key: 'wo.flags', setting_value: ['a', 'b'], updated_at: now },
    ]);
  });

  test('job_state accepts known statuses only', async () => {
    await fresh.db
      .insertInto('job_state')
      .values({ job_name: 'demo', last_status: 'running', last_started_at: new Date() })
      .execute();
    const err = await fresh.db
      .insertInto('job_state')
      .values({ job_name: 'bad', last_status: 'done' as never })
      .execute()
      .catch((e: unknown) => e);
    expect(isCheckViolation(err, 'job_state_last_status_check')).toBe(true);
  });

  test('audit_events gets a UUIDv7 id by default', async () => {
    const row = await fresh.db
      .insertInto('audit_events')
      .values({
        occurred_at: new Date('2026-11-14T10:00:00Z'),
        actor_type: 'user',
        actor_id: USER_ID,
        action: 'setting.update',
        entity_type: 'setting',
        entity_id: 'backup.keep',
        details: JSON.stringify({ from: 7, to: 10 }),
      })
      .returning(['id', 'site_id', 'details'])
      .executeTakeFirstOrThrow();
    expect(row.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(row.site_id).toBeNull();
    expect(row.details).toEqual({ from: 7, to: 10 });
  });

  test('audit_events requires an actor id except for system actors', async () => {
    const base = {
      occurred_at: new Date(),
      action: 'job.run',
      entity_type: 'job',
      entity_id: 'demo',
    };
    await fresh.db
      .insertInto('audit_events')
      .values({ ...base, actor_type: 'system', actor_id: null })
      .execute();

    const cases = [
      { actor_type: 'system', actor_id: USER_ID, constraint: 'audit_events_actor_check' },
      { actor_type: 'user', actor_id: null, constraint: 'audit_events_actor_check' },
      { actor_type: 'api_key', actor_id: null, constraint: 'audit_events_actor_check' },
      { actor_type: 'robot', actor_id: USER_ID, constraint: 'audit_events_actor_type_check' },
    ] as const;
    for (const c of cases) {
      const err = await fresh.db
        .insertInto('audit_events')
        .values({ ...base, actor_type: c.actor_type as never, actor_id: c.actor_id })
        .execute()
        .catch((e: unknown) => e);
      expect(isCheckViolation(err, c.constraint), JSON.stringify(c)).toBe(true);
    }

    const emptyAction = await fresh.db
      .insertInto('audit_events')
      .values({ ...base, action: '', actor_type: 'system', actor_id: null })
      .execute()
      .catch((e: unknown) => e);
    expect(isCheckViolation(emptyAction, 'audit_events_action_check')).toBe(true);
  });

  test('files: an unattached upload, then attached to an owner', async () => {
    const at = new Date('2026-11-14T10:00:00Z');
    await fresh.db
      .insertInto('files')
      .values({
        id: FILE_ID,
        storage_path: '2026/11/019a8c7e.jpg',
        mime_type: 'image/jpeg',
        size_bytes: 123_456,
        sha256: SHA,
        uploaded_by: USER_ID,
        created_at: at,
        updated_at: at,
      })
      .execute();
    await fresh.db
      .updateTable('files')
      .set({ owner_type: 'work_order', owner_id: USER_ID, updated_at: at })
      .where('id', '=', FILE_ID)
      .execute();
    const row = await fresh.db
      .selectFrom('files')
      .selectAll()
      .where('id', '=', FILE_ID)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({
      owner_type: 'work_order',
      owner_id: USER_ID,
      site_id: null,
      archived_at: null,
    });
  });

  test('files rejects invalid metadata', async () => {
    const valid = {
      storage_path: 'x',
      mime_type: 'application/pdf',
      size_bytes: 1,
      sha256: SHA,
      created_at: new Date(),
      updated_at: new Date(),
    } as const;
    let n = 0;
    async function insert(overrides: Record<string, unknown>): Promise<unknown> {
      n += 1;
      return fresh.db
        .insertInto('files')
        .values({
          ...valid,
          id: `019a8c7e-0000-7000-8000-1000000000${String(n).padStart(2, '0')}`,
          storage_path: `p/${n}`,
          ...overrides,
        } as never)
        .execute()
        .then(
          () => null,
          (e: unknown) => e,
        );
    }

    expect(
      isCheckViolation(await insert({ mime_type: 'image/gif' }), 'files_mime_type_check'),
    ).toBe(true);
    expect(isCheckViolation(await insert({ size_bytes: 0 }), 'files_size_bytes_check')).toBe(true);
    expect(
      isCheckViolation(
        await insert({ size_bytes: 10 * 1024 * 1024 + 1 }),
        'files_size_bytes_check',
      ),
    ).toBe(true);
    expect(isCheckViolation(await insert({ sha256: 'A'.repeat(64) }), 'files_sha256_check')).toBe(
      true,
    );
    expect(isCheckViolation(await insert({ sha256: 'a'.repeat(63) }), 'files_sha256_check')).toBe(
      true,
    );
    expect(isCheckViolation(await insert({ owner_type: 'asset' }), 'files_owner_check')).toBe(true);
    expect(isCheckViolation(await insert({ owner_id: USER_ID }), 'files_owner_check')).toBe(true);
    expect(
      isUniqueViolation(
        await insert({ storage_path: '2026/11/019a8c7e.jpg' }),
        'files_storage_path_key',
      ),
    ).toBe(true);

    for (const mime of ['image/png', 'image/webp']) {
      expect(await insert({ mime_type: mime, size_bytes: 10 * 1024 * 1024 })).toBeNull();
    }
  });
});
