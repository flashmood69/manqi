// Test data factories (ARCHITECTURE §15): each inserts one valid row with sensible defaults;
// pass `overrides` for the fields a test cares about. Ids are UUIDv7 from newId(), times are
// fixed. Add a factory with the migration that creates a table.

import { createHash } from 'node:crypto';
import type { Insertable, Selectable } from 'kysely';
import type { Db } from '../src/server/db/connection.ts';
import type {
  AlertsTable,
  ApiKeySitesTable,
  ApiKeysTable,
  AssetPartsTable,
  AssetsTable,
  AssetTypesTable,
  AuditEventsTable,
  FilesTable,
  JobStateTable,
  LookupsTable,
  NotificationsTable,
  PartStockTable,
  PartsTable,
  PmSchedulesTable,
  PmTemplatesTable,
  PushMutesTable,
  PushSubscriptionsTable,
  RequestRoutesTable,
  RulesTable,
  SensorsTable,
  SessionsTable,
  SettingsTable,
  SitesTable,
  StockMovementsTable,
  UserSitesTable,
  UsersTable,
  WoChecklistItemsTable,
  WoEventsTable,
  WorkOrdersTable,
  WorkRequestsTable,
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

/** A portal request by default (no user needed); pass `source: 'app'` with `requested_by`. */
export async function insertWorkRequest(
  db: Db,
  values: Pick<Insertable<WorkRequestsTable>, 'site_id'> & Partial<Insertable<WorkRequestsTable>>,
): Promise<Selectable<WorkRequestsTable>> {
  const app = values.source === 'app';
  return db
    .insertInto('work_requests')
    .values({
      id: newId(),
      description: `Problem ${unique()}`,
      source: 'portal',
      reporter_name: app ? null : 'Pat Reporter',
      status_token_hash: app ? null : createHash('sha256').update(newId()).digest('hex'),
      created_at: FACTORY_NOW,
      updated_at: FACTORY_NOW,
      ...values,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function insertRequestRoute(
  db: Db,
  values: Insertable<RequestRoutesTable>,
): Promise<Selectable<RequestRoutesTable>> {
  return db
    .insertInto('request_routes')
    .values({ created_at: FACTORY_NOW, ...values })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function insertWorkOrder(
  db: Db,
  values: Pick<Insertable<WorkOrdersTable>, 'site_id'> & Partial<Insertable<WorkOrdersTable>>,
): Promise<Selectable<WorkOrdersTable>> {
  return db
    .insertInto('work_orders')
    .values({
      id: newId(),
      title: `Work ${unique()}`,
      created_at: FACTORY_NOW,
      updated_at: FACTORY_NOW,
      ...values,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function insertChecklistItem(
  db: Db,
  values: Pick<Insertable<WoChecklistItemsTable>, 'wo_id'> &
    Partial<Insertable<WoChecklistItemsTable>>,
): Promise<Selectable<WoChecklistItemsTable>> {
  return db
    .insertInto('wo_checklist_items')
    .values({
      id: newId(),
      sort_order: 1,
      label: `Step ${unique()}`,
      created_at: FACTORY_NOW,
      updated_at: FACTORY_NOW,
      ...values,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** A note by default; pass `event_type: 'status_change'` with `from_status` and `to_status`. */
export async function insertWoEvent(
  db: Db,
  values: Pick<Insertable<WoEventsTable>, 'wo_id' | 'user_id'> & Partial<Insertable<WoEventsTable>>,
): Promise<Selectable<WoEventsTable>> {
  const note = (values.event_type ?? 'note') === 'note';
  return db
    .insertInto('wo_events')
    .values({
      id: newId(),
      event_type: 'note',
      body: note ? `Note ${unique()}` : null,
      occurred_at: FACTORY_NOW,
      created_at: FACTORY_NOW,
      ...values,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function insertPmTemplate(
  db: Db,
  overrides: Partial<Insertable<PmTemplatesTable>> = {},
): Promise<Selectable<PmTemplatesTable>> {
  return db
    .insertInto('pm_templates')
    .values({
      id: newId(),
      name: `Template ${unique()}`,
      created_at: FACTORY_NOW,
      updated_at: FACTORY_NOW,
      ...overrides,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** A fixed monthly calendar schedule from 2026-12-01 by default. */
export async function insertPmSchedule(
  db: Db,
  values: Pick<Insertable<PmSchedulesTable>, 'site_id' | 'asset_id' | 'template_id'> &
    Partial<Insertable<PmSchedulesTable>>,
): Promise<Selectable<PmSchedulesTable>> {
  return db
    .insertInto('pm_schedules')
    .values({
      id: newId(),
      recurrence: 'fixed',
      interval_count: 1,
      interval_unit: 'months',
      anchor_on: '2026-12-01',
      next_due_on: '2026-12-01',
      created_at: FACTORY_NOW,
      updated_at: FACTORY_NOW,
      ...values,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** Needs a `unit` lookup: pass one as `unit_id`. `search_text` follows code and name. */
export async function insertPart(
  db: Db,
  values: Pick<Insertable<PartsTable>, 'unit_id'> & Partial<Insertable<PartsTable>>,
): Promise<Selectable<PartsTable>> {
  const suffix = unique().toUpperCase();
  const code = values.code ?? `P${suffix}`;
  const name = values.name ?? `Part ${suffix}`;
  return db
    .insertInto('parts')
    .values({
      id: newId(),
      code,
      name,
      // As the service writes it, so searches find factory parts.
      search_text: `${code}\n${name}`.toLowerCase(),
      created_at: FACTORY_NOW,
      updated_at: FACTORY_NOW,
      ...values,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function insertPartStock(
  db: Db,
  values: Pick<Insertable<PartStockTable>, 'part_id' | 'site_id'> &
    Partial<Insertable<PartStockTable>>,
): Promise<Selectable<PartStockTable>> {
  return db
    .insertInto('part_stock')
    .values({
      id: newId(),
      reorder_point: null,
      created_at: FACTORY_NOW,
      updated_at: FACTORY_NOW,
      ...values,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function insertAssetPart(
  db: Db,
  values: Insertable<AssetPartsTable>,
): Promise<Selectable<AssetPartsTable>> {
  return db
    .insertInto('asset_parts')
    .values({ created_at: FACTORY_NOW, ...values })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** A receipt of 1 by default; the stock row must exist. Writes the ledger row only. */
export async function insertStockMovement(
  db: Db,
  values: Pick<Insertable<StockMovementsTable>, 'part_id' | 'site_id' | 'user_id'> &
    Partial<Insertable<StockMovementsTable>>,
): Promise<Selectable<StockMovementsTable>> {
  return db
    .insertInto('stock_movements')
    .values({
      id: newId(),
      movement_type: 'receive',
      quantity: 1,
      reason: null,
      wo_id: null,
      occurred_at: FACTORY_NOW,
      created_at: FACTORY_NOW,
      ...values,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** An unread notification about a work order; the user must exist. */
export async function insertNotification(
  db: Db,
  values: Pick<Insertable<NotificationsTable>, 'user_id'> & Partial<Insertable<NotificationsTable>>,
): Promise<Selectable<NotificationsTable>> {
  return db
    .insertInto('notifications')
    .values({
      id: newId(),
      site_id: null,
      kind: 'wo_assigned',
      entity_type: 'work_order',
      entity_id: newId(),
      params: JSON.stringify({ number: 'WO-000001', title: 'Pump leaking' }),
      created_at: FACTORY_NOW,
      read_at: null,
      ...values,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/**
 * A push subscription of a session (FCM endpoint, valid-looking keys). The session must exist;
 * its user is read from it unless given.
 */
export async function insertPushSubscription(
  db: Db,
  values: Pick<Insertable<PushSubscriptionsTable>, 'session_id'> &
    Partial<Insertable<PushSubscriptionsTable>>,
): Promise<Selectable<PushSubscriptionsTable>> {
  const session = await db
    .selectFrom('sessions')
    .select('user_id')
    .where('id', '=', values.session_id)
    .executeTakeFirst();
  return db
    .insertInto('push_subscriptions')
    .values({
      id: newId(),
      user_id: session?.user_id ?? newId(),
      endpoint: `https://fcm.googleapis.com/fcm/send/${newId()}`,
      p256dh:
        'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
      auth: 'tBHItJI5svbpez7KI4CCXg',
      created_at: FACTORY_NOW,
      updated_at: FACTORY_NOW,
      ...values,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function insertPushMute(
  db: Db,
  values: Pick<Insertable<PushMutesTable>, 'user_id'> & Partial<Insertable<PushMutesTable>>,
): Promise<Selectable<PushMutesTable>> {
  return db
    .insertInto('push_mutes')
    .values({ kind: 'low_stock', created_at: FACTORY_NOW, ...values })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** A gauge in bar with a unique key, on an asset of the given site. */
export async function insertSensor(
  db: Db,
  values: Pick<Insertable<SensorsTable>, 'site_id' | 'asset_id'> &
    Partial<Insertable<SensorsTable>>,
): Promise<Selectable<SensorsTable>> {
  return db
    .insertInto('sensors')
    .values({
      id: newId(),
      sensor_key: `s${unique().toLowerCase()}`,
      unit: 'bar',
      kind: 'gauge',
      created_at: FACTORY_NOW,
      updated_at: FACTORY_NOW,
      ...values,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function insertRule(
  db: Db,
  values: Pick<Insertable<RulesTable>, 'site_id' | 'sensor_id'> & Partial<Insertable<RulesTable>>,
): Promise<Selectable<RulesTable>> {
  return db
    .insertInto('rules')
    .values({
      id: newId(),
      name: `Rule ${unique()}`,
      operator: '>',
      threshold: 8.5,
      action: 'alert',
      created_at: FACTORY_NOW,
      updated_at: FACTORY_NOW,
      ...values,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function insertAlert(
  db: Db,
  values: Pick<Insertable<AlertsTable>, 'site_id' | 'rule_id'> & Partial<Insertable<AlertsTable>>,
): Promise<Selectable<AlertsTable>> {
  return db
    .insertInto('alerts')
    .values({
      id: newId(),
      fired_at: FACTORY_NOW,
      value: 9.1,
      created_at: FACTORY_NOW,
      updated_at: FACTORY_NOW,
      ...values,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}
