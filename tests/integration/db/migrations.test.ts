import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  isCheckViolation,
  isForeignKeyViolation,
  isUniqueViolation,
} from '../../../src/server/db/errors.ts';
import { migrateToLatest, pendingMigrations } from '../../../src/server/db/migrate.ts';
import { newId } from '../../../src/shared/ids.ts';
import {
  FACTORY_NOW,
  insertApiKey,
  insertApiKeySite,
  insertAsset,
  insertAssetType,
  insertAuditEvent,
  insertFile,
  insertLookup,
  insertSession,
  insertSite,
  insertUser,
  insertUserSite,
} from '../../factories.ts';
import { createFreshDatabase, type FreshDatabase } from '../../helpers/testDatabase.ts';

let fresh: FreshDatabase;
beforeAll(async () => {
  fresh = await createFreshDatabase();
});
afterAll(() => fresh.drop());

const ALL_MIGRATIONS = [
  '0001_platform',
  '0002_identity',
  '0003_op_ids',
  '0004_api_key_op_id',
  '0005_assets',
];
const SHA = 'a'.repeat(64);
const FILE_ID = '019a8c7e-0000-7000-8000-000000000001';
const USER_ID = '019a8c7e-0000-7000-8000-0000000000aa';

describe('migration runner', () => {
  test('a new database has every migration pending', async () => {
    expect(await pendingMigrations(fresh.db)).toEqual(ALL_MIGRATIONS);
  });

  test('migrateToLatest applies pending migrations and returns their names', async () => {
    expect(await migrateToLatest(fresh.db)).toEqual(ALL_MIGRATIONS);
    expect(await pendingMigrations(fresh.db)).toEqual([]);
  });

  test('running again applies nothing', async () => {
    expect(await migrateToLatest(fresh.db)).toEqual([]);
  });
});

