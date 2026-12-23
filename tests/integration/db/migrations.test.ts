import { type Insertable, sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  isCheckViolation,
  isForeignKeyViolation,
  isUniqueViolation,
} from '../../../src/server/db/errors.ts';
import { migrateToLatest, pendingMigrations } from '../../../src/server/db/migrate.ts';
import type {
  PartStockTable,
  PartsTable,
  PmSchedulesTable,
  PmTemplatesTable,
  StockMovementsTable,
  WorkOrdersTable,
  WorkRequestsTable,
} from '../../../src/server/db/schema.ts';
import { LOCALES } from '../../../src/shared/i18n/locales.ts';
import { newId } from '../../../src/shared/ids.ts';
import {
  FACTORY_NOW,
  insertAlert,
  insertApiKey,
  insertApiKeySite,
  insertAsset,
  insertAssetPart,
  insertAssetType,
  insertAuditEvent,
  insertChecklistItem,
  insertFile,
  insertLookup,
  insertNotification,
  insertPart,
  insertPartStock,
  insertPmSchedule,
  insertPmTemplate,
  insertPushMute,
  insertPushSubscription,
  insertRequestRoute,
  insertRule,
  insertSensor,
  insertSession,
  insertSite,
  insertStockMovement,
  insertUser,
  insertUserSite,
  insertWoEvent,
  insertWorkOrder,
  insertWorkRequest,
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
      'alerts',
      'api_key_sites',
      'api_keys',
      'asset_parts',
      'asset_types',
      'assets',
      'audit_events',
      'files',
      'job_state',
      'lookups',
      'notifications',
      'part_stock',
      'parts',
      'pm_schedules',
      'pm_templates',
      'push_mutes',
      'push_subscriptions',
      'reading_rollups',
      'readings',
      'request_routes',
      'rules',
      'sensors',
      'sessions',
      'settings',
      'sites',
      'stock_movements',
      'sync_ops',
      'user_sites',
      'users',
      'wo_checklist_items',
      'wo_events',
      'work_orders',
      'work_requests',
    ]);
  });

  test('creates the indexes of all migrations', async () => {
    const { rows } = await sql<{ indexname: string }>`
      select indexname from pg_indexes
      where schemaname = 'public' and indexname not like '%_pkey' and indexname not like 'kysely_%'
      order by indexname
    `.execute(fresh.db);
    expect(rows.map((r) => r.indexname)).toEqual([
      'alerts_id_site_key',
      'alerts_rule_open_key',
      'alerts_site_idx',
      'alerts_unacknowledged_idx',
      'api_key_sites_site_idx',
      'api_keys_key_hash_key',
      'api_keys_op_id_key',
      'api_keys_prefix_key',
      'asset_parts_part_idx',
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
      'notifications_push_idx',
      'notifications_unread_idx',
      'notifications_user_idx',
      'part_stock_low_idx',
      'part_stock_part_site_key',
      'part_stock_site_idx',
      'parts_code_key',
      'parts_op_id_key',
      'pm_schedules_asset_idx',
      'pm_schedules_due_idx',
      'pm_schedules_id_site_key',
      'pm_schedules_op_id_key',
      'pm_schedules_sensor_idx',
      'pm_schedules_site_idx',
      'pm_templates_name_key',
      'pm_templates_op_id_key',
      'push_subscriptions_endpoint_key',
      'push_subscriptions_session_idx',
      'push_subscriptions_user_idx',
      'readings_at_brin',
      'request_routes_user_idx',
      'rules_id_site_key',
      'rules_op_id_key',
      'rules_sensor_idx',
      'rules_site_idx',
      'sensors_asset_key_key',
      'sensors_id_asset_key',
      'sensors_id_site_key',
      'sensors_op_id_key',
      'sensors_rollup_idx',
      'sensors_site_idx',
      'sessions_expires_idx',
      'sessions_token_hash_key',
      'sessions_user_idx',
      'sites_code_key',
      'sites_op_id_key',
      'stock_movements_op_id_key',
      'stock_movements_stock_idx',
      'stock_movements_wo_idx',
      'sync_ops_user_idx',
      'user_sites_site_idx',
      'users_email_key',
      'users_oidc_identity_key',
      'users_op_id_key',
      'wo_checklist_items_id_wo_key',
      'wo_checklist_items_op_id_key',
      'wo_checklist_items_wo_idx',
      'wo_events_checklist_item_idx',
      'wo_events_file_id_key',
      'wo_events_op_id_key',
      'wo_events_wo_idx',
      'work_orders_alert_key',
      'work_orders_asset_idx',
      'work_orders_assignee_idx',
      'work_orders_id_site_key',
      'work_orders_number_key',
      'work_orders_op_id_key',
      'work_orders_parent_idx',
      'work_orders_pm_due_key',
      'work_orders_request_id_key',
      'work_orders_site_planned_idx',
      'work_orders_site_status_idx',
      'work_requests_number_key',
      'work_requests_op_id_key',
      'work_requests_site_status_idx',
      'work_requests_status_token_hash_key',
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

describe('0006_work', () => {
  const UNKNOWN_ID = '019a8c7e-0000-7000-8000-0000000000fd';

  /** Awaits `insert` and returns the error it throws, or null. */
  async function failure(insert: Promise<unknown>): Promise<unknown> {
    return insert.then(
      () => null,
      (e: unknown) => e,
    );
  }

  test('creates both number sequences', async () => {
    const { rows } = await sql<{ sequence_name: string }>`
      select sequence_name from information_schema.sequences
      where sequence_schema = 'public' order by sequence_name
    `.execute(fresh.db);
    expect(rows.map((r) => r.sequence_name)).toEqual([
      'work_order_number_seq',
      'work_request_number_seq',
    ]);
  });

  test('work_requests: portal and in-app rows with defaults; numbers increase', async () => {
    const site = await insertSite(fresh.db);
    const user = await insertUser(fresh.db);
    const asset = await insertAsset(fresh.db, { site_id: site.id });
    const category = await insertLookup(fresh.db, { category: 'work_category' });
    const portal = await insertWorkRequest(fresh.db, {
      site_id: site.id,
      asset_id: asset.id,
      category_id: category.id,
      reporter_contact: 'ext. 42',
    });
    expect(portal).toMatchObject({
      source: 'portal',
      status: 'new',
      requested_by: null,
      reporter_name: 'Pat Reporter',
      reporter_contact: 'ext. 42',
      decided_by: null,
      decided_at: null,
      reject_reason: null,
      op_id: null,
      version: 1,
    });
    const app = await insertWorkRequest(fresh.db, {
      site_id: site.id,
      source: 'app',
      requested_by: user.id,
    });
    expect(app).toMatchObject({ source: 'app', status_token_hash: null, reporter_name: null });
    expect(app.number).toBeGreaterThan(portal.number);

    // Decisions: converted, and rejected with a reason.
    const decided = { decided_by: user.id, decided_at: FACTORY_NOW };
    await insertWorkRequest(fresh.db, { site_id: site.id, status: 'converted', ...decided });
    const rejected = await insertWorkRequest(fresh.db, {
      site_id: site.id,
      status: 'rejected',
      reject_reason: 'Duplicate',
      ...decided,
    });
    expect(rejected.reject_reason).toBe('Duplicate');
  });

  test('work_requests: constraints', async () => {
    const site = await insertSite(fresh.db);
    const user = await insertUser(fresh.db);
    const decided = { decided_by: user.id, decided_at: FACTORY_NOW };
    const checks: [Partial<Insertable<WorkRequestsTable>>, string][] = [
      [{ description: '' }, 'work_requests_description_check'],
      // PostgreSQL checks constraints in name order: satisfy the decision check so that the
      // status check is the one reported.
      [{ status: 'accepted' as never, ...decided }, 'work_requests_status_check'],
      [{ source: 'email' as never }, 'work_requests_source_check'],
      [{ reporter_name: null }, 'work_requests_source_check'],
      [{ reporter_name: '' }, 'work_requests_source_check'],
      [{ status_token_hash: null }, 'work_requests_source_check'],
      [{ requested_by: user.id }, 'work_requests_source_check'],
      [{ source: 'app' }, 'work_requests_source_check'],
      [
        { source: 'app', requested_by: user.id, status_token_hash: 'x' },
        'work_requests_source_check',
      ],
      [{ status: 'converted' }, 'work_requests_decision_check'],
      [{ decided_at: FACTORY_NOW }, 'work_requests_decision_check'],
      [{ status: 'converted', decided_at: FACTORY_NOW }, 'work_requests_decision_check'],
      [{ status: 'rejected', ...decided }, 'work_requests_reject_reason_check'],
      [{ status: 'rejected', reject_reason: '', ...decided }, 'work_requests_reject_reason_check'],
      [{ reject_reason: 'No' }, 'work_requests_reject_reason_check'],
    ];
    for (const [overrides, constraint] of checks) {
      const err = await failure(insertWorkRequest(fresh.db, { site_id: site.id, ...overrides }));
      expect(isCheckViolation(err, constraint), `${constraint} ${JSON.stringify(overrides)}`).toBe(
        true,
      );
    }

    const opId = newId();
    const first = await insertWorkRequest(fresh.db, { site_id: site.id, op_id: opId });
    const uniques: [Partial<Insertable<WorkRequestsTable>>, string][] = [
      [{ op_id: opId }, 'work_requests_op_id_key'],
      [{ status_token_hash: first.status_token_hash }, 'work_requests_status_token_hash_key'],
      [{ number: first.number }, 'work_requests_number_key'],
    ];
    for (const [overrides, constraint] of uniques) {
      const err = await failure(insertWorkRequest(fresh.db, { site_id: site.id, ...overrides }));
      expect(isUniqueViolation(err, constraint), constraint).toBe(true);
    }

    const fks: [Partial<Insertable<WorkRequestsTable>>, string][] = [
      [{ site_id: UNKNOWN_ID }, 'work_requests_site_id_fkey'],
      [{ category_id: UNKNOWN_ID }, 'work_requests_category_id_fkey'],
      [{ asset_id: UNKNOWN_ID }, 'work_requests_asset_fkey'],
      [{ source: 'app', requested_by: UNKNOWN_ID }, 'work_requests_requested_by_fkey'],
      [
        { status: 'converted', decided_by: UNKNOWN_ID, decided_at: FACTORY_NOW },
        'work_requests_decided_by_fkey',
      ],
    ];
    for (const [overrides, constraint] of fks) {
      const err = await failure(insertWorkRequest(fresh.db, { site_id: site.id, ...overrides }));
      expect(isForeignKeyViolation(err, constraint), constraint).toBe(true);
    }
  });

  test('work_requests and work_orders: the asset must be in the same site', async () => {
    const plant1 = await insertSite(fresh.db);
    const plant2 = await insertSite(fresh.db);
    const pump = await insertAsset(fresh.db, { site_id: plant1.id });
    expect(
      isForeignKeyViolation(
        await failure(insertWorkRequest(fresh.db, { site_id: plant2.id, asset_id: pump.id })),
        'work_requests_asset_fkey',
      ),
    ).toBe(true);
    expect(
      isForeignKeyViolation(
        await failure(insertWorkOrder(fresh.db, { site_id: plant2.id, asset_id: pump.id })),
        'work_orders_asset_fkey',
      ),
    ).toBe(true);
    const wo = await insertWorkOrder(fresh.db, { site_id: plant1.id, asset_id: pump.id });
    expect(wo.asset_id).toBe(pump.id);
  });

  test('request_routes: one row per site, category and user', async () => {
    const site = await insertSite(fresh.db);
    const user = await insertUser(fresh.db, { role: 'manager' });
    const category = await insertLookup(fresh.db, { category: 'work_category' });
    const route = { site_id: site.id, category_id: category.id, user_id: user.id };
    expect(await insertRequestRoute(fresh.db, route)).toEqual({
      ...route,
      created_at: FACTORY_NOW,
    });
    expect(
      isUniqueViolation(await failure(insertRequestRoute(fresh.db, route)), 'request_routes_pkey'),
    ).toBe(true);
    const fks = [
      [{ site_id: UNKNOWN_ID }, 'request_routes_site_id_fkey'],
      [{ category_id: UNKNOWN_ID }, 'request_routes_category_id_fkey'],
      [{ user_id: UNKNOWN_ID }, 'request_routes_user_id_fkey'],
    ] as const;
    for (const [overrides, constraint] of fks) {
      const err = await failure(insertRequestRoute(fresh.db, { ...route, ...overrides }));
      expect(isForeignKeyViolation(err, constraint), constraint).toBe(true);
    }
  });

  test('work_orders: defaults; planning fields; numbers increase; one WO per request', async () => {
    const site = await insertSite(fresh.db);
    const tech = await insertUser(fresh.db, { role: 'technician' });
    const category = await insertLookup(fresh.db, { category: 'work_category' });
    const request = await insertWorkRequest(fresh.db, { site_id: site.id });
    const wo = await insertWorkOrder(fresh.db, {
      site_id: site.id,
      category_id: category.id,
      request_id: request.id,
      assignee_id: tech.id,
      created_by: tech.id,
      planned_start_on: '2026-11-16',
      due_on: '2026-11-20',
      estimated_minutes: 90,
    });
    expect(wo).toMatchObject({
      kind: 'corrective',
      description: '',
      priority: 'medium',
      status: 'open',
      hold_reason: null,
      planned_start_on: '2026-11-16',
      due_on: '2026-11-20',
      estimated_minutes: 90,
      op_id: null,
      version: 1,
    });
    const next = await insertWorkOrder(fresh.db, { site_id: site.id, kind: 'preventive' });
    expect(next.number).toBeGreaterThan(wo.number);
    expect(next.created_by).toBeNull();

    for (const priority of ['critical', 'high', 'low'] as const) {
      expect((await insertWorkOrder(fresh.db, { site_id: site.id, priority })).priority).toBe(
        priority,
      );
    }
    for (const status of ['in_progress', 'completed', 'verified', 'cancelled'] as const) {
      expect((await insertWorkOrder(fresh.db, { site_id: site.id, status })).status).toBe(status);
    }
    for (const hold_reason of ['parts', 'access', 'other'] as const) {
      const held = await insertWorkOrder(fresh.db, {
        site_id: site.id,
        status: 'on_hold',
        hold_reason,
      });
      expect(held.hold_reason).toBe(hold_reason);
    }
    expect(
      isUniqueViolation(
        await failure(insertWorkOrder(fresh.db, { site_id: site.id, request_id: request.id })),
        'work_orders_request_id_key',
      ),
    ).toBe(true);
  });

  test('work_orders: constraints', async () => {
    const site = await insertSite(fresh.db);
    const checks: [Partial<Insertable<WorkOrdersTable>>, string][] = [
      [{ kind: 'rule' as never }, 'work_orders_kind_check'],
      [{ title: '' }, 'work_orders_title_check'],
      [{ priority: 'urgent' as never }, 'work_orders_priority_check'],
      [{ status: 'closed' as never }, 'work_orders_status_check'],
      [{ status: 'on_hold' }, 'work_orders_hold_reason_check'],
      [{ status: 'on_hold', hold_reason: 'weather' as never }, 'work_orders_hold_reason_check'],
      [{ hold_reason: 'parts' }, 'work_orders_hold_reason_check'],
      [{ estimated_minutes: -1 }, 'work_orders_estimated_minutes_check'],
    ];
    for (const [overrides, constraint] of checks) {
      const err = await failure(insertWorkOrder(fresh.db, { site_id: site.id, ...overrides }));
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }

    const opId = newId();
    const first = await insertWorkOrder(fresh.db, { site_id: site.id, op_id: opId });
    const uniques: [Partial<Insertable<WorkOrdersTable>>, string][] = [
      [{ op_id: opId }, 'work_orders_op_id_key'],
      [{ number: first.number }, 'work_orders_number_key'],
    ];
    for (const [overrides, constraint] of uniques) {
      const err = await failure(insertWorkOrder(fresh.db, { site_id: site.id, ...overrides }));
      expect(isUniqueViolation(err, constraint), constraint).toBe(true);
    }

    const fks: [Partial<Insertable<WorkOrdersTable>>, string][] = [
      [{ site_id: UNKNOWN_ID }, 'work_orders_site_id_fkey'],
      [{ asset_id: UNKNOWN_ID }, 'work_orders_asset_fkey'],
      [{ category_id: UNKNOWN_ID }, 'work_orders_category_id_fkey'],
      [{ request_id: UNKNOWN_ID }, 'work_orders_request_id_fkey'],
      [{ assignee_id: UNKNOWN_ID }, 'work_orders_assignee_id_fkey'],
      [{ created_by: UNKNOWN_ID }, 'work_orders_created_by_fkey'],
    ];
    for (const [overrides, constraint] of fks) {
      const err = await failure(insertWorkOrder(fresh.db, { site_id: site.id, ...overrides }));
      expect(isForeignKeyViolation(err, constraint), constraint).toBe(true);
    }
  });

  test('wo_checklist_items: defaults and constraints', async () => {
    const site = await insertSite(fresh.db);
    const wo = await insertWorkOrder(fresh.db, { site_id: site.id });
    const opId = newId();
    const item = await insertChecklistItem(fresh.db, { wo_id: wo.id, op_id: opId });
    expect(item).toMatchObject({ sort_order: 1, is_required: false, op_id: opId });
    const required = await insertChecklistItem(fresh.db, {
      wo_id: wo.id,
      sort_order: 2,
      is_required: true,
    });
    expect(required.is_required).toBe(true);
    expect(
      isCheckViolation(
        await failure(insertChecklistItem(fresh.db, { wo_id: wo.id, label: '' })),
        'wo_checklist_items_label_check',
      ),
    ).toBe(true);
    expect(
      isUniqueViolation(
        await failure(insertChecklistItem(fresh.db, { wo_id: wo.id, op_id: opId })),
        'wo_checklist_items_op_id_key',
      ),
    ).toBe(true);
    expect(
      isForeignKeyViolation(
        await failure(insertChecklistItem(fresh.db, { wo_id: UNKNOWN_ID })),
        'wo_checklist_items_wo_id_fkey',
      ),
    ).toBe(true);
  });

  test('wo_events: status changes and notes', async () => {
    const site = await insertSite(fresh.db);
    const user = await insertUser(fresh.db);
    const wo = await insertWorkOrder(fresh.db, { site_id: site.id });
    const base = { wo_id: wo.id, user_id: user.id };
    const note = await insertWoEvent(fresh.db, { ...base, body: 'Checked the seal' });
    expect(note).toMatchObject({
      event_type: 'note',
      from_status: null,
      to_status: null,
      hold_reason: null,
      body: 'Checked the seal',
      occurred_at: FACTORY_NOW,
    });
    const change = { ...base, event_type: 'status_change' as const };
    expect(
      await insertWoEvent(fresh.db, { ...change, from_status: 'open', to_status: 'in_progress' }),
    ).toMatchObject({ body: null, hold_reason: null });
    const hold = await insertWoEvent(fresh.db, {
      ...change,
      from_status: 'in_progress',
      to_status: 'on_hold',
      hold_reason: 'parts',
      body: 'Seal kit ordered',
    });
    expect(hold.hold_reason).toBe('parts');
  });

  test('wo_events: constraints', async () => {
    const site = await insertSite(fresh.db);
    const user = await insertUser(fresh.db);
    const wo = await insertWorkOrder(fresh.db, { site_id: site.id });
    const base = { wo_id: wo.id, user_id: user.id };
    const change = {
      ...base,
      event_type: 'status_change' as const,
      from_status: 'open' as const,
      to_status: 'in_progress' as const,
    };
    const checks: [Parameters<typeof insertWoEvent>[1], string][] = [
      [{ ...base, event_type: 'labor' as never }, 'wo_events_type_check'],
      [{ ...base, body: null }, 'wo_events_type_check'],
      [{ ...base, body: '' }, 'wo_events_type_check'],
      [{ ...base, to_status: 'open' }, 'wo_events_type_check'],
      [{ ...change, from_status: null }, 'wo_events_type_check'],
      [{ ...change, to_status: null }, 'wo_events_type_check'],
      [{ ...change, to_status: 'closed' as never }, 'wo_events_status_check'],
      [{ ...change, from_status: 'closed' as never }, 'wo_events_status_check'],
      [{ ...change, to_status: 'on_hold' }, 'wo_events_hold_reason_check'],
      [
        { ...change, to_status: 'on_hold', hold_reason: 'weather' as never },
        'wo_events_hold_reason_check',
      ],
      [{ ...change, hold_reason: 'parts' }, 'wo_events_hold_reason_check'],
      [{ ...base, hold_reason: 'parts' }, 'wo_events_hold_reason_check'],
    ];
    for (const [values, constraint] of checks) {
      const err = await failure(insertWoEvent(fresh.db, values));
      expect(isCheckViolation(err, constraint), `${constraint} ${JSON.stringify(values)}`).toBe(
        true,
      );
    }

    const opId = newId();
    await insertWoEvent(fresh.db, { ...base, op_id: opId });
    expect(
      isUniqueViolation(
        await failure(insertWoEvent(fresh.db, { ...base, op_id: opId })),
        'wo_events_op_id_key',
      ),
    ).toBe(true);
    const fks = [
      [{ wo_id: UNKNOWN_ID }, 'wo_events_wo_id_fkey'],
      [{ user_id: UNKNOWN_ID }, 'wo_events_user_id_fkey'],
    ] as const;
    for (const [overrides, constraint] of fks) {
      const err = await failure(insertWoEvent(fresh.db, { ...base, ...overrides }));
      expect(isForeignKeyViolation(err, constraint), constraint).toBe(true);
    }
  });
});

describe('0007_site_portal', () => {
  test('sites take no portal reports by default; an empty PIN hash is refused', async () => {
    const site = await insertSite(fresh.db);
    expect(site).toMatchObject({
      is_portal_enabled: false,
      is_portal_without_qr: false,
      portal_pin_hash: null,
    });
    const err = await insertSite(fresh.db, { portal_pin_hash: '' }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(isCheckViolation(err, 'sites_portal_pin_hash_check')).toBe(true);
  });
});

describe('0008_wo_photos', () => {
  const UNKNOWN_ID = '019a8c7e-0000-7000-8000-0000000000fc';

  async function failure(insert: Promise<unknown>): Promise<unknown> {
    return insert.then(
      () => null,
      (err: unknown) => err,
    );
  }

  test('a photo event points to its file, at most once; other events have none', async () => {
    const site = await insertSite(fresh.db);
    const user = await insertUser(fresh.db);
    const wo = await insertWorkOrder(fresh.db, { site_id: site.id });
    const file = await insertFile(fresh.db, { site_id: site.id, uploaded_by: user.id });
    const base = { wo_id: wo.id, user_id: user.id };
    const photo = { ...base, event_type: 'photo' as const, body: null };
    expect(await insertWoEvent(fresh.db, { ...photo, file_id: file.id })).toMatchObject({
      event_type: 'photo',
      file_id: file.id,
      body: null,
    });
    expect(
      isUniqueViolation(
        await failure(insertWoEvent(fresh.db, { ...photo, file_id: file.id })),
        'wo_events_file_id_key',
      ),
    ).toBe(true);
    expect(
      isForeignKeyViolation(
        await failure(insertWoEvent(fresh.db, { ...photo, file_id: UNKNOWN_ID })),
        'wo_events_file_id_fkey',
      ),
    ).toBe(true);

    const other = await insertFile(fresh.db);
    const checks: Parameters<typeof insertWoEvent>[1][] = [
      { ...photo },
      { ...photo, file_id: other.id, body: 'A caption' },
      { ...photo, file_id: other.id, from_status: 'open', to_status: 'in_progress' },
      { ...base, body: 'A note', file_id: other.id },
      {
        ...base,
        event_type: 'status_change',
        from_status: 'open',
        to_status: 'in_progress',
        file_id: other.id,
      },
    ];
    for (const values of checks) {
      const err = await failure(insertWoEvent(fresh.db, values));
      expect(isCheckViolation(err, 'wo_events_type_check'), JSON.stringify(values)).toBe(true);
    }
  });
});

describe('0009_labor_checklist_results', () => {
  const UNKNOWN_ID = '019a8c7e-0000-7000-8000-0000000000fb';

  async function failure(insert: Promise<unknown>): Promise<unknown> {
    return insert.then(
      () => null,
      (err: unknown) => err,
    );
  }

  test('labor and checklist results carry exactly their own columns', async () => {
    const site = await insertSite(fresh.db);
    const user = await insertUser(fresh.db);
    const wo = await insertWorkOrder(fresh.db, { site_id: site.id });
    const otherWo = await insertWorkOrder(fresh.db, { site_id: site.id });
    const step = await insertChecklistItem(fresh.db, { wo_id: wo.id });
    const otherStep = await insertChecklistItem(fresh.db, { wo_id: otherWo.id });
    const category = await insertLookup(fresh.db, { category: 'labor_category' });
    const base = { wo_id: wo.id, user_id: user.id, body: null };
    const labor = { ...base, event_type: 'labor' as const };
    const result = { ...base, event_type: 'checklist_result' as const, checklist_item_id: step.id };

    expect(
      await insertWoEvent(fresh.db, { ...labor, minutes: 45, labor_category_id: category.id }),
    ).toMatchObject({ minutes: 45, labor_category_id: category.id });
    expect(await insertWoEvent(fresh.db, { ...labor, minutes: 1440 })).toMatchObject({
      labor_category_id: null,
    });
    expect(await insertWoEvent(fresh.db, { ...result, result: 'ok' })).toMatchObject({
      result: 'ok',
      value: null,
    });
    expect(
      await insertWoEvent(fresh.db, { ...result, result: 'value', value: 4.25 }),
    ).toMatchObject({ value: 4.25 });

    const checks: [Parameters<typeof insertWoEvent>[1], string][] = [
      [{ ...labor }, 'wo_events_type_check'],
      [{ ...labor, minutes: 0 }, 'wo_events_minutes_check'],
      [{ ...labor, minutes: 1441 }, 'wo_events_minutes_check'],
      [{ ...labor, minutes: 10, body: 'text' }, 'wo_events_type_check'],
      [{ ...labor, minutes: 10, result: 'ok' }, 'wo_events_type_check'],
      [{ ...base, body: 'A note', minutes: 10 }, 'wo_events_type_check'],
      [{ ...base, body: 'A note', labor_category_id: category.id }, 'wo_events_type_check'],
      [{ ...result }, 'wo_events_type_check'],
      [{ ...result, result: 'good' as never }, 'wo_events_result_check'],
      [{ ...result, result: 'value' }, 'wo_events_result_check'],
      [{ ...result, result: 'ok', value: 1 }, 'wo_events_result_check'],
      [{ ...result, result: 'value', value: Number.NaN }, 'wo_events_result_check'],
      [{ ...result, result: 'ok', minutes: 5 }, 'wo_events_type_check'],
      [
        { ...base, event_type: 'labor', minutes: 5, checklist_item_id: step.id },
        'wo_events_type_check',
      ],
    ];
    for (const [values, constraint] of checks) {
      const err = await failure(insertWoEvent(fresh.db, values));
      expect(isCheckViolation(err, constraint), `${constraint} ${JSON.stringify(values)}`).toBe(
        true,
      );
    }

    // A result belongs to a step of its own work order; the category must exist.
    const fks: [Parameters<typeof insertWoEvent>[1], string][] = [
      [
        { ...result, checklist_item_id: otherStep.id, result: 'ok' },
        'wo_events_checklist_item_fkey',
      ],
      [{ ...labor, minutes: 5, labor_category_id: UNKNOWN_ID }, 'wo_events_labor_category_id_fkey'],
    ];
    for (const [values, constraint] of fks) {
      const err = await failure(insertWoEvent(fresh.db, values));
      expect(isForeignKeyViolation(err, constraint), constraint).toBe(true);
    }
  });
});

describe('0010_failure_codes', () => {
  test('corrective work may have failure codes; preventive work has none', async () => {
    const site = await insertSite(fresh.db);
    const problem = await insertLookup(fresh.db, { category: 'failure_problem' });
    const cause = await insertLookup(fresh.db, { category: 'failure_cause' });
    const remedy = await insertLookup(fresh.db, { category: 'failure_remedy' });
    const codes = {
      failure_problem_id: problem.id,
      failure_cause_id: cause.id,
      failure_remedy_id: remedy.id,
    };
    expect(await insertWorkOrder(fresh.db, { site_id: site.id, ...codes })).toMatchObject(codes);
    expect(await insertWorkOrder(fresh.db, { site_id: site.id, kind: 'preventive' })).toMatchObject(
      {
        failure_problem_id: null,
        failure_cause_id: null,
        failure_remedy_id: null,
      },
    );
    for (const field of Object.keys(codes) as (keyof typeof codes)[]) {
      const err = await insertWorkOrder(fresh.db, {
        site_id: site.id,
        kind: 'preventive',
        [field]: codes[field],
      }).then(
        () => null,
        (e: unknown) => e,
      );
      expect(isCheckViolation(err, 'work_orders_failure_codes_check'), field).toBe(true);
    }
    const unknown = await insertWorkOrder(fresh.db, {
      site_id: site.id,
      failure_cause_id: '019a8c7e-0000-7000-8000-0000000000fa',
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(isForeignKeyViolation(unknown, 'work_orders_failure_cause_id_fkey')).toBe(true);
  });
});

describe('0011_parent_wo', () => {
  test('a follow-up points to a work order of its own site', async () => {
    const site = await insertSite(fresh.db);
    const other = await insertSite(fresh.db);
    const parent = await insertWorkOrder(fresh.db, { site_id: site.id, status: 'verified' });
    expect(
      await insertWorkOrder(fresh.db, { site_id: site.id, parent_wo_id: parent.id }),
    ).toMatchObject({ parent_wo_id: parent.id });
    const err = await insertWorkOrder(fresh.db, {
      site_id: other.id,
      parent_wo_id: parent.id,
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(isForeignKeyViolation(err, 'work_orders_parent_fkey')).toBe(true);
  });
});

describe('0013_pm', () => {
  const UNKNOWN_ID = '019a8c7e-0000-7000-8000-0000000000fc';

  /** Awaits `insert` and returns the error it throws, or null. */
  async function failure(insert: Promise<unknown>): Promise<unknown> {
    return insert.then(
      () => null,
      (e: unknown) => e,
    );
  }

  test('pm_templates: defaults; checklist is an array; name and op_id unique', async () => {
    const template = await insertPmTemplate(fresh.db);
    expect(template).toMatchObject({
      description: '',
      checklist: [],
      estimated_minutes: null,
      version: 1,
      archived_at: null,
      op_id: null,
    });
    const steps = [
      { label: 'Check the seal', is_required: true },
      { label: 'Grease the bearing', is_required: false },
    ];
    const withSteps = await insertPmTemplate(fresh.db, {
      checklist: JSON.stringify(steps),
      estimated_minutes: 45,
    });
    expect(withSteps).toMatchObject({ checklist: steps, estimated_minutes: 45 });

    const checks: [Partial<Insertable<PmTemplatesTable>>, string][] = [
      [{ name: '' }, 'pm_templates_name_check'],
      [{ checklist: JSON.stringify({ label: 'x' }) }, 'pm_templates_checklist_check'],
      [{ estimated_minutes: -1 }, 'pm_templates_estimated_minutes_check'],
    ];
    for (const [overrides, constraint] of checks) {
      const err = await failure(insertPmTemplate(fresh.db, overrides));
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }

    // Names stay unique across archived templates too.
    const opId = newId();
    const archived = await insertPmTemplate(fresh.db, { op_id: opId, archived_at: FACTORY_NOW });
    const uniques: [Partial<Insertable<PmTemplatesTable>>, string][] = [
      [{ name: template.name }, 'pm_templates_name_key'],
      [{ name: archived.name }, 'pm_templates_name_key'],
      [{ op_id: opId }, 'pm_templates_op_id_key'],
    ];
    for (const [overrides, constraint] of uniques) {
      const err = await failure(insertPmTemplate(fresh.db, overrides));
      expect(isUniqueViolation(err, constraint), constraint).toBe(true);
    }
  });

  test('pm_schedules: defaults; known values; references exist', async () => {
    const site = await insertSite(fresh.db);
    const asset = await insertAsset(fresh.db, { site_id: site.id });
    const template = await insertPmTemplate(fresh.db);
    const tech = await insertUser(fresh.db, { role: 'technician' });
    const refs = { site_id: site.id, asset_id: asset.id, template_id: template.id };
    expect(await insertPmSchedule(fresh.db, refs)).toMatchObject({
      trigger_type: 'calendar',
      recurrence: 'fixed',
      interval_count: 1,
      interval_unit: 'months',
      anchor_on: '2026-12-01',
      next_due_on: '2026-12-01',
      lead_days: 0,
      priority: 'medium',
      assignee_id: null,
      version: 1,
      archived_at: null,
      op_id: null,
    });
    expect(
      await insertPmSchedule(fresh.db, {
        ...refs,
        recurrence: 'floating',
        interval_count: 2,
        interval_unit: 'weeks',
        lead_days: 3,
        priority: 'high',
        assignee_id: tech.id,
      }),
    ).toMatchObject({
      recurrence: 'floating',
      interval_count: 2,
      interval_unit: 'weeks',
      lead_days: 3,
      priority: 'high',
      assignee_id: tech.id,
    });
    expect(
      (await insertPmSchedule(fresh.db, { ...refs, interval_unit: 'days' })).interval_unit,
    ).toBe('days');

    const checks: [Partial<Insertable<PmSchedulesTable>>, string][] = [
      // An unknown type also breaks the columns check of 0022, which PostgreSQL reports first.
      [{ trigger_type: 'usage' as never }, 'pm_schedules_trigger_columns_check'],
      [{ recurrence: 'once' as never }, 'pm_schedules_recurrence_check'],
      [{ interval_count: 0 }, 'pm_schedules_interval_count_check'],
      [{ interval_unit: 'years' as never }, 'pm_schedules_interval_unit_check'],
      [{ lead_days: -1 }, 'pm_schedules_lead_days_check'],
      [{ priority: 'urgent' as never }, 'pm_schedules_priority_check'],
    ];
    for (const [overrides, constraint] of checks) {
      const err = await failure(insertPmSchedule(fresh.db, { ...refs, ...overrides }));
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }

    const opId = newId();
    await insertPmSchedule(fresh.db, { ...refs, op_id: opId });
    expect(
      isUniqueViolation(
        await failure(insertPmSchedule(fresh.db, { ...refs, op_id: opId })),
        'pm_schedules_op_id_key',
      ),
    ).toBe(true);

    const fks: [Partial<Insertable<PmSchedulesTable>>, string][] = [
      [{ site_id: UNKNOWN_ID }, 'pm_schedules_site_id_fkey'],
      [{ template_id: UNKNOWN_ID }, 'pm_schedules_template_id_fkey'],
      [{ assignee_id: UNKNOWN_ID }, 'pm_schedules_assignee_id_fkey'],
      [{ asset_id: UNKNOWN_ID }, 'pm_schedules_asset_fkey'],
    ];
    for (const [overrides, constraint] of fks) {
      const err = await failure(insertPmSchedule(fresh.db, { ...refs, ...overrides }));
      expect(isForeignKeyViolation(err, constraint), constraint).toBe(true);
    }
  });

  test('pm_schedules: the asset must be in the same site', async () => {
    const site = await insertSite(fresh.db);
    const other = await insertSite(fresh.db);
    const asset = await insertAsset(fresh.db, { site_id: other.id });
    const template = await insertPmTemplate(fresh.db);
    const err = await failure(
      insertPmSchedule(fresh.db, {
        site_id: site.id,
        asset_id: asset.id,
        template_id: template.id,
      }),
    );
    expect(isForeignKeyViolation(err, 'pm_schedules_asset_fkey')).toBe(true);
  });

  test('work_orders: generated PM work is unique per schedule and due key', async () => {
    const site = await insertSite(fresh.db);
    const asset = await insertAsset(fresh.db, { site_id: site.id });
    const template = await insertPmTemplate(fresh.db);
    const schedule = await insertPmSchedule(fresh.db, {
      site_id: site.id,
      asset_id: asset.id,
      template_id: template.id,
    });
    const pm = {
      site_id: site.id,
      asset_id: asset.id,
      kind: 'preventive' as const,
      pm_schedule_id: schedule.id,
      pm_template_id: template.id,
    };
    expect(await insertWorkOrder(fresh.db, { ...pm, due_key: '2026-12-01' })).toMatchObject({
      pm_schedule_id: schedule.id,
      pm_template_id: template.id,
      due_key: '2026-12-01',
    });
    expect((await insertWorkOrder(fresh.db, { ...pm, due_key: '2027-01-01' })).due_key).toBe(
      '2027-01-01',
    );
    expect(
      isUniqueViolation(
        await failure(insertWorkOrder(fresh.db, { ...pm, due_key: '2026-12-01' })),
        'work_orders_pm_due_key',
      ),
    ).toBe(true);
    // Manual work, preventive or not, has none of the PM columns.
    expect(await insertWorkOrder(fresh.db, { site_id: site.id, kind: 'preventive' })).toMatchObject(
      { pm_schedule_id: null, pm_template_id: null, due_key: null },
    );
  });

  test('work_orders: PM columns together, on preventive work, of the same site', async () => {
    const site = await insertSite(fresh.db);
    const other = await insertSite(fresh.db);
    const asset = await insertAsset(fresh.db, { site_id: site.id });
    const template = await insertPmTemplate(fresh.db);
    const schedule = await insertPmSchedule(fresh.db, {
      site_id: site.id,
      asset_id: asset.id,
      template_id: template.id,
    });
    const full = {
      kind: 'preventive' as const,
      pm_schedule_id: schedule.id,
      pm_template_id: template.id,
      due_key: '2026-12-01',
    };
    const checks: Partial<Insertable<WorkOrdersTable>>[] = [
      { ...full, kind: 'corrective' },
      { ...full, due_key: null },
      { ...full, pm_template_id: null },
      { ...full, pm_schedule_id: null },
      { ...full, due_key: '' },
      { kind: 'preventive', due_key: '2026-12-01' },
    ];
    for (const overrides of checks) {
      const err = await failure(insertWorkOrder(fresh.db, { site_id: site.id, ...overrides }));
      expect(isCheckViolation(err, 'work_orders_pm_check'), JSON.stringify(overrides)).toBe(true);
    }

    const fks: [Partial<Insertable<WorkOrdersTable>>, string][] = [
      [{ site_id: other.id }, 'work_orders_pm_schedule_fkey'],
      [{ pm_schedule_id: UNKNOWN_ID }, 'work_orders_pm_schedule_fkey'],
      [{ pm_template_id: UNKNOWN_ID }, 'work_orders_pm_template_id_fkey'],
    ];
    for (const [overrides, constraint] of fks) {
      const err = await failure(
        insertWorkOrder(fresh.db, { site_id: site.id, ...full, ...overrides }),
      );
      expect(isForeignKeyViolation(err, constraint), constraint).toBe(true);
    }
  });
});

describe('0014_inventory', () => {
  const UNKNOWN_ID = '019a8c7e-0000-7000-8000-0000000000fd';

  /** Awaits `insert` and returns the error it throws, or null. */
  async function failure(insert: Promise<unknown>): Promise<unknown> {
    return insert.then(
      () => null,
      (e: unknown) => e,
    );
  }

  async function unitLookup() {
    return insertLookup(fresh.db, { category: 'unit' });
  }

  test('parts: defaults; code upper-case and unique, archived included; unit exists', async () => {
    const unit = await unitLookup();
    const part = await insertPart(fresh.db, { unit_id: unit.id });
    expect(part).toMatchObject({
      unit_id: unit.id,
      search_text: `${part.code}\n${part.name}`.toLowerCase(),
      version: 1,
      archived_at: null,
      op_id: null,
    });

    const checks: [Partial<Insertable<PartsTable>>, string][] = [
      [{ code: 'abc' }, 'parts_code_check'],
      [{ code: '-ABC' }, 'parts_code_check'],
      [{ code: 'A'.repeat(33) }, 'parts_code_check'],
      [{ name: '' }, 'parts_name_check'],
    ];
    for (const [overrides, constraint] of checks) {
      const err = await failure(insertPart(fresh.db, { unit_id: unit.id, ...overrides }));
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }

    const opId = newId();
    const archived = await insertPart(fresh.db, {
      unit_id: unit.id,
      op_id: opId,
      archived_at: FACTORY_NOW,
    });
    const uniques: [Partial<Insertable<PartsTable>>, string][] = [
      [{ code: part.code }, 'parts_code_key'],
      [{ code: archived.code }, 'parts_code_key'],
      [{ op_id: opId }, 'parts_op_id_key'],
    ];
    for (const [overrides, constraint] of uniques) {
      const err = await failure(insertPart(fresh.db, { unit_id: unit.id, ...overrides }));
      expect(isUniqueViolation(err, constraint), constraint).toBe(true);
    }

    expect(
      isForeignKeyViolation(
        await failure(insertPart(fresh.db, { unit_id: UNKNOWN_ID })),
        'parts_unit_id_fkey',
      ),
    ).toBe(true);
  });

  test('part_stock: one row per part and site; exact quantities; may go negative', async () => {
    const site = await insertSite(fresh.db);
    const part = await insertPart(fresh.db, { unit_id: (await unitLookup()).id });
    const stock = await insertPartStock(fresh.db, { part_id: part.id, site_id: site.id });
    expect(stock).toMatchObject({
      on_hand: 0,
      reorder_point: null,
      low_since: null,
      version: 1,
    });
    // numeric(14,3) round-trips exactly and comes back as a number (§6.1).
    const other = await insertSite(fresh.db);
    expect(
      await insertPartStock(fresh.db, {
        part_id: part.id,
        site_id: other.id,
        on_hand: -2.125,
        reorder_point: 10.5,
        low_since: FACTORY_NOW,
      }),
    ).toMatchObject({ on_hand: -2.125, reorder_point: 10.5, low_since: FACTORY_NOW });

    expect(
      isUniqueViolation(
        await failure(insertPartStock(fresh.db, { part_id: part.id, site_id: site.id })),
        'part_stock_part_site_key',
      ),
    ).toBe(true);

    const third = await insertSite(fresh.db);
    const checks: [Partial<Insertable<PartStockTable>>, string][] = [
      [{ reorder_point: -1 }, 'part_stock_reorder_point_check'],
      [{ low_since: FACTORY_NOW }, 'part_stock_low_since_check'],
    ];
    for (const [overrides, constraint] of checks) {
      const err = await failure(
        insertPartStock(fresh.db, { part_id: part.id, site_id: third.id, ...overrides }),
      );
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }

    const fks: [Partial<Insertable<PartStockTable>>, string][] = [
      [{ part_id: UNKNOWN_ID }, 'part_stock_part_id_fkey'],
      [{ site_id: UNKNOWN_ID }, 'part_stock_site_id_fkey'],
    ];
    for (const [overrides, constraint] of fks) {
      const err = await failure(
        insertPartStock(fresh.db, { part_id: part.id, site_id: third.id, ...overrides }),
      );
      expect(isForeignKeyViolation(err, constraint), constraint).toBe(true);
    }
  });

  test('asset_parts: links an existing asset and part once', async () => {
    const site = await insertSite(fresh.db);
    const asset = await insertAsset(fresh.db, { site_id: site.id });
    const part = await insertPart(fresh.db, { unit_id: (await unitLookup()).id });
    expect(await insertAssetPart(fresh.db, { asset_id: asset.id, part_id: part.id })).toEqual({
      asset_id: asset.id,
      part_id: part.id,
      created_at: FACTORY_NOW,
    });
    expect(
      isUniqueViolation(
        await failure(insertAssetPart(fresh.db, { asset_id: asset.id, part_id: part.id })),
        'asset_parts_pkey',
      ),
    ).toBe(true);
    const fks: [{ asset_id: string; part_id: string }, string][] = [
      [{ asset_id: UNKNOWN_ID, part_id: part.id }, 'asset_parts_asset_id_fkey'],
      [{ asset_id: asset.id, part_id: UNKNOWN_ID }, 'asset_parts_part_id_fkey'],
    ];
    for (const [values, constraint] of fks) {
      const err = await failure(insertAssetPart(fresh.db, values));
      expect(isForeignKeyViolation(err, constraint), constraint).toBe(true);
    }
  });

  test('stock_movements: each type with its sign, reason and work order', async () => {
    const site = await insertSite(fresh.db);
    const user = await insertUser(fresh.db);
    const part = await insertPart(fresh.db, { unit_id: (await unitLookup()).id });
    await insertPartStock(fresh.db, { part_id: part.id, site_id: site.id });
    const wo = await insertWorkOrder(fresh.db, { site_id: site.id });
    const refs = { part_id: part.id, site_id: site.id, user_id: user.id };

    expect(await insertStockMovement(fresh.db, { ...refs, quantity: 12.5 })).toMatchObject({
      movement_type: 'receive',
      quantity: 12.5,
      reason: null,
      wo_id: null,
      op_id: null,
      occurred_at: FACTORY_NOW,
    });
    const valid: Partial<Insertable<StockMovementsTable>>[] = [
      { movement_type: 'adjust', quantity: -0.001, reason: 'Counted' },
      { movement_type: 'adjust', quantity: 3, reason: 'Found in store' },
      { movement_type: 'consume', quantity: -2, wo_id: wo.id },
      { movement_type: 'return', quantity: 1, wo_id: wo.id },
    ];
    for (const overrides of valid) {
      expect(await insertStockMovement(fresh.db, { ...refs, ...overrides })).toMatchObject(
        overrides,
      );
    }

    const checks: [Partial<Insertable<StockMovementsTable>>, string][] = [
      [{ movement_type: 'transfer' as never }, 'stock_movements_type_check'],
      [{ quantity: 0 }, 'stock_movements_quantity_check'],
      [{ quantity: -1 }, 'stock_movements_quantity_check'],
      [{ movement_type: 'adjust', quantity: 0, reason: 'x' }, 'stock_movements_quantity_check'],
      [{ movement_type: 'consume', quantity: 1, wo_id: wo.id }, 'stock_movements_quantity_check'],
      [{ movement_type: 'return', quantity: -1, wo_id: wo.id }, 'stock_movements_quantity_check'],
      [{ movement_type: 'adjust', quantity: 1 }, 'stock_movements_reason_check'],
      [{ movement_type: 'adjust', quantity: 1, reason: '  ' }, 'stock_movements_reason_check'],
      [{ reason: 'Delivery' }, 'stock_movements_reason_check'],
      [{ movement_type: 'consume', quantity: -1 }, 'stock_movements_wo_check'],
      [{ movement_type: 'return', quantity: 1 }, 'stock_movements_wo_check'],
      [{ wo_id: wo.id }, 'stock_movements_wo_check'],
    ];
    for (const [overrides, constraint] of checks) {
      const err = await failure(insertStockMovement(fresh.db, { ...refs, ...overrides }));
      expect(isCheckViolation(err, constraint), JSON.stringify(overrides)).toBe(true);
    }

    // A retried command cannot write its movement twice.
    const opId = newId();
    await insertStockMovement(fresh.db, { ...refs, op_id: opId });
    expect(
      isUniqueViolation(
        await failure(insertStockMovement(fresh.db, { ...refs, op_id: opId })),
        'stock_movements_op_id_key',
      ),
    ).toBe(true);
  });

  test('stock_movements: stock row, work order of the same site and user must exist', async () => {
    const site = await insertSite(fresh.db);
    const other = await insertSite(fresh.db);
    const user = await insertUser(fresh.db);
    const part = await insertPart(fresh.db, { unit_id: (await unitLookup()).id });
    await insertPartStock(fresh.db, { part_id: part.id, site_id: site.id });
    await insertPartStock(fresh.db, { part_id: part.id, site_id: other.id });
    const otherWo = await insertWorkOrder(fresh.db, { site_id: other.id });
    const unstocked = await insertSite(fresh.db);
    const refs = { part_id: part.id, site_id: site.id, user_id: user.id };

    const fks: [Partial<Insertable<StockMovementsTable>>, string][] = [
      [{ site_id: unstocked.id }, 'stock_movements_stock_fkey'],
      [{ part_id: UNKNOWN_ID }, 'stock_movements_stock_fkey'],
      [{ user_id: UNKNOWN_ID }, 'stock_movements_user_id_fkey'],
      [{ movement_type: 'consume', quantity: -1, wo_id: otherWo.id }, 'stock_movements_wo_fkey'],
      [{ movement_type: 'consume', quantity: -1, wo_id: UNKNOWN_ID }, 'stock_movements_wo_fkey'],
    ];
    for (const [overrides, constraint] of fks) {
      const err = await failure(insertStockMovement(fresh.db, { ...refs, ...overrides }));
      expect(isForeignKeyViolation(err, constraint), constraint).toBe(true);
    }
  });
});

describe('0015_low_stock', () => {
  test('part_stock.notified_low_since starts empty; the low-stock index is partial', async () => {
    const site = await insertSite(fresh.db);
    const unit = await insertLookup(fresh.db, { category: 'unit' });
    const part = await insertPart(fresh.db, { unit_id: unit.id });
    const stock = await insertPartStock(fresh.db, { part_id: part.id, site_id: site.id });
    expect(stock.notified_low_since).toBeNull();
    const { rows } = await sql<{ indexdef: string }>`
      select indexdef from pg_indexes where indexname = 'part_stock_low_idx'
    `.execute(fresh.db);
    expect(rows[0]?.indexdef).toContain('WHERE (low_since IS NOT NULL)');
  });
});

describe('0016_notifications', () => {
  const UNKNOWN_ID = '019a8c7e-0000-7000-8000-0000000000fa';

  /** Awaits `insert` and returns the error it throws, or null. */
  async function failure(insert: Promise<unknown>): Promise<unknown> {
    return insert.then(
      () => null,
      (e: unknown) => e,
    );
  }

  test('notifications: defaults; known kinds and entity types; params is an object', async () => {
    const user = await insertUser(fresh.db);
    const site = await insertSite(fresh.db);
    const row = await insertNotification(fresh.db, { user_id: user.id, site_id: site.id });
    expect(row).toMatchObject({
      kind: 'wo_assigned',
      entity_type: 'work_order',
      params: { number: 'WO-000001', title: 'Pump leaking' },
      read_at: null,
    });
    const minimal = await fresh.db
      .insertInto('notifications')
      .values({
        id: newId(),
        user_id: user.id,
        kind: 'low_stock',
        entity_type: 'part',
        entity_id: newId(),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    expect(minimal.params).toEqual({});
    expect(minimal.site_id).toBeNull();

    const checks: [Record<string, unknown>, string][] = [
      [{ kind: 'wo_done' }, 'notifications_kind_check'],
      [{ entity_type: 'asset' }, 'notifications_entity_type_check'],
      [{ params: JSON.stringify([1]) }, 'notifications_params_check'],
    ];
    for (const [overrides, constraint] of checks) {
      const err = await failure(insertNotification(fresh.db, { user_id: user.id, ...overrides }));
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }
    const fks: [Record<string, unknown>, string][] = [
      [{ user_id: UNKNOWN_ID }, 'notifications_user_id_fkey'],
      [{ site_id: UNKNOWN_ID }, 'notifications_site_id_fkey'],
    ];
    for (const [overrides, constraint] of fks) {
      const err = await failure(insertNotification(fresh.db, { user_id: user.id, ...overrides }));
      expect(isForeignKeyViolation(err, constraint), constraint).toBe(true);
    }
  });
});

describe('0017_push', () => {
  const UNKNOWN_ID = '019a8c7e-0000-7000-8000-0000000000f9';

  /** Awaits `insert` and returns the error it throws, or null. */
  async function failure(insert: Promise<unknown>): Promise<unknown> {
    return insert.then(
      () => null,
      (e: unknown) => e,
    );
  }

  test('push_subscriptions: https endpoint, unique; base64url keys; deleted with the session', async () => {
    const user = await insertUser(fresh.db);
    const session = await insertSession(fresh.db, { user_id: user.id });
    const sub = await insertPushSubscription(fresh.db, { session_id: session.id });
    expect(sub.user_id).toBe(user.id);

    const checks: [Record<string, unknown>, string][] = [
      [{ endpoint: 'http://fcm.googleapis.com/x' }, 'push_subscriptions_endpoint_check'],
      [{ p256dh: 'not base64!' }, 'push_subscriptions_keys_check'],
      [{ auth: '' }, 'push_subscriptions_keys_check'],
    ];
    for (const [overrides, constraint] of checks) {
      const err = await failure(
        insertPushSubscription(fresh.db, { session_id: session.id, ...overrides }),
      );
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }
    const duplicate = await failure(
      insertPushSubscription(fresh.db, { session_id: session.id, endpoint: sub.endpoint }),
    );
    expect(isUniqueViolation(duplicate, 'push_subscriptions_endpoint_key')).toBe(true);
    const unknown = await failure(insertPushSubscription(fresh.db, { session_id: UNKNOWN_ID }));
    expect(isForeignKeyViolation(unknown)).toBe(true);

    await fresh.db.deleteFrom('sessions').where('id', '=', session.id).execute();
    const left = await fresh.db
      .selectFrom('push_subscriptions')
      .select('id')
      .where('id', '=', sub.id)
      .execute();
    expect(left).toEqual([]);
  });

  test('push_mutes: one row per user and known kind', async () => {
    const user = await insertUser(fresh.db);
    await insertPushMute(fresh.db, { user_id: user.id, kind: 'low_stock' });
    const again = await failure(insertPushMute(fresh.db, { user_id: user.id, kind: 'low_stock' }));
    expect(isUniqueViolation(again)).toBe(true);
    const unknownKind = await failure(
      insertPushMute(fresh.db, { user_id: user.id, kind: 'x' as 'low_stock' }),
    );
    expect(isCheckViolation(unknownKind, 'push_mutes_kind_check')).toBe(true);
    const unknownUser = await failure(insertPushMute(fresh.db, { user_id: UNKNOWN_ID }));
    expect(isForeignKeyViolation(unknownUser, 'push_mutes_user_id_fkey')).toBe(true);
  });

  test('notifications.pushed_at starts empty for new rows; the push index is partial', async () => {
    const user = await insertUser(fresh.db);
    const row = await insertNotification(fresh.db, { user_id: user.id });
    expect(row.pushed_at).toBeNull();
    const { rows } = await sql<{ indexdef: string }>`
      select indexdef from pg_indexes where indexname = 'notifications_push_idx'
    `.execute(fresh.db);
    expect(rows[0]?.indexdef).toContain('WHERE (pushed_at IS NULL)');
  });
});

describe('0018_sync_ops', () => {
  async function failure(insert: Promise<unknown>): Promise<unknown> {
    return insert.then(
      () => null,
      (e: unknown) => e,
    );
  }

  test('one row per op id; known types and results; an error exactly when rejected', async () => {
    const user = await insertUser(fresh.db);
    const base = {
      user_id: user.id,
      op_type: 'add_note' as const,
      wo_id: newId(),
      result: 'applied' as const,
      error: null,
      client_created_at: new Date('2026-11-18T08:00:00.000Z'),
    };
    const opId = newId();
    await fresh.db
      .insertInto('sync_ops')
      .values({ ...base, op_id: opId })
      .execute();
    const again = await failure(
      fresh.db
        .insertInto('sync_ops')
        .values({ ...base, op_id: opId })
        .execute(),
    );
    expect(isUniqueViolation(again)).toBe(true);
    await fresh.db
      .insertInto('sync_ops')
      .values({
        ...base,
        op_id: newId(),
        result: 'rejected',
        error: JSON.stringify({ code: 'WO_CLOSED', message: 'Closed.', details: {} }),
      })
      .execute();
    await fresh.db
      .insertInto('sync_ops')
      .values({ ...base, op_id: newId(), op_type: 'create_request', wo_id: null })
      .execute();

    const checks: [Record<string, unknown>, string][] = [
      [{ op_type: 'verify' }, 'sync_ops_op_type_check'],
      [{ result: 'duplicate' }, 'sync_ops_result_check'],
      [{ result: 'rejected', error: null }, 'sync_ops_error_check'],
      [{ error: JSON.stringify({ code: 'X' }) }, 'sync_ops_error_check'],
      [{ result: 'rejected', error: JSON.stringify(['x']) }, 'sync_ops_error_check'],
      [{ wo_id: null }, 'sync_ops_wo_check'],
      [{ op_type: 'create_request' }, 'sync_ops_wo_check'],
    ];
    for (const [overrides, constraint] of checks) {
      const err = await failure(
        fresh.db
          .insertInto('sync_ops')
          .values({ ...base, op_id: newId(), ...overrides } as never)
          .execute(),
      );
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }
    const unknownUser = await failure(
      fresh.db
        .insertInto('sync_ops')
        .values({ ...base, op_id: newId(), user_id: newId() })
        .execute(),
    );
    expect(isForeignKeyViolation(unknownUser, 'sync_ops_user_id_fkey')).toBe(true);
  });
});

describe('0019_telemetry', () => {
  async function failure(insert: Promise<unknown>): Promise<unknown> {
    return insert.then(
      () => null,
      (e: unknown) => e,
    );
  }

  async function sensorSetup() {
    const site = await insertSite(fresh.db);
    const asset = await insertAsset(fresh.db, { site_id: site.id });
    const sensor = await insertSensor(fresh.db, { site_id: site.id, asset_id: asset.id });
    return { site, asset, sensor };
  }

  test('sensors: defaults; key unique per asset, archived included; op_id unique', async () => {
    const { site, asset, sensor } = await sensorSetup();
    expect(sensor).toMatchObject({
      op_id: null,
      unit: 'bar',
      kind: 'gauge',
      last_value: null,
      last_at: null,
      version: 1,
      archived_at: null,
    });
    await fresh.db
      .updateTable('sensors')
      .set({ archived_at: FACTORY_NOW })
      .where('id', '=', sensor.id)
      .execute();
    const sameKey = await failure(
      insertSensor(fresh.db, {
        site_id: site.id,
        asset_id: asset.id,
        sensor_key: sensor.sensor_key,
      }),
    );
    expect(isUniqueViolation(sameKey, 'sensors_asset_key_key')).toBe(true);
    // The same key on another asset is a different sensor.
    const other = await insertAsset(fresh.db, { site_id: site.id });
    await insertSensor(fresh.db, {
      site_id: site.id,
      asset_id: other.id,
      sensor_key: sensor.sensor_key,
    });

    const opId = newId();
    await insertSensor(fresh.db, { site_id: site.id, asset_id: asset.id, op_id: opId });
    const sameOp = await failure(
      insertSensor(fresh.db, { site_id: site.id, asset_id: asset.id, op_id: opId }),
    );
    expect(isUniqueViolation(sameOp, 'sensors_op_id_key')).toBe(true);
  });

  test('sensors: the asset must exist in the same site', async () => {
    const { asset } = await sensorSetup();
    const otherSite = await insertSite(fresh.db);
    const wrongSite = await failure(
      insertSensor(fresh.db, { site_id: otherSite.id, asset_id: asset.id }),
    );
    expect(isForeignKeyViolation(wrongSite, 'sensors_asset_fkey')).toBe(true);
    const unknown = await failure(
      insertSensor(fresh.db, { site_id: otherSite.id, asset_id: newId() }),
    );
    expect(isForeignKeyViolation(unknown, 'sensors_asset_fkey')).toBe(true);
  });

  test('sensors: key format, unit, kind and the latest reading are checked', async () => {
    const { site, asset } = await sensorSetup();
    const counter = await insertSensor(fresh.db, {
      site_id: site.id,
      asset_id: asset.id,
      sensor_key: 'run_hours-2',
      unit: '°C',
      kind: 'counter',
      last_value: 12.5,
      last_at: FACTORY_NOW,
    });
    expect(counter).toMatchObject({ kind: 'counter', unit: '°C', last_value: 12.5 });
    await insertSensor(fresh.db, {
      site_id: site.id,
      asset_id: asset.id,
      sensor_key: 'a'.repeat(32),
      unit: 'u'.repeat(16),
    });

    const checks: [Record<string, unknown>, string][] = [
      [{ sensor_key: 'Pressure' }, 'sensors_key_check'],
      [{ sensor_key: '_pressure' }, 'sensors_key_check'],
      [{ sensor_key: 'a/b' }, 'sensors_key_check'],
      [{ sensor_key: '' }, 'sensors_key_check'],
      [{ sensor_key: 'a'.repeat(33) }, 'sensors_key_check'],
      [{ unit: '' }, 'sensors_unit_check'],
      [{ unit: ' bar' }, 'sensors_unit_check'],
      [{ unit: 'u'.repeat(17) }, 'sensors_unit_check'],
      [{ kind: 'meter' }, 'sensors_kind_check'],
      [{ last_value: 1 }, 'sensors_last_check'],
      [{ last_at: FACTORY_NOW }, 'sensors_last_check'],
      [{ last_value: Number.NaN, last_at: FACTORY_NOW }, 'sensors_last_check'],
      [{ last_value: Number.POSITIVE_INFINITY, last_at: FACTORY_NOW }, 'sensors_last_check'],
    ];
    for (const [overrides, constraint] of checks) {
      const err = await failure(
        insertSensor(fresh.db, { site_id: site.id, asset_id: asset.id, ...overrides } as never),
      );
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }
  });

  test('readings: one value per sensor and instant, milliseconds kept; finite values only', async () => {
    const { sensor } = await sensorSetup();
    const at = new Date('2026-11-20T10:00:00.123Z');
    await fresh.db
      .insertInto('readings')
      .values({ sensor_id: sensor.id, at, value: 4.2 })
      .execute();
    // A duplicate is ignored as ingestion does it: the first value wins.
    const dup = await fresh.db
      .insertInto('readings')
      .values({ sensor_id: sensor.id, at, value: 9.9 })
      .onConflict((oc) => oc.columns(['sensor_id', 'at']).doNothing())
      .executeTakeFirst();
    expect(dup.numInsertedOrUpdatedRows).toBe(0n);
    const rows = await fresh.db
      .selectFrom('readings')
      .selectAll()
      .where('sensor_id', '=', sensor.id)
      .execute();
    expect(rows).toEqual([{ sensor_id: sensor.id, at, value: 4.2 }]);

    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const err = await failure(
        fresh.db
          .insertInto('readings')
          .values({ sensor_id: sensor.id, at: new Date('2026-11-20T10:01:00Z'), value })
          .execute(),
      );
      expect(isCheckViolation(err, 'readings_value_check'), String(value)).toBe(true);
    }
    const unknown = await failure(
      fresh.db.insertInto('readings').values({ sensor_id: newId(), at, value: 1 }).execute(),
    );
    expect(isForeignKeyViolation(unknown, 'readings_sensor_id_fkey')).toBe(true);
  });

  test('reading_rollups: one row per sensor, period and bucket; consistent aggregates', async () => {
    const { sensor } = await sensorSetup();
    const base = {
      sensor_id: sensor.id,
      period: 'hour' as const,
      bucket_at: new Date('2026-11-20T10:00:00Z'),
      min: 1,
      max: 3,
      sum: 6,
      count: 3,
    };
    await fresh.db.insertInto('reading_rollups').values(base).execute();
    await fresh.db
      .insertInto('reading_rollups')
      .values({ ...base, period: 'day' })
      .execute();
    // Recomputing a bucket replaces it, as the rollup job does.
    await fresh.db
      .insertInto('reading_rollups')
      .values({ ...base, max: 5, sum: 11, count: 4 })
      .onConflict((oc) =>
        oc.columns(['sensor_id', 'period', 'bucket_at']).doUpdateSet((eb) => ({
          min: eb.ref('excluded.min'),
          max: eb.ref('excluded.max'),
          sum: eb.ref('excluded.sum'),
          count: eb.ref('excluded.count'),
        })),
      )
      .execute();
    const rows = await fresh.db
      .selectFrom('reading_rollups')
      .selectAll()
      .where('sensor_id', '=', sensor.id)
      .orderBy('period')
      .execute();
    expect(rows).toEqual([
      { ...base, period: 'day' },
      { ...base, max: 5, sum: 11, count: 4 },
    ]);

    const checks: [Record<string, unknown>, string][] = [
      [{ period: 'week' }, 'reading_rollups_period_check'],
      [{ count: 0 }, 'reading_rollups_values_check'],
      [{ min: 4, max: 3 }, 'reading_rollups_values_check'],
      [{ sum: Number.NaN }, 'reading_rollups_values_check'],
      [{ max: Number.POSITIVE_INFINITY }, 'reading_rollups_values_check'],
    ];
    for (const [overrides, constraint] of checks) {
      const err = await failure(
        fresh.db
          .insertInto('reading_rollups')
          .values({ ...base, bucket_at: new Date('2026-11-20T11:00:00Z'), ...overrides } as never)
          .execute(),
      );
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }
    const unknown = await failure(
      fresh.db
        .insertInto('reading_rollups')
        .values({ ...base, sensor_id: newId() })
        .execute(),
    );
    expect(isForeignKeyViolation(unknown, 'reading_rollups_sensor_id_fkey')).toBe(true);
  });
});

describe('0020_rollup_pending', () => {
  test('sensors.rollup_from is empty by default and indexed only where set', async () => {
    const site = await insertSite(fresh.db);
    const asset = await insertAsset(fresh.db, { site_id: site.id });
    const sensor = await insertSensor(fresh.db, { site_id: site.id, asset_id: asset.id });
    expect(sensor.rollup_from).toBeNull();
    const { rows } = await sql<{ indexdef: string }>`
      select indexdef from pg_indexes where indexname = 'sensors_rollup_idx'
    `.execute(fresh.db);
    expect(rows[0]?.indexdef).toContain('WHERE (rollup_from IS NOT NULL)');
  });
});

describe('0021_rules', () => {
  async function failure(insert: Promise<unknown>): Promise<unknown> {
    return insert.then(
      () => null,
      (e: unknown) => e,
    );
  }

  async function ruleSetup() {
    const site = await insertSite(fresh.db);
    const asset = await insertAsset(fresh.db, { site_id: site.id });
    const sensor = await insertSensor(fresh.db, { site_id: site.id, asset_id: asset.id });
    const rule = await insertRule(fresh.db, { site_id: site.id, sensor_id: sensor.id });
    return { site, asset, sensor, rule };
  }

  test('rules: defaults; op_id unique; the sensor must exist in the same site', async () => {
    const { site, sensor, rule } = await ruleSetup();
    expect(rule).toMatchObject({
      op_id: null,
      operator: '>',
      threshold: 8.5,
      duration_s: 0,
      hysteresis: 0,
      action: 'alert',
      wo_priority: null,
      pm_template_id: null,
      is_active: true,
      state: 'normal',
      pending_since: null,
      evaluated_at: null,
      version: 1,
      archived_at: null,
    });

    const opId = newId();
    await insertRule(fresh.db, { site_id: site.id, sensor_id: sensor.id, op_id: opId });
    const sameOp = await failure(
      insertRule(fresh.db, { site_id: site.id, sensor_id: sensor.id, op_id: opId }),
    );
    expect(isUniqueViolation(sameOp, 'rules_op_id_key')).toBe(true);

    const otherSite = await insertSite(fresh.db);
    const wrongSite = await failure(
      insertRule(fresh.db, { site_id: otherSite.id, sensor_id: sensor.id }),
    );
    expect(isForeignKeyViolation(wrongSite, 'rules_sensor_fkey')).toBe(true);
    const unknown = await failure(insertRule(fresh.db, { site_id: site.id, sensor_id: newId() }));
    expect(isForeignKeyViolation(unknown, 'rules_sensor_fkey')).toBe(true);
  });

  test('rules: condition, action and evaluation state are checked', async () => {
    const { site, sensor } = await ruleSetup();
    const template = await insertPmTemplate(fresh.db);
    const refs = { site_id: site.id, sensor_id: sensor.id };
    const at = new Date('2026-12-18T10:00:00Z');

    // Valid shapes: each operator, a long duration, work with and without a template, and
    // every state with its timestamps.
    for (const operator of ['>', '>=', '<', '<='] as const) {
      await insertRule(fresh.db, { ...refs, operator });
    }
    const condition = await insertRule(fresh.db, {
      ...refs,
      name: 'r'.repeat(200),
      threshold: -40,
      duration_s: 604_800,
      hysteresis: 0.5,
      action: 'alert_wo',
      wo_priority: 'high',
      pm_template_id: template.id,
    });
    expect(condition).toMatchObject({ action: 'alert_wo', pm_template_id: template.id });
    await insertRule(fresh.db, { ...refs, action: 'alert_wo', wo_priority: 'critical' });
    await insertRule(fresh.db, { ...refs, state: 'normal', evaluated_at: at });
    await insertRule(fresh.db, {
      ...refs,
      state: 'pending',
      pending_since: new Date('2026-12-18T09:55:00Z'),
      evaluated_at: at,
    });
    await insertRule(fresh.db, { ...refs, state: 'pending', pending_since: at, evaluated_at: at });
    await insertRule(fresh.db, { ...refs, state: 'firing', evaluated_at: at });

    const checks: [Record<string, unknown>, string][] = [
      [{ name: '' }, 'rules_name_check'],
      [{ name: ' Vibration' }, 'rules_name_check'],
      [{ name: 'r'.repeat(201) }, 'rules_name_check'],
      [{ operator: '=' }, 'rules_operator_check'],
      [{ threshold: Number.NaN }, 'rules_threshold_check'],
      [{ threshold: Number.NEGATIVE_INFINITY }, 'rules_threshold_check'],
      [{ duration_s: -1 }, 'rules_duration_check'],
      [{ duration_s: 604_801 }, 'rules_duration_check'],
      [{ hysteresis: -0.1 }, 'rules_hysteresis_check'],
      [{ hysteresis: Number.POSITIVE_INFINITY }, 'rules_hysteresis_check'],
      [{ action: 'wo' }, 'rules_action_check'],
      [{ action: 'alert_wo' }, 'rules_action_check'],
      [{ action: 'alert', wo_priority: 'high' }, 'rules_action_check'],
      [{ action: 'alert', pm_template_id: template.id }, 'rules_action_check'],
      [{ action: 'alert_wo', wo_priority: 'urgent' }, 'rules_action_check'],
      [{ state: 'cleared' }, 'rules_state_check'],
      [{ state: 'pending', evaluated_at: at }, 'rules_state_check'],
      [{ state: 'normal', pending_since: at, evaluated_at: at }, 'rules_state_check'],
      [{ state: 'firing', pending_since: at, evaluated_at: at }, 'rules_state_check'],
      [{ state: 'firing' }, 'rules_state_check'],
      [
        { state: 'pending', pending_since: new Date('2026-12-18T10:00:01Z'), evaluated_at: at },
        'rules_state_check',
      ],
    ];
    for (const [overrides, constraint] of checks) {
      const err = await failure(insertRule(fresh.db, { ...refs, ...overrides } as never));
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }
    const unknownTemplate = await failure(
      insertRule(fresh.db, {
        ...refs,
        action: 'alert_wo',
        wo_priority: 'low',
        pm_template_id: newId(),
      }),
    );
    expect(isForeignKeyViolation(unknownTemplate, 'rules_pm_template_id_fkey')).toBe(true);
  });

  test('rules: live rules of a sensor are indexed', async () => {
    const { rows } = await sql<{ indexdef: string }>`
      select indexdef from pg_indexes where indexname = 'rules_sensor_idx'
    `.execute(fresh.db);
    expect(rows[0]?.indexdef).toContain('WHERE (archived_at IS NULL)');
  });

  test('alerts: defaults; one uncleared alert per rule; a new episode after clearing', async () => {
    const { site, rule } = await ruleSetup();
    const refs = { site_id: site.id, rule_id: rule.id };
    const alert = await insertAlert(fresh.db, refs);
    expect(alert).toMatchObject({
      fired_at: FACTORY_NOW,
      value: 9.1,
      cleared_at: null,
      acknowledged_at: null,
      acknowledged_by: null,
      wo_id: null,
    });
    const second = await failure(insertAlert(fresh.db, refs));
    expect(isUniqueViolation(second, 'alerts_rule_open_key')).toBe(true);

    await fresh.db
      .updateTable('alerts')
      .set({ cleared_at: new Date('2026-12-18T11:00:00Z') })
      .where('id', '=', alert.id)
      .execute();
    await insertAlert(fresh.db, { ...refs, fired_at: new Date('2026-12-18T12:00:00Z') });
    // Other rules are independent.
    const other = await insertRule(fresh.db, { site_id: site.id, sensor_id: rule.sensor_id });
    await insertAlert(fresh.db, { site_id: site.id, rule_id: other.id });
  });

  test('alerts: rule and work order of the same site; checked values', async () => {
    const { site, rule } = await ruleSetup();
    const user = await insertUser(fresh.db);
    const wo = await insertWorkOrder(fresh.db, { site_id: site.id });
    const otherSite = await insertSite(fresh.db);
    const foreignWo = await insertWorkOrder(fresh.db, { site_id: otherSite.id });

    const linked = await insertAlert(fresh.db, {
      site_id: site.id,
      rule_id: rule.id,
      wo_id: wo.id,
      value: -3,
      cleared_at: FACTORY_NOW,
      acknowledged_at: FACTORY_NOW,
      acknowledged_by: user.id,
    });
    expect(linked).toMatchObject({ wo_id: wo.id, acknowledged_by: user.id });

    const wrongSite = await failure(
      insertAlert(fresh.db, { site_id: otherSite.id, rule_id: rule.id }),
    );
    expect(isForeignKeyViolation(wrongSite, 'alerts_rule_fkey')).toBe(true);
    const foreign = await failure(
      insertAlert(fresh.db, { site_id: site.id, rule_id: rule.id, wo_id: foreignWo.id }),
    );
    expect(isForeignKeyViolation(foreign, 'alerts_wo_fkey')).toBe(true);
    const unknownUser = await failure(
      insertAlert(fresh.db, {
        site_id: site.id,
        rule_id: rule.id,
        acknowledged_at: FACTORY_NOW,
        acknowledged_by: newId(),
      }),
    );
    expect(isForeignKeyViolation(unknownUser, 'alerts_acknowledged_by_fkey')).toBe(true);

    const checks: [Record<string, unknown>, string][] = [
      [{ value: Number.NaN }, 'alerts_value_check'],
      [{ value: Number.POSITIVE_INFINITY }, 'alerts_value_check'],
      [{ cleared_at: new Date(FACTORY_NOW.getTime() - 1) }, 'alerts_cleared_check'],
      [{ acknowledged_at: FACTORY_NOW }, 'alerts_acknowledged_check'],
      [{ acknowledged_by: user.id }, 'alerts_acknowledged_check'],
    ];
    for (const [overrides, constraint] of checks) {
      const err = await failure(
        insertAlert(fresh.db, {
          site_id: site.id,
          rule_id: rule.id,
          cleared_at: new Date('2026-12-18T13:00:00Z'),
          ...overrides,
        } as never),
      );
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }

    const { rows } = await sql<{ indexname: string; indexdef: string }>`
      select indexname, indexdef from pg_indexes
      where indexname in ('alerts_rule_open_key', 'alerts_unacknowledged_idx')
      order by indexname
    `.execute(fresh.db);
    expect(rows.map((r) => r.indexdef)).toEqual([
      expect.stringContaining('WHERE (cleared_at IS NULL)'),
      expect.stringContaining('WHERE (acknowledged_at IS NULL)'),
    ]);
  });

  test('work_orders.alert_id: one system WO per alert, same site, never PM schedule work', async () => {
    const { site, asset, rule } = await ruleSetup();
    const alert = await insertAlert(fresh.db, { site_id: site.id, rule_id: rule.id });
    const wo = await insertWorkOrder(fresh.db, { site_id: site.id, alert_id: alert.id });
    expect(wo.alert_id).toBe(alert.id);
    expect((await insertWorkOrder(fresh.db, { site_id: site.id })).alert_id).toBeNull();

    const again = await failure(
      insertWorkOrder(fresh.db, { site_id: site.id, alert_id: alert.id }),
    );
    expect(isUniqueViolation(again, 'work_orders_alert_key')).toBe(true);

    // An alert without a work order yet, so only the site can be wrong.
    const otherRule = await insertRule(fresh.db, { site_id: site.id, sensor_id: rule.sensor_id });
    const unused = await insertAlert(fresh.db, { site_id: site.id, rule_id: otherRule.id });
    const otherSite = await insertSite(fresh.db);
    const wrongSite = await failure(
      insertWorkOrder(fresh.db, { site_id: otherSite.id, alert_id: unused.id }),
    );
    expect(isForeignKeyViolation(wrongSite, 'work_orders_alert_fkey')).toBe(true);

    await fresh.db
      .updateTable('alerts')
      .set({ cleared_at: FACTORY_NOW })
      .where('id', '=', alert.id)
      .execute();
    const user = await insertUser(fresh.db);
    const template = await insertPmTemplate(fresh.db);
    const schedule = await insertPmSchedule(fresh.db, {
      site_id: site.id,
      asset_id: asset.id,
      template_id: template.id,
    });
    const next = await insertAlert(fresh.db, { site_id: site.id, rule_id: rule.id });
    const byUser = await failure(
      insertWorkOrder(fresh.db, { site_id: site.id, alert_id: next.id, created_by: user.id }),
    );
    expect(isCheckViolation(byUser, 'work_orders_alert_check')).toBe(true);
    const pm = await failure(
      insertWorkOrder(fresh.db, {
        site_id: site.id,
        asset_id: asset.id,
        kind: 'preventive',
        alert_id: next.id,
        pm_schedule_id: schedule.id,
        pm_template_id: template.id,
        due_key: '2026-12-01',
      }),
    );
    expect(isCheckViolation(pm, 'work_orders_alert_check')).toBe(true);
  });
});

describe('0022_meter_pm', () => {
  async function failure(insert: Promise<unknown>): Promise<unknown> {
    return insert.then(
      () => null,
      (e: unknown) => e,
    );
  }

  /** A site, an asset with a counter, and the columns of a meter schedule. */
  async function meterSetup() {
    const site = await insertSite(fresh.db);
    const asset = await insertAsset(fresh.db, { site_id: site.id });
    const sensor = await insertSensor(fresh.db, {
      site_id: site.id,
      asset_id: asset.id,
      kind: 'counter',
    });
    const template = await insertPmTemplate(fresh.db);
    const meter = {
      site_id: site.id,
      asset_id: asset.id,
      template_id: template.id,
      trigger_type: 'meter' as const,
      interval_count: null,
      interval_unit: null,
      anchor_on: null,
      next_due_on: null,
      sensor_id: sensor.id,
      meter_interval: 500,
      next_due_value: 1500.25,
    };
    return { site, asset, sensor, template, meter };
  }

  test('a meter schedule keeps its sensor, interval and due reading exactly', async () => {
    const { meter } = await meterSetup();
    expect(await insertPmSchedule(fresh.db, meter)).toMatchObject({
      trigger_type: 'meter',
      lead_days: 0,
      sensor_id: meter.sensor_id,
      meter_interval: 500,
      next_due_value: 1500.25,
      next_due_on: null,
    });
  });

  test('each trigger has exactly its own columns; meter PM has no lead time', async () => {
    const { site, asset, template, meter } = await meterSetup();
    const calendar = { site_id: site.id, asset_id: asset.id, template_id: template.id };
    const checks: [Partial<Insertable<PmSchedulesTable>>, string][] = [
      [{ ...meter, anchor_on: '2026-12-01' }, 'pm_schedules_trigger_columns_check'],
      [{ ...meter, next_due_value: null }, 'pm_schedules_trigger_columns_check'],
      [{ ...meter, lead_days: 2 }, 'pm_schedules_trigger_columns_check'],
      [{ ...meter, meter_interval: 0 }, 'pm_schedules_meter_interval_check'],
      [{ ...calendar, sensor_id: meter.sensor_id }, 'pm_schedules_trigger_columns_check'],
      [{ ...calendar, next_due_on: null }, 'pm_schedules_trigger_columns_check'],
    ];
    for (const [values, constraint] of checks) {
      const err = await failure(
        insertPmSchedule(fresh.db, values as Parameters<typeof insertPmSchedule>[1]),
      );
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }
  });

  test("the sensor must belong to the schedule's asset", async () => {
    const { site, meter } = await meterSetup();
    const otherAsset = await insertAsset(fresh.db, { site_id: site.id });
    const err = await failure(insertPmSchedule(fresh.db, { ...meter, asset_id: otherAsset.id }));
    expect(isForeignKeyViolation(err, 'pm_schedules_sensor_fkey')).toBe(true);
  });
});

describe('0023_backup_notifications', () => {
  /** Awaits `insert` and returns the error it throws, or null. */
  async function failure(insert: Promise<unknown>): Promise<unknown> {
    return insert.then(
      () => null,
      (e: unknown) => e,
    );
  }

  test('a backup_failed notification of a backup run, of no site; mutable for push', async () => {
    const user = await insertUser(fresh.db, { role: 'admin' });
    const row = await insertNotification(fresh.db, {
      user_id: user.id,
      site_id: null,
      kind: 'backup_failed',
      entity_type: 'backup',
      entity_id: newId(),
      params: JSON.stringify({ reason: 'not enough free space' }),
    });
    expect(row).toMatchObject({ kind: 'backup_failed', entity_type: 'backup', site_id: null });
    await fresh.db
      .insertInto('push_mutes')
      .values({ user_id: user.id, kind: 'backup_failed' })
      .execute();

    // The earlier kinds and entity types are still accepted; unknown ones still are not.
    expect((await insertNotification(fresh.db, { user_id: user.id })).kind).toBe('wo_assigned');
    const checks: [Record<string, unknown>, string][] = [
      [{ kind: 'backup_done' }, 'notifications_kind_check'],
      [{ entity_type: 'backups' }, 'notifications_entity_type_check'],
    ];
    for (const [overrides, constraint] of checks) {
      const err = await failure(insertNotification(fresh.db, { user_id: user.id, ...overrides }));
      expect(isCheckViolation(err, constraint), constraint).toBe(true);
    }
    const mute = await failure(
      fresh.db
        .insertInto('push_mutes')
        .values({ user_id: user.id, kind: 'backup_done' as 'backup_failed' })
        .execute(),
    );
    expect(isCheckViolation(mute, 'push_mutes_kind_check')).toBe(true);
  });
});

describe('0024_oidc', () => {
  async function failure(insert: Promise<unknown>): Promise<unknown> {
    return insert.then(
      () => null,
      (e: unknown) => e,
    );
  }

  test('users may have no password and one SSO identity, both parts or none', async () => {
    const noPassword = await insertUser(fresh.db, { password_hash: null });
    expect(noPassword.password_hash).toBeNull();
    expect(noPassword).toMatchObject({ oidc_issuer: null, oidc_subject: null });
    expect(
      isCheckViolation(
        await failure(insertUser(fresh.db, { password_hash: '' })),
        'users_password_hash_check',
      ),
    ).toBe(true);

    const issuer = 'https://login.example.test/realms/plant';
    const linked = await insertUser(fresh.db, { oidc_issuer: issuer, oidc_subject: 'abc' });
    expect(linked).toMatchObject({ oidc_issuer: issuer, oidc_subject: 'abc' });
    // The same subject at another issuer is another identity.
    await insertUser(fresh.db, { oidc_issuer: `${issuer}-2`, oidc_subject: 'abc' });
    expect(
      isUniqueViolation(
        await failure(insertUser(fresh.db, { oidc_issuer: issuer, oidc_subject: 'abc' })),
        'users_oidc_identity_key',
      ),
    ).toBe(true);
    for (const overrides of [
      { oidc_issuer: issuer },
      { oidc_subject: 'x' },
      { oidc_issuer: '', oidc_subject: 'x' },
      { oidc_issuer: issuer, oidc_subject: '' },
    ]) {
      const err = await failure(insertUser(fresh.db, overrides));
      expect(isCheckViolation(err, 'users_oidc_identity_check'), JSON.stringify(overrides)).toBe(
        true,
      );
    }
  });

  test('sessions record how they were opened, password by default', async () => {
    const user = await insertUser(fresh.db);
    const session = await insertSession(fresh.db, { user_id: user.id });
    expect(session.auth_method).toBe('password');
    expect(
      (await insertSession(fresh.db, { user_id: user.id, auth_method: 'oidc' })).auth_method,
    ).toBe('oidc');
    const err = await failure(
      insertSession(fresh.db, { user_id: user.id, auth_method: 'saml' as 'oidc' }),
    );
    expect(isCheckViolation(err, 'sessions_auth_method_check')).toBe(true);
  });
});

describe('0025_user_locale, 0026_more_locales', () => {
  test('users have no language until they choose a shipped one', async () => {
    expect((await insertUser(fresh.db)).locale).toBeNull();
    for (const locale of LOCALES) {
      expect((await insertUser(fresh.db, { locale })).locale).toBe(locale);
    }
    const err = await insertUser(fresh.db, { locale: 'xx' as 'it' }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(isCheckViolation(err, 'users_locale_check')).toBe(true);
  });
});
