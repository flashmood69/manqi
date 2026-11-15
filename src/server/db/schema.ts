// Hand-written Kysely table types, kept in sync with the migrations (ARCHITECTURE §6.4).
// Tables are added with the migration that creates them.
//
// jsonb columns are written as JSON text (`JSON.stringify(value)`): `pg` would turn a
// JavaScript array into a PostgreSQL array instead of JSON.

import type { ColumnType, Generated } from 'kysely';
import type { UserRole } from '../../shared/domain/permissions.ts';
import type { AssetKind, AssetStatus } from '../../shared/schemas/assets.ts';
import type { LookupCategory } from '../../shared/schemas/lookups.ts';

/** A column with a database default: optional on insert. */
type WithDefault<T> = ColumnType<T, T | undefined, T>;

export type Database = {
  settings: SettingsTable;
  job_state: JobStateTable;
  audit_events: AuditEventsTable;
  files: FilesTable;
  sites: SitesTable;
  users: UsersTable;
  user_sites: UserSitesTable;
  sessions: SessionsTable;
  api_keys: ApiKeysTable;
  api_key_sites: ApiKeySitesTable;
  lookups: LookupsTable;
  asset_types: AssetTypesTable;
  assets: AssetsTable;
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

export type SitesTable = {
  id: string;
  /** Idempotency key of the create request (0003). */
  op_id: WithDefault<string | null>;
  /** Upper-case. */
  code: string;
  name: string;
  /** IANA time zone, e.g. `Europe/Rome`. */
  time_zone: string;
  version: WithDefault<number>;
  created_at: WithDefault<Date>;
  updated_at: WithDefault<Date>;
  archived_at: Date | null;
};

export type { UserRole };

export type UsersTable = {
  id: string;
  /** Idempotency key of the create request (0003). */
  op_id: WithDefault<string | null>;
  /** Lower-case. */
  email: string;
  name: string;
  role: UserRole;
  password_hash: string;
  /** Set by an admin's temporary password: the user must change it at next login. */
  is_password_temporary: WithDefault<boolean>;
  disabled_at: Date | null;
  version: WithDefault<number>;
  created_at: WithDefault<Date>;
  updated_at: WithDefault<Date>;
};

/** Sites of site-scoped users. Admins are global and need no rows. */
export type UserSitesTable = {
  user_id: string;
  site_id: string;
  created_at: WithDefault<Date>;
};

export type SessionsTable = {
  id: Generated<string>;
  /** SHA-256 (hex) of the opaque session id in the cookie; the id itself is never stored. */
  token_hash: string;
  user_id: string;
  created_at: WithDefault<Date>;
  last_seen_at: WithDefault<Date>;
  expires_at: Date;
};

export type ApiKeysTable = {
  id: Generated<string>;
  /** Idempotency key of the create request (0004). */
  op_id: WithDefault<string | null>;
  name: string;
  /** 8 characters `[a-z0-9]`: the `<prefix>` of `mq_<prefix>_<secret>` and the MQTT username. */
  prefix: string;
  /** SHA-256 (hex) of the full key. */
  key_hash: string;
  created_by: string;
  created_at: WithDefault<Date>;
  updated_at: WithDefault<Date>;
  revoked_at: Date | null;
  last_used_at: Date | null;
};

/** Sites an API key may act on (DECISIONS A-23). */
export type ApiKeySitesTable = {
  api_key_id: string;
  site_id: string;
};

export type { LookupCategory };

/** Global (not per-site) configurable codes (DECISIONS A-24). */
export type LookupsTable = {
  id: string;
  /** Idempotency key of the create request (0003). */
  op_id: WithDefault<string | null>;
  category: LookupCategory;
  /** Upper-case; unique per category, archived rows included. */
  code: string;
  label: string;
  sort_order: WithDefault<number>;
  version: WithDefault<number>;
  created_at: WithDefault<Date>;
  updated_at: WithDefault<Date>;
  archived_at: Date | null;
};

export type { AssetKind, AssetStatus };

/** Global asset classifications with their custom field definitions (0005). */
export type AssetTypesTable = {
  id: string;
  op_id: WithDefault<string | null>;
  /** Upper-case; unique, archived rows included. */
  code: string;
  name: string;
  /** JSON array, validated by the shared zod schema; written as JSON text. */
  field_defs: ColumnType<unknown[], string | undefined, string>;
  /** A `work_category` lookup, preselected on requests for assets of this type (B-30). */
  default_work_category_id: string | null;
  version: WithDefault<number>;
  created_at: WithDefault<Date>;
  updated_at: WithDefault<Date>;
  archived_at: Date | null;
};

/** The asset tree of each site (0005). */
export type AssetsTable = {
  id: string;
  op_id: WithDefault<string | null>;
  site_id: string;
  /** Same site as the asset (composite foreign key). */
  parent_id: string | null;
  kind: AssetKind;
  type_id: string | null;
  /** B-23 format; unique in the installation, archived rows included (B-31). */
  code: string;
  name: string;
  status: WithDefault<AssetStatus>;
  /** A `criticality` lookup. */
  criticality_id: string | null;
  /** JSON object keyed by field definition; written as JSON text. */
  custom_fields: ColumnType<Record<string, unknown>, string | undefined, string>;
  search_text: WithDefault<string>;
  version: WithDefault<number>;
  created_at: WithDefault<Date>;
  updated_at: WithDefault<Date>;
  archived_at: Date | null;
};
