// Web Push (ARCHITECTURE §13, DECISIONS A-10, B-11, B-68): browser subscriptions, push mutes
// per event type, and which notifications have been handled for push.
//
// A subscription belongs to the session that registered it and is deleted with it (logout,
// expiry cleanup, password reset, disabled account), so a shared device never shows the next
// user's notifications to the previous one. `pushed_at` makes each notification pushed at most
// once; notifications that exist before this migration are never pushed.

import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('push_subscriptions')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('user_id', 'uuid', (c) => c.notNull())
    .addColumn('session_id', 'uuid', (c) => c.notNull())
    // The push service URL of one browser profile; the server only posts to known push hosts.
    .addColumn('endpoint', 'text', (c) => c.notNull())
    // The browser's public key and authentication secret (base64url), for payload encryption.
    .addColumn('p256dh', 'text', (c) => c.notNull())
    .addColumn('auth', 'text', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('push_subscriptions_endpoint_key', ['endpoint'])
    .addForeignKeyConstraint(
      'push_subscriptions_user_id_fkey',
      ['user_id'],
      'users',
      ['id'],
      (fk) => fk.onDelete('cascade'),
    )
    .addForeignKeyConstraint(
      'push_subscriptions_session_id_fkey',
      ['session_id'],
      'sessions',
      ['id'],
      (fk) => fk.onDelete('cascade'),
    )
    .addCheckConstraint('push_subscriptions_endpoint_check', sql`endpoint like 'https://%'`)
    .addCheckConstraint(
      'push_subscriptions_keys_check',
      sql`p256dh ~ '^[A-Za-z0-9_-]+$' and auth ~ '^[A-Za-z0-9_-]+$'`,
    )
    .execute();
  await db.schema
    .createIndex('push_subscriptions_user_idx')
    .on('push_subscriptions')
    .column('user_id')
    .execute();
  await db.schema
    .createIndex('push_subscriptions_session_idx')
    .on('push_subscriptions')
    .column('session_id')
    .execute();

  // Event types a user does not want pushed (B-11: "Users can mute push per event type"). The
  // in-app list still shows them.
  await db.schema
    .createTable('push_mutes')
    .addColumn('user_id', 'uuid', (c) => c.notNull().references('users.id'))
    .addColumn('kind', 'text', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('push_mutes_pkey', ['user_id', 'kind'])
    .addCheckConstraint(
      'push_mutes_kind_check',
      sql`kind in ('wo_assigned', 'wo_critical', 'alert_fired', 'request_submitted',
        'request_recategorized', 'low_stock', 'sync_rejected')`,
    )
    .execute();

  await db.schema.alterTable('notifications').addColumn('pushed_at', 'timestamptz').execute();
  await sql`update notifications set pushed_at = created_at`.execute(db);
  // The push sender reads only notifications not handled yet.
  await sql`create index notifications_push_idx on notifications (created_at) where pushed_at is null`.execute(
    db,
  );
}
