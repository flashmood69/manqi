// Test data factories (ARCHITECTURE §15): each inserts one valid row with sensible defaults;
// pass `overrides` for the fields a test cares about. Ids are UUIDv7 from newId(), times are
// fixed. Add a factory with the migration that creates a table.

import { createHash } from 'node:crypto';
import type { Insertable, Selectable } from 'kysely';
import type { Db } from '../src/server/db/connection.ts';
import type {
  ApiKeySitesTable,
  ApiKeysTable,
  AssetsTable,
  AssetTypesTable,
  AuditEventsTable,
  FilesTable,
  JobStateTable,
  LookupsTable,
  SessionsTable,
  SettingsTable,
  SitesTable,
  UserSitesTable,
  UsersTable,
} from '../src/server/db/schema.ts';
import { newId } from '../src/shared/ids.ts';

/** The time factories use when a test does not pass one. */
export const FACTORY_NOW = new Date('2026-11-14T10:00:00.000Z');

export async function insertSetting(
  db: Db,
  overrides: Partial<Insertable<SettingsTable>> = {},
): Promise<Selectable<SettingsTable>> {
  return db
    .insertInto('settings')
    .values({
      setting_key: `test.setting_${newId().slice(-12)}`,
      setting_value: JSON.stringify(true),
      updated_at: FACTORY_NOW,
      ...overrides,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function insertJobState(
  db: Db,
  overrides: Partial<Insertable<JobStateTable>> = {},
): Promise<Selectable<JobStateTable>> {
  return db
    .insertInto('job_state')
    .values({
      job_name: `test.job_${newId().slice(-12)}`,
      last_started_at: FACTORY_NOW,
      last_finished_at: FACTORY_NOW,
      last_status: 'succeeded',
      last_error: null,
      ...overrides,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function insertAuditEvent(
  db: Db,
  overrides: Partial<Insertable<AuditEventsTable>> = {},
): Promise<Selectable<AuditEventsTable>> {
  return db
    .insertInto('audit_events')
    .values({
      id: newId(),
      occurred_at: FACTORY_NOW,
      actor_type: 'system',
      actor_id: null,
      action: 'test.action',
      entity_type: 'test',
      entity_id: newId(),
      site_id: null,
      details: JSON.stringify({}),
      ...overrides,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function insertFile(
  db: Db,
  overrides: Partial<Insertable<FilesTable>> = {},
): Promise<Selectable<FilesTable>> {
  const id = overrides.id ?? newId();
  return db
    .insertInto('files')
    .values({
      id,
      storage_path: `test/${id}.jpg`,
      mime_type: 'image/jpeg',
      size_bytes: 1024,
      sha256: 'a'.repeat(64),
      owner_type: null,
      owner_id: null,
      site_id: null,
      uploaded_by: null,
      created_at: FACTORY_NOW,
      updated_at: FACTORY_NOW,
      ...overrides,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** A unique suffix for codes, emails and prefixes in factories. */
function unique(): string {
  return newId().slice(-12).replace('-', '');
}

export async function insertSite(
  db: Db,
  overrides: Partial<Insertable<SitesTable>> = {},
): Promise<Selectable<SitesTable>> {
  const suffix = unique().toUpperCase();
  return db
    .insertInto('sites')
    .values({
      id: newId(),
      code: `S${suffix}`,
      name: `Site ${suffix}`,
      time_zone: 'Europe/Rome',
      created_at: FACTORY_NOW,
      updated_at: FACTORY_NOW,
      ...overrides,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** A user whose password hash is a placeholder: it never verifies. */
export async function insertUser(
  db: Db,
  overrides: Partial<Insertable<UsersTable>> = {},
): Promise<Selectable<UsersTable>> {
  const suffix = unique();
  return db
    .insertInto('users')
    .values({
      id: newId(),
      email: `user-${suffix}@example.test`,
      name: `User ${suffix}`,
      role: 'technician',
      password_hash: 'test-placeholder-hash',
      created_at: FACTORY_NOW,
      updated_at: FACTORY_NOW,
      ...overrides,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function insertUserSite(
  db: Db,
  values: Pick<Insertable<UserSitesTable>, 'user_id' | 'site_id'> &
    Partial<Insertable<UserSitesTable>>,
): Promise<Selectable<UserSitesTable>> {
  return db
    .insertInto('user_sites')
    .values({ created_at: FACTORY_NOW, ...values })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function insertSession(
  db: Db,
  values: Pick<Insertable<SessionsTable>, 'user_id'> & Partial<Insertable<SessionsTable>>,
): Promise<Selectable<SessionsTable>> {
  return db
    .insertInto('sessions')
    .values({
      id: newId(),
      token_hash: createHash('sha256').update(newId()).digest('hex'),
      created_at: FACTORY_NOW,
      last_seen_at: FACTORY_NOW,
      expires_at: new Date(FACTORY_NOW.getTime() + 14 * 24 * 60 * 60 * 1000),
      ...values,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function insertApiKey(
  db: Db,
  values: Pick<Insertable<ApiKeysTable>, 'created_by'> & Partial<Insertable<ApiKeysTable>>,
): Promise<Selectable<ApiKeysTable>> {
  return db
    .insertInto('api_keys')
    .values({
      id: newId(),
      name: 'Test device',
      prefix: unique().slice(-8),
      key_hash: createHash('sha256').update(newId()).digest('hex'),
      created_at: FACTORY_NOW,
      updated_at: FACTORY_NOW,
      ...values,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function insertApiKeySite(
  db: Db,
  values: Insertable<ApiKeySitesTable>,
): Promise<Selectable<ApiKeySitesTable>> {
  return db.insertInto('api_key_sites').values(values).returningAll().executeTakeFirstOrThrow();
}

export async function insertLookup(
  db: Db,
  overrides: Partial<Insertable<LookupsTable>> = {},
): Promise<Selectable<LookupsTable>> {
  const suffix = unique().toUpperCase();
  return db
    .insertInto('lookups')
    .values({
      id: newId(),
      category: 'criticality',
      code: `L${suffix}`,
      label: `Lookup ${suffix}`,
      created_at: FACTORY_NOW,
      updated_at: FACTORY_NOW,
      ...overrides,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function insertAssetType(
  db: Db,
  overrides: Partial<Insertable<AssetTypesTable>> = {},
): Promise<Selectable<AssetTypesTable>> {
  const suffix = unique().toUpperCase();
  return db
    .insertInto('asset_types')
    .values({
      id: newId(),
      code: `T${suffix}`,
      name: `Type ${suffix}`,
      created_at: FACTORY_NOW,
      updated_at: FACTORY_NOW,
      ...overrides,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function insertAsset(
  db: Db,
  values: Pick<Insertable<AssetsTable>, 'site_id'> & Partial<Insertable<AssetsTable>>,
): Promise<Selectable<AssetsTable>> {
  const suffix = unique().toUpperCase();
  return db
    .insertInto('assets')
    .values({
      id: newId(),
      kind: 'equipment',
      code: `A${suffix}`,
      name: `Asset ${suffix}`,
      created_at: FACTORY_NOW,
      updated_at: FACTORY_NOW,
      ...values,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}
