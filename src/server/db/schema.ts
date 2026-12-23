// Hand-written Kysely table types, kept in sync with the migrations (ARCHITECTURE §6.4).
// Tables are added with the migration that creates them.
//
// jsonb columns are written as JSON text (`JSON.stringify(value)`): `pg` would turn a
// JavaScript array into a PostgreSQL array instead of JSON.

import type { ColumnType, Generated } from 'kysely';
import type { UserRole } from '../../shared/domain/permissions.ts';
import type { FileMimeType } from '../../shared/files.ts';
import type { Locale } from '../../shared/i18n/locales.ts';
import type { AssetKind, AssetStatus } from '../../shared/schemas/assets.ts';
import type { StockMovementType } from '../../shared/schemas/inventory.ts';
import type { LookupCategory } from '../../shared/schemas/lookups.ts';
import type {
  NotificationEntity,
  NotificationKind,
  NotificationParams,
} from '../../shared/schemas/notifications.ts';
import type { PmIntervalUnit, PmRecurrence, PmTriggerType } from '../../shared/schemas/pm.ts';
import type { RequestSource, RequestStatus } from '../../shared/schemas/requests.ts';
import type { RuleAction, RuleOperator, RuleState } from '../../shared/schemas/rules.ts';
import type { SyncOpError, SyncOpType, SyncStoredResult } from '../../shared/schemas/sync.ts';
import type { RollupPeriod, SensorKind } from '../../shared/schemas/telemetry.ts';
import type {
  ChecklistResult,
  WoEventType,
  WoHoldReason,
  WoKind,
  WoPriority,
  WoStatus,
} from '../../shared/schemas/work-orders.ts';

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
  work_requests: WorkRequestsTable;
  request_routes: RequestRoutesTable;
  work_orders: WorkOrdersTable;
  wo_checklist_items: WoChecklistItemsTable;
  wo_events: WoEventsTable;
  pm_templates: PmTemplatesTable;
  pm_schedules: PmSchedulesTable;
  parts: PartsTable;
  part_stock: PartStockTable;
  asset_parts: AssetPartsTable;
  stock_movements: StockMovementsTable;
  notifications: NotificationsTable;
  push_subscriptions: PushSubscriptionsTable;
  push_mutes: PushMutesTable;
  sync_ops: SyncOpsTable;
  sensors: SensorsTable;
  readings: ReadingsTable;
  reading_rollups: ReadingRollupsTable;
  rules: RulesTable;
  alerts: AlertsTable;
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
  /** Takes reports through the public portal (0007, B-05). */
  is_portal_enabled: WithDefault<boolean>;
  /** Also takes portal reports without a scanned label (0007, B-28). */
  is_portal_without_qr: WithDefault<boolean>;
  /** scrypt hash of the site PIN for reports without a label (0007, B-05); null: no PIN. */
  portal_pin_hash: WithDefault<string | null>;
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
  /** Null for a user without a password (auto-provisioned through SSO, 0024, B-103). */
  password_hash: string | null;
  /** Set by an admin's temporary password: the user must change it at next login. */
  is_password_temporary: WithDefault<boolean>;
  disabled_at: Date | null;
  /** OIDC identity the user is bound to (both or neither, unique together; 0024, B-103). */
  oidc_issuer: WithDefault<string | null>;
  oidc_subject: WithDefault<string | null>;
  /** The UI language the user chose; null: the browser's (0025, B-114). */
  locale: WithDefault<Locale | null>;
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
  /** How the session was opened (0024, B-103 point 7). */
  auth_method: WithDefault<'password' | 'oidc'>;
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

export type {
  RequestSource,
  RequestStatus,
  WoEventType,
  WoHoldReason,
  WoKind,
  WoPriority,
  WoStatus,
};

/** Problem reports from the portal or in-app (0006, B-02, B-05, B-30). */
export type WorkRequestsTable = {
  id: string;
  op_id: WithDefault<string | null>;
  /** From `work_request_number_seq`; shown as the reference number `RQ-000123`. */
  number: Generated<number>;
  site_id: string;
  /** Same site as the request (composite foreign key). */
  asset_id: string | null;
  /** A `work_category` lookup. */
  category_id: string | null;
  description: string;
  source: RequestSource;
  /** The signed-in submitter; null exactly for portal requests. */
  requested_by: string | null;
  /** Required for portal requests. */
  reporter_name: string | null;
  reporter_contact: string | null;
  /** SHA-256 (hex) of the status-link token; set exactly for portal requests. */
  status_token_hash: string | null;
  status: WithDefault<RequestStatus>;
  /** Set exactly when the request is converted or rejected. */
  decided_by: string | null;
  decided_at: Date | null;
  /** Set exactly when the request is rejected. */
  reject_reason: string | null;
  version: WithDefault<number>;
  created_at: WithDefault<Date>;
  updated_at: WithDefault<Date>;
};

