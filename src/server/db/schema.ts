// Hand-written Kysely table types, kept in sync with the migrations (ARCHITECTURE §6.4).
// Tables are added with the migration that creates them.
//
// jsonb columns are written as JSON text (`JSON.stringify(value)`): `pg` would turn a
// JavaScript array into a PostgreSQL array instead of JSON.

import type { ColumnType, Generated } from 'kysely';

/** A column with a database default: optional on insert. */
type WithDefault<T> = ColumnType<T, T | undefined, T>;

export type Database = {
  settings: SettingsTable;
  job_state: JobStateTable;
  audit_events: AuditEventsTable;
  files: FilesTable;
};

export type SettingsTable = {
  setting_key: string;
  /** Any JSON value; written as JSON text. */
  setting_value: ColumnType<unknown, string, string>;
  updated_at: WithDefault<Date>;
};

export type JobStatus = 'running' | 'succeeded' | 'failed';

export type JobStateTable = {
  job_name: string;
  last_started_at: Date | null;
  last_finished_at: Date | null;
  last_status: JobStatus | null;
  last_error: string | null;
};

export type AuditActorType = 'user' | 'api_key' | 'system';

export type AuditEventsTable = {
  id: Generated<string>;
  occurred_at: WithDefault<Date>;
  actor_type: AuditActorType;
  /** Null exactly when `actor_type` is `system`. */
  actor_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  site_id: string | null;
  details: ColumnType<Record<string, unknown>, string | undefined, string>;
};

export type FileMimeType = 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';

export type FilesTable = {
  id: string;
  storage_path: string;
  mime_type: FileMimeType;
  size_bytes: number;
  sha256: string;
  owner_type: string | null;
  owner_id: string | null;
  site_id: string | null;
  uploaded_by: string | null;
  created_at: WithDefault<Date>;
  updated_at: WithDefault<Date>;
  archived_at: Date | null;
};