describe('0001_platform', () => {
  // The runner tests above migrate the database first (tests in a file run in order).

  test('creates the tables of all migrations', async () => {
    const { rows } = await sql<{ table_name: string }>`
      select table_name from information_schema.tables
      where table_schema = 'public' and table_name not like 'kysely_%'
      order by table_name
    `.execute(fresh.db);
    expect(rows.map((r) => r.table_name)).toEqual([
      'api_key_sites',
      'api_keys',
      'asset_types',
      'assets',
      'audit_events',
      'files',
      'job_state',
      'lookups',
      'sessions',
      'settings',
      'sites',
      'user_sites',
      'users',
    ]);
  });

  test('creates the indexes of all migrations', async () => {
    const { rows } = await sql<{ indexname: string }>`
      select indexname from pg_indexes
      where schemaname = 'public' and indexname not like '%_pkey' and indexname not like 'kysely_%'
      order by indexname
    `.execute(fresh.db);
    expect(rows.map((r) => r.indexname)).toEqual([
      'api_key_sites_site_idx',
      'api_keys_key_hash_key',
      'api_keys_op_id_key',
      'api_keys_prefix_key',
      'asset_types_code_key',
      'asset_types_op_id_key',
      'assets_code_key',
      'assets_id_site_key',
      'assets_op_id_key',
      'assets_site_parent_idx',
      'audit_events_actor_idx',
      'audit_events_entity_idx',
      'audit_events_occurred_idx',
      'files_owner_idx',
      'files_storage_path_key',
      'lookups_category_code_key',
      'lookups_list_idx',
      'lookups_op_id_key',
      'sessions_expires_idx',
      'sessions_token_hash_key',
      'sessions_user_idx',
      'sites_code_key',
      'sites_op_id_key',
      'user_sites_site_idx',
      'users_email_key',
      'users_op_id_key',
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
    // files.uploaded_by references users since 0002_identity.
    await insertUser(fresh.db, { id: USER_ID });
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

describe('0002_identity', () => {
  const UNKNOWN_ID = '019a8c7e-0000-7000-8000-0000000000ff';

  /** Awaits `insert` and returns the error it throws, or null. */
  async function failure(insert: Promise<unknown>): Promise<unknown> {
    return insert.then(
      () => null,
      (e: unknown) => e,
    );
  }

  test('sites: valid row with defaults; code unique and upper-case; text not empty', async () => {
    const site = await insertSite(fresh.db, { code: 'PLANT-1', name: 'Plant 1' });
    expect(site).toMatchObject({
      code: 'PLANT-1',
      time_zone: 'Europe/Rome',
      version: 1,
      archived_at: null,
    });

    expect(
      isUniqueViolation(await failure(insertSite(fresh.db, { code: 'PLANT-1' })), 'sites_code_key'),
    ).toBe(true);
    const checks = [
      [{ code: 'plant-2' }, 'sites_code_check'],
      [{ code: '' }, 'sites_code_check'],
      [{ name: '' }, 'sites_name_check'],
      [{ time_zone: '' }, 'sites_time_zone_check'],
    ] as const;
    for (const [overrides, constraint] of checks) {
      const err = await failure(insertSite(fresh.db, overrides));
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }
  });

  test('users: valid row with defaults; email unique and lower-case; known roles only', async () => {
    const user = await insertUser(fresh.db, { email: 'ada@example.test', role: 'admin' });
    expect(user).toMatchObject({
      email: 'ada@example.test',
      role: 'admin',
      is_password_temporary: false,
      disabled_at: null,
      version: 1,
    });
    for (const role of ['manager', 'technician', 'requester'] as const) {
      expect((await insertUser(fresh.db, { role })).role).toBe(role);
    }

    expect(
      isUniqueViolation(
        await failure(insertUser(fresh.db, { email: 'ada@example.test' })),
        'users_email_key',
      ),
    ).toBe(true);
    const checks = [
      [{ email: 'Ada@example.test' }, 'users_email_check'],
      [{ email: '' }, 'users_email_check'],
      [{ name: '' }, 'users_name_check'],
      [{ role: 'owner' as never }, 'users_role_check'],
      [{ password_hash: '' }, 'users_password_hash_check'],
    ] as const;
    for (const [overrides, constraint] of checks) {
      const err = await failure(insertUser(fresh.db, overrides));
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }
  });

  test('user_sites links existing users and sites once', async () => {
    const user = await insertUser(fresh.db);
    const site = await insertSite(fresh.db);
    await insertUserSite(fresh.db, { user_id: user.id, site_id: site.id });

    expect(
      isUniqueViolation(
        await failure(insertUserSite(fresh.db, { user_id: user.id, site_id: site.id })),
        'user_sites_pkey',
      ),
    ).toBe(true);
    expect(
      isForeignKeyViolation(
        await failure(insertUserSite(fresh.db, { user_id: UNKNOWN_ID, site_id: site.id })),
        'user_sites_user_id_fkey',
      ),
    ).toBe(true);
    expect(
      isForeignKeyViolation(
        await failure(insertUserSite(fresh.db, { user_id: user.id, site_id: UNKNOWN_ID })),
        'user_sites_site_id_fkey',
      ),
    ).toBe(true);
  });

  test('sessions: hashed token, unique; expiry after creation; deleted with their user', async () => {
    const user = await insertUser(fresh.db);
    const session = await insertSession(fresh.db, { user_id: user.id });
    expect(session.token_hash).toMatch(/^[0-9a-f]{64}$/);

    expect(
      isUniqueViolation(
        await failure(
          insertSession(fresh.db, { user_id: user.id, token_hash: session.token_hash }),
        ),
        'sessions_token_hash_key',
      ),
    ).toBe(true);
    expect(
      isCheckViolation(
        await failure(insertSession(fresh.db, { user_id: user.id, token_hash: 'A'.repeat(64) })),
        'sessions_token_hash_check',
      ),
    ).toBe(true);
    expect(
      isCheckViolation(
        await failure(insertSession(fresh.db, { user_id: user.id, expires_at: FACTORY_NOW })),
        'sessions_expiry_check',
      ),
    ).toBe(true);
    expect(
      isForeignKeyViolation(
        await failure(insertSession(fresh.db, { user_id: UNKNOWN_ID })),
        'sessions_user_id_fkey',
      ),
    ).toBe(true);

    // ManQI never hard-deletes users; the cascade only states that sessions belong to their user.
    await fresh.db.deleteFrom('users').where('id', '=', user.id).execute();
    const left = await fresh.db
      .selectFrom('sessions')
      .select('id')
      .where('id', '=', session.id)
      .execute();
    expect(left).toEqual([]);
  });

  test('api_keys: unique prefix and hash, valid formats; scoped to sites', async () => {
    const admin = await insertUser(fresh.db, { role: 'admin' });
    const key = await insertApiKey(fresh.db, { created_by: admin.id, prefix: 'ab12cd34' });
    expect(key).toMatchObject({ prefix: 'ab12cd34', revoked_at: null, last_used_at: null });

    expect(
      isUniqueViolation(
        await failure(insertApiKey(fresh.db, { created_by: admin.id, prefix: 'ab12cd34' })),
        'api_keys_prefix_key',
      ),
    ).toBe(true);
    expect(
      isUniqueViolation(
        await failure(insertApiKey(fresh.db, { created_by: admin.id, key_hash: key.key_hash })),
        'api_keys_key_hash_key',
      ),
    ).toBe(true);
    const checks = [
      [{ prefix: 'AB12CD34' }, 'api_keys_prefix_check'],
      [{ prefix: 'ab12cd3' }, 'api_keys_prefix_check'],
      [{ prefix: 'ab12cd345' }, 'api_keys_prefix_check'],
      [{ key_hash: 'x'.repeat(64) }, 'api_keys_key_hash_check'],
      [{ name: '' }, 'api_keys_name_check'],
    ] as const;
    for (const [overrides, constraint] of checks) {
      const err = await failure(insertApiKey(fresh.db, { created_by: admin.id, ...overrides }));
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }
    expect(
      isForeignKeyViolation(
        await failure(insertApiKey(fresh.db, { created_by: UNKNOWN_ID })),
        'api_keys_created_by_fkey',
      ),
    ).toBe(true);

    const site = await insertSite(fresh.db);
    await insertApiKeySite(fresh.db, { api_key_id: key.id, site_id: site.id });
    expect(
      isUniqueViolation(
        await failure(insertApiKeySite(fresh.db, { api_key_id: key.id, site_id: site.id })),
        'api_key_sites_pkey',
      ),
    ).toBe(true);
    expect(
      isForeignKeyViolation(
        await failure(insertApiKeySite(fresh.db, { api_key_id: key.id, site_id: UNKNOWN_ID })),
        'api_key_sites_site_id_fkey',
      ),
    ).toBe(true);
    expect(
      isForeignKeyViolation(
        await failure(insertApiKeySite(fresh.db, { api_key_id: UNKNOWN_ID, site_id: site.id })),
        'api_key_sites_api_key_id_fkey',
      ),
    ).toBe(true);
  });

  test('lookups: known categories; code upper-case and unique per category', async () => {
    const high = await insertLookup(fresh.db, { category: 'criticality', code: 'HIGH' });
    expect(high).toMatchObject({ sort_order: 0, version: 1, archived_at: null });
    for (const category of [
      'failure_problem',
      'failure_cause',
      'failure_remedy',
      'labor_category',
      'unit',
    ] as const) {
      // The same code may be used in another category.
      expect((await insertLookup(fresh.db, { category, code: 'HIGH' })).category).toBe(category);
    }

    // Archived codes stay reserved, so history never points at two meanings.
    await fresh.db
      .updateTable('lookups')
      .set({ archived_at: FACTORY_NOW })
      .where('id', '=', high.id)
      .execute();
    expect(
      isUniqueViolation(
        await failure(insertLookup(fresh.db, { category: 'criticality', code: 'HIGH' })),
        'lookups_category_code_key',
      ),
    ).toBe(true);
    const checks = [
      [{ category: 'priority' as never }, 'lookups_category_check'],
      [{ code: 'high' }, 'lookups_code_check'],
      [{ code: '' }, 'lookups_code_check'],
      [{ label: '' }, 'lookups_label_check'],
    ] as const;
    for (const [overrides, constraint] of checks) {
      const err = await failure(insertLookup(fresh.db, overrides));
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }
  });

  test('audit_events and files now reference existing sites and users', async () => {
    expect(
      isForeignKeyViolation(
        await failure(insertAuditEvent(fresh.db, { site_id: UNKNOWN_ID })),
        'audit_events_site_id_fkey',
      ),
    ).toBe(true);
    expect(
      isForeignKeyViolation(
        await failure(insertFile(fresh.db, { site_id: UNKNOWN_ID })),
        'files_site_id_fkey',
      ),
    ).toBe(true);
    expect(
      isForeignKeyViolation(
        await failure(insertFile(fresh.db, { uploaded_by: UNKNOWN_ID })),
        'files_uploaded_by_fkey',
      ),
    ).toBe(true);

    const site = await insertSite(fresh.db);
    const user = await insertUser(fresh.db);
    expect((await insertAuditEvent(fresh.db, { site_id: site.id })).site_id).toBe(site.id);
    expect(await insertFile(fresh.db, { site_id: site.id, uploaded_by: user.id })).toMatchObject({
      site_id: site.id,
      uploaded_by: user.id,
    });
    // actor_id has no foreign key: it holds a user id or an API key id.
    const event = await insertAuditEvent(fresh.db, { actor_type: 'user', actor_id: UNKNOWN_ID });
    expect(event.actor_id).toBe(UNKNOWN_ID);
  });
});

describe('0003_op_ids', () => {
  test('sites, lookups and users take an optional, unique op_id', async () => {
    const opId = newId();
    const site = await insertSite(fresh.db, { op_id: opId });
    expect(site.op_id).toBe(opId);
    expect((await insertSite(fresh.db)).op_id).toBeNull();
    const dup = await insertSite(fresh.db, { op_id: opId }).catch((e: unknown) => e);
    expect(isUniqueViolation(dup, 'sites_op_id_key')).toBe(true);

    const lookup = await insertLookup(fresh.db, { op_id: opId });
    expect(lookup.op_id).toBe(opId);
    const dupLookup = await insertLookup(fresh.db, { op_id: opId }).catch((e: unknown) => e);
    expect(isUniqueViolation(dupLookup, 'lookups_op_id_key')).toBe(true);

    const user = await insertUser(fresh.db, { op_id: opId });
    expect(user.op_id).toBe(opId);
    const dupUser = await insertUser(fresh.db, { op_id: opId }).catch((e: unknown) => e);
    expect(isUniqueViolation(dupUser, 'users_op_id_key')).toBe(true);
  });
});

describe('0005_assets', () => {
  const UNKNOWN_ID = '019a8c7e-0000-7000-8000-0000000000fe';

  /** Awaits `insert` and returns the error it throws, or null. */
  async function failure(insert: Promise<unknown>): Promise<unknown> {
    return insert.then(
      () => null,
      (e: unknown) => e,
    );
  }

  test('lookups accept the work_category category (DECISIONS B-30)', async () => {
    const plumbing = await insertLookup(fresh.db, { category: 'work_category', code: 'PLUMBING' });
    expect(plumbing.category).toBe('work_category');
  });

  test('asset_types: defaults; code upper-case and unique; field_defs is an array', async () => {
    const category = await insertLookup(fresh.db, { category: 'work_category' });
    const opId = newId();
    const pump = await insertAssetType(fresh.db, {
      code: 'PUMP',
      name: 'Pump',
      default_work_category_id: category.id,
      op_id: opId,
    });
    expect(pump).toMatchObject({
      field_defs: [],
      default_work_category_id: category.id,
      op_id: opId,
      version: 1,
      archived_at: null,
    });
    const defs = [{ key: 'serial_no', label: 'Serial number', type: 'text', required: true }];
    const withDefs = await insertAssetType(fresh.db, { field_defs: JSON.stringify(defs) });
    expect(withDefs.field_defs).toEqual(defs);

    // Archived codes stay reserved, like lookups.
    await fresh.db
      .updateTable('asset_types')
      .set({ archived_at: FACTORY_NOW })
      .where('id', '=', pump.id)
      .execute();
    expect(
      isUniqueViolation(
        await failure(insertAssetType(fresh.db, { code: 'PUMP' })),
        'asset_types_code_key',
      ),
    ).toBe(true);
    expect(
      isUniqueViolation(
        await failure(insertAssetType(fresh.db, { op_id: opId })),
        'asset_types_op_id_key',
      ),
    ).toBe(true);
    const checks = [
      [{ code: 'pump-2' }, 'asset_types_code_check'],
      [{ code: '' }, 'asset_types_code_check'],
      [{ name: '' }, 'asset_types_name_check'],
      [{ field_defs: JSON.stringify({ serial_no: 'text' }) }, 'asset_types_field_defs_check'],
    ] as const;
    for (const [overrides, constraint] of checks) {
      const err = await failure(insertAssetType(fresh.db, overrides));
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }
    expect(
      isForeignKeyViolation(
        await failure(insertAssetType(fresh.db, { default_work_category_id: UNKNOWN_ID })),
        'asset_types_default_work_category_id_fkey',
      ),
    ).toBe(true);
  });

  test('assets: defaults; known kinds and statuses; references exist', async () => {
    const site = await insertSite(fresh.db);
    const type = await insertAssetType(fresh.db);
    const criticality = await insertLookup(fresh.db, { category: 'criticality' });
    const custom = { serial_no: 'SN-1', purchased_on: '2024-03-01' };
    const asset = await insertAsset(fresh.db, {
      site_id: site.id,
      type_id: type.id,
      criticality_id: criticality.id,
      custom_fields: JSON.stringify(custom),
    });
    expect(asset).toMatchObject({
      parent_id: null,
      kind: 'equipment',
      status: 'operational',
      custom_fields: custom,
      search_text: '',
      op_id: null,
      version: 1,
      archived_at: null,
    });
    expect((await insertAsset(fresh.db, { site_id: site.id })).custom_fields).toEqual({});

    for (const kind of ['location', 'component'] as const) {
      expect((await insertAsset(fresh.db, { site_id: site.id, kind })).kind).toBe(kind);
    }
    for (const status of ['degraded', 'down', 'decommissioned'] as const) {
      expect((await insertAsset(fresh.db, { site_id: site.id, status })).status).toBe(status);
    }

    const checks = [
      [{ kind: 'building' as never }, 'assets_kind_check'],
      [{ status: 'broken' as never }, 'assets_status_check'],
      [{ code: 'p-101' }, 'assets_code_check'],
      [{ code: '' }, 'assets_code_check'],
      [{ code: 'P.101' }, 'assets_code_check'],
      [{ code: '-P101' }, 'assets_code_check'],
      [{ code: `A${'1'.repeat(32)}` }, 'assets_code_check'],
      [{ name: '' }, 'assets_name_check'],
      [{ custom_fields: JSON.stringify(['x']) }, 'assets_custom_fields_check'],
    ] as const;
    for (const [overrides, constraint] of checks) {
      const err = await failure(insertAsset(fresh.db, { site_id: site.id, ...overrides }));
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }

    const fks = [
      [{ site_id: UNKNOWN_ID }, 'assets_site_id_fkey'],
      [{ type_id: UNKNOWN_ID }, 'assets_type_id_fkey'],
      [{ criticality_id: UNKNOWN_ID }, 'assets_criticality_id_fkey'],
      [{ parent_id: UNKNOWN_ID }, 'assets_parent_fkey'],
    ] as const;
    for (const [overrides, constraint] of fks) {
      const err = await failure(insertAsset(fresh.db, { site_id: site.id, ...overrides }));
      expect(isForeignKeyViolation(err, constraint), constraint).toBe(true);
    }
  });

  test('assets: code unique across all sites, archived included; op_id unique', async () => {
    const plant1 = await insertSite(fresh.db);
    const plant2 = await insertSite(fresh.db);
    const opId = newId();
    const pump = await insertAsset(fresh.db, { site_id: plant1.id, code: 'P-101', op_id: opId });
    await fresh.db
      .updateTable('assets')
      .set({ archived_at: FACTORY_NOW })
      .where('id', '=', pump.id)
      .execute();
    // /a/<CODE> carries no site, so a code names one asset in the whole installation.
    expect(
      isUniqueViolation(
        await failure(insertAsset(fresh.db, { site_id: plant2.id, code: 'P-101' })),
        'assets_code_key',
      ),
    ).toBe(true);
    expect(
      isUniqueViolation(
        await failure(insertAsset(fresh.db, { site_id: plant1.id, op_id: opId })),
        'assets_op_id_key',
      ),
    ).toBe(true);
  });

  test('assets: a parent must be in the same site', async () => {
    const plant1 = await insertSite(fresh.db);
    const plant2 = await insertSite(fresh.db);
    const hall = await insertAsset(fresh.db, { site_id: plant1.id, kind: 'location' });
    const press = await insertAsset(fresh.db, { site_id: plant1.id, parent_id: hall.id });
    expect(press.parent_id).toBe(hall.id);

    expect(
      isForeignKeyViolation(
        await failure(insertAsset(fresh.db, { site_id: plant2.id, parent_id: hall.id })),
        'assets_parent_fkey',
      ),
    ).toBe(true);
    // Moving a parent to another site while it has children is refused too.
    expect(
      isForeignKeyViolation(
        await failure(
          fresh.db
            .updateTable('assets')
            .set({ site_id: plant2.id })
            .where('id', '=', hall.id)
            .execute(),
        ),
        'assets_parent_fkey',
      ),
    ).toBe(true);
  });
});
