// Test data factories (ARCHITECTURE §15): each inserts one valid row with sensible defaults;
// pass `overrides` for the fields a test cares about. Ids are UUIDv7 from newId(), times are
// fixed. Add a factory with the migration that creates a table.

import type { Insertable, Selectable } from 'kysely';
import type { Db } from '../src/server/db/connection.ts';
import type {
  AuditEventsTable,
  FilesTable,
  JobStateTable,
  SettingsTable,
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