/** Reviewers of requests per site and work category (0006, B-30). */
export type RequestRoutesTable = {
  site_id: string;
  /** A `work_category` lookup. */
  category_id: string;
  user_id: string;
  created_at: WithDefault<Date>;
};

/** Work orders (0006, B-02, B-03). */
export type WorkOrdersTable = {
  id: string;
  op_id: WithDefault<string | null>;
  /** From `work_order_number_seq`; shown as `WO-000123`. */
  number: Generated<number>;
  site_id: string;
  /** Same site as the work order (composite foreign key). */
  asset_id: string | null;
  /** A `work_category` lookup. */
  category_id: string | null;
  /** The request this WO was converted from; unique. */
  request_id: string | null;
  kind: WithDefault<WoKind>;
  title: string;
  description: WithDefault<string>;
  priority: WithDefault<WoPriority>;
  status: WithDefault<WoStatus>;
  /** Set exactly when `status` is `on_hold`. */
  hold_reason: WoHoldReason | null;
  assignee_id: string | null;
  /** `YYYY-MM-DD`. */
  planned_start_on: string | null;
  /** `YYYY-MM-DD`. */
  due_on: string | null;
  estimated_minutes: number | null;
  /** Null for system-generated work. */
  created_by: string | null;
  /** Failure codes (lookups of their category); corrective work only (0010, B-52). */
  failure_problem_id: WithDefault<string | null>;
  failure_cause_id: WithDefault<string | null>;
  failure_remedy_id: WithDefault<string | null>;
  /** The closed WO this one follows up, in the same site (0011, B-53). */
  parent_wo_id: WithDefault<string | null>;
  /** Generated PM work (0013, B-55): its schedule (same site), template and occurrence
   * (`due_key`, the due date for calendar PM). All three or none; unique per schedule. */
  pm_schedule_id: WithDefault<string | null>;
  pm_template_id: WithDefault<string | null>;
  due_key: WithDefault<string | null>;
  /** Rule-generated work (0021, B-94): the alert that created it, same site; unique. */
  alert_id: WithDefault<string | null>;
  version: WithDefault<number>;
  created_at: WithDefault<Date>;
  updated_at: WithDefault<Date>;
};

/** Checklist steps of a work order (0006). */
export type WoChecklistItemsTable = {
  id: string;
  op_id: WithDefault<string | null>;
  wo_id: string;
  sort_order: number;
  label: string;
  is_required: WithDefault<boolean>;
  created_at: WithDefault<Date>;
  updated_at: WithDefault<Date>;
};

/**
 * Append-only timeline of a work order: status changes, notes (0006, B-02), photos (0008, B-49),
 * labor and checklist results (0009, B-50).
 */
export type WoEventsTable = {
  id: string;
  op_id: WithDefault<string | null>;
  wo_id: string;
  user_id: string;
  event_type: WoEventType;
  /** Set exactly for status changes. */
  from_status: WoStatus | null;
  to_status: WoStatus | null;
  /** Set exactly for a change to `on_hold`. */
  hold_reason: WoHoldReason | null;
  /** The reason of a transition, or the note text (required for notes). */
  body: string | null;
  /** The attached file; set exactly for photos. */
  file_id: WithDefault<string | null>;
  /** Labor: minutes (1–1440) and optional labor category; set exactly for labor. */
  minutes: WithDefault<number | null>;
  labor_category_id: WithDefault<string | null>;
  /** Checklist result: the step and the result; `value` exactly for `result = 'value'`. */
  checklist_item_id: WithDefault<string | null>;
  result: WithDefault<ChecklistResult | null>;
  value: WithDefault<number | null>;
  occurred_at: Date;
  created_at: WithDefault<Date>;
};

