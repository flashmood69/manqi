// The `permissions` setting (DECISIONS B-110): the two matrix rules of PRD §13 an admin may
// change. Read with every session (auth/service.ts), so a change applies to the next request of
// every user; saved with a `settings.update` audit event in the same transaction.

import { isDeepStrictEqual } from 'node:util';
import type { Transaction } from 'kysely';
import {
  DEFAULT_PERMISSION_SETTINGS,
  type PermissionSettings,
} from '../../../shared/domain/permissions.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import {
  PERMISSION_SETTING_KEY,
  permissionSettingsSchema,
} from '../../../shared/schemas/settings.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import type { Database } from '../../db/schema.ts';

export type SettingsContext = { db: Db; now: Date; user: SessionUser };

/** The setting, with the PRD defaults for a missing row or missing fields. */
export async function readPermissionSettings(
  db: Db | Transaction<Database>,
): Promise<PermissionSettings> {
  const row = await db
    .selectFrom('settings')
    .select('setting_value')
    .where('setting_key', '=', PERMISSION_SETTING_KEY)
    .executeTakeFirst();
  if (!row) return DEFAULT_PERMISSION_SETTINGS;
  const parsed = permissionSettingsSchema.safeParse(row.setting_value);
  // Only the admin page writes it, validated; anything else falls back to the defaults.
  return parsed.success ? parsed.data : DEFAULT_PERMISSION_SETTINGS;
}

/**
 * `PUT /settings/permissions`: saves both values with a `settings.update` audit event (old and
 * new values). Equal values change nothing and write no event, so the request needs no `op_id`.
 */
export async function savePermissionSettings(
  ctx: SettingsContext,
  input: PermissionSettings,
): Promise<PermissionSettings> {
  return ctx.db.transaction().execute(async (trx) => {
    // Serializes two saves: the row exists from the first save on.
    await trx
      .selectFrom('settings')
      .select('setting_key')
      .where('setting_key', '=', PERMISSION_SETTING_KEY)
      .forUpdate()
      .execute();
    const before = await readPermissionSettings(trx);
    if (isDeepStrictEqual(before, input)) return before;
    const value = JSON.stringify(input);
    await trx
      .insertInto('settings')
      .values({ setting_key: PERMISSION_SETTING_KEY, setting_value: value, updated_at: ctx.now })
      .onConflict((oc) =>
        oc.column('setting_key').doUpdateSet({ setting_value: value, updated_at: ctx.now }),
      )
      .execute();
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'settings.update',
        entity_type: 'setting',
        entity_id: PERMISSION_SETTING_KEY,
        details: { before, after: input },
      },
    );
    return input;
  });
}