/** Reusable PM task content, global like asset types (0013, B-55). */
export type PmTemplatesTable = {
  id: string;
  op_id: WithDefault<string | null>;
  /** Unique, archived rows included; the title of generated work. */
  name: string;
  description: WithDefault<string>;
  /** JSON array of `{ label, is_required }`, validated by the shared zod schema; written as JSON text. */
  checklist: ColumnType<unknown[], string | undefined, string>;
  estimated_minutes: number | null;
  version: WithDefault<number>;
  created_at: WithDefault<Date>;
  updated_at: WithDefault<Date>;
  archived_at: Date | null;
};

/** A recurring PM of one asset (0013, B-55). */
export type PmSchedulesTable = {
  id: string;
  op_id: WithDefault<string | null>;
  site_id: string;
  /** Same site as the schedule (composite foreign key). */
  asset_id: string;
  template_id: string;
  trigger_type: WithDefault<PmTriggerType>;
  recurrence: PmRecurrence;
  /** Calendar schedules only (null for meter ones, 0022). */
  interval_count: number | null;
  interval_unit: PmIntervalUnit | null;
  /** `YYYY-MM-DD`: the first occurrence (calendar). */
  anchor_on: string | null;
  /** `YYYY-MM-DD` (calendar). */
  next_due_on: string | null;
  /** Meter schedules only (0022, B-99): a counter sensor of the schedule's asset. */
  sensor_id: WithDefault<string | null>;
  /** In the sensor's unit (meter). */
  meter_interval: WithDefault<number | null>;
  /** The reading at which work is due (fixed) or the one last generated (floating). */
  next_due_value: WithDefault<number | null>;
  /** Always 0 for meter schedules. */
  lead_days: WithDefault<number>;
  priority: WithDefault<WoPriority>;
  assignee_id: string | null;
  version: WithDefault<number>;
  created_at: WithDefault<Date>;
  updated_at: WithDefault<Date>;
  archived_at: Date | null;
};

/** The global parts catalog (0014, B-15, B-61). */
export type PartsTable = {
  id: string;
  op_id: WithDefault<string | null>;
  /** Unique, archived rows included; upper-case like asset codes. */
  code: string;
  name: string;
  /** A `unit` lookup. */
  unit_id: string;
  /** Lower-case code and name for ILIKE search, written by the service. */
  search_text: WithDefault<string>;
  version: WithDefault<number>;
  created_at: WithDefault<Date>;
  updated_at: WithDefault<Date>;
  archived_at: Date | null;
};

/** Stock of one part in one site (0014, B-15); `on_hand` = sum of its ledger rows. */
export type PartStockTable = {
  id: string;
  part_id: string;
  site_id: string;
  /** Changed only with a relative update next to its ledger row; may be negative (B-15). */
  on_hand: WithDefault<number>;
  /** Null: no low-stock threshold. */
  reorder_point: number | null;
  /** Start of the current low-stock crossing (`inventory.low_stock` job). */
  low_since: WithDefault<Date | null>;
  /** The `low_since` the low-stock job last handled (0015, B-64): equal = already notified. */
  notified_low_since: WithDefault<Date | null>;
  version: WithDefault<number>;
  created_at: WithDefault<Date>;
  updated_at: WithDefault<Date>;
};

/** Parts that fit an asset (0014, INV-01). */
export type AssetPartsTable = {
  asset_id: string;
  part_id: string;
  created_at: WithDefault<Date>;
};

/** The append-only stock ledger (0014, B-15, B-61). */
export type StockMovementsTable = {
  id: string;
  op_id: WithDefault<string | null>;
  part_id: string;
  site_id: string;
  movement_type: StockMovementType;
  /** Signed change of `on_hand`: negative for consume, positive for receive and return. */
  quantity: number;
  /** Required exactly for adjustments. */
  reason: string | null;
  /** The work order (same site); set exactly for consume and return. */
  wo_id: string | null;
  user_id: string;
  occurred_at: Date;
  created_at: WithDefault<Date>;
};

export type NotificationsTable = {
  id: string;
  /** The recipient. */
  user_id: string;
  site_id: string | null;
  kind: NotificationKind;
  entity_type: NotificationEntity;
  entity_id: string;
  params: ColumnType<NotificationParams, string | undefined, string>;
  created_at: WithDefault<Date>;
  read_at: Date | null;
  /** Set when the push sender handled it (sent, muted, read or too old); B-68. */
  pushed_at: WithDefault<Date | null>;
};

export type PushSubscriptionsTable = {
  id: Generated<string>;
  user_id: string;
  /** Deleted with its session (B-68). */
  session_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  created_at: WithDefault<Date>;
  updated_at: WithDefault<Date>;
};

export type PushMutesTable = {
  user_id: string;
  kind: NotificationKind;
  created_at: WithDefault<Date>;
};

/** Offline commands the server has processed (0018, ARCHITECTURE §10, B-81). */
export type SyncOpsTable = {
  op_id: string;
  user_id: string;
  op_type: SyncOpType;
  /** Null exactly for `create_request`. */
  wo_id: string | null;
  result: SyncStoredResult;
  /** `{ code, message, details }` exactly when rejected. */
  error: ColumnType<SyncOpError | null, string | null, string | null>;
  client_created_at: Date;
  processed_at: WithDefault<Date>;
};

/** Sensors configured on assets (0019, ARCHITECTURE §11, B-88). */
export type SensorsTable = {
  id: string;
  op_id: WithDefault<string | null>;
  /** The asset's site (composite foreign key). */
  site_id: string;
  asset_id: string;
  /** Lower-case `[a-z0-9][a-z0-9_-]{0,31}`; unique per asset, archived rows included. */
  sensor_key: string;
  /** Free text, 1–16 characters, e.g. `°C`. */
  unit: string;
  kind: SensorKind;
  /** The newest in-order reading; both null until the first one. */
  last_value: WithDefault<number | null>;
  last_at: WithDefault<Date | null>;
  /** Rollups are stale from this instant on; null when up to date (0020, B-92). */
  rollup_from: WithDefault<Date | null>;
  version: WithDefault<number>;
  created_at: WithDefault<Date>;
  updated_at: WithDefault<Date>;
  archived_at: Date | null;
};

/** Raw readings; primary key `(sensor_id, at)`. Finite values only. */
export type ReadingsTable = {
  sensor_id: string;
  at: Date;
  value: number;
};

/** Hourly and daily aggregates; primary key `(sensor_id, period, bucket_at)`. */
export type ReadingRollupsTable = {
  sensor_id: string;
  period: RollupPeriod;
  /** The instant the bucket starts. */
  bucket_at: Date;
  min: number;
  max: number;
  sum: number;
  count: number;
};

/** Rules on one sensor (0021, ARCHITECTURE §11, B-08, B-94). */
export type RulesTable = {
  id: string;
  op_id: WithDefault<string | null>;
  /** The sensor's site (composite foreign key). */
  site_id: string;
  /** Fixed at creation. */
  sensor_id: string;
  /** 1–200 characters, no surrounding spaces. */
  name: string;
  operator: RuleOperator;
  threshold: number;
  /** 0–604,800 seconds; 0 = immediate. */
  duration_s: WithDefault<number>;
  /** ≥ 0. */
  hysteresis: WithDefault<number>;
  action: RuleAction;
  /** Set exactly for `alert_wo`. */
  wo_priority: WithDefault<WoPriority | null>;
  /** Only with `alert_wo`: condition-based PM. */
  pm_template_id: WithDefault<string | null>;
  is_active: WithDefault<boolean>;
  state: WithDefault<RuleState>;
  /** Set exactly when `pending`. */
  pending_since: WithDefault<Date | null>;
  /** The last evaluated reading's instant; set unless `normal` before any reading. */
  evaluated_at: WithDefault<Date | null>;
  version: WithDefault<number>;
  created_at: WithDefault<Date>;
  updated_at: WithDefault<Date>;
  archived_at: WithDefault<Date | null>;
};

/** One per firing episode of a rule; at most one uncleared per rule. */
export type AlertsTable = {
  id: string;
  /** The rule's site (composite foreign key). */
  site_id: string;
  rule_id: string;
  /** Instant and value of the reading that entered `firing`. */
  fired_at: Date;
  value: number;
  /** Instant of the reading that returned the rule to `normal`. */
  cleared_at: WithDefault<Date | null>;
  /** Both or neither. */
  acknowledged_at: WithDefault<Date | null>;
  acknowledged_by: WithDefault<string | null>;
  /** The work order it created or added an event to (same site). */
  wo_id: WithDefault<string | null>;
  created_at: WithDefault<Date>;
  updated_at: WithDefault<Date>;
};
