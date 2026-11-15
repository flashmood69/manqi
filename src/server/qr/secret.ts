// The QR label secret (DECISIONS B-28): 32 random bytes kept in `settings` as base64. Created at
// first start (main.ts calls qrSecret right after migrations) and read by the label routes.
// Never logged and never returned by the API. Changing it invalidates every printed label.

import { randomBytes } from 'node:crypto';
import { audit } from '../audit.ts';
import type { Db } from '../db/connection.ts';

export const QR_SECRET_KEY = 'qr.secret';

/** The label secret, created (and audited, without its value) when it does not exist yet. */
export async function qrSecret(db: Db, now: Date): Promise<Buffer> {
  const existing = await db
    .selectFrom('settings')
    .select('setting_value')
    .where('setting_key', '=', QR_SECRET_KEY)
    .executeTakeFirst();
  if (existing) return Buffer.from(existing.setting_value as string, 'base64');

  return db.transaction().execute(async (trx) => {
    const created = await trx
      .insertInto('settings')
      .values({
        setting_key: QR_SECRET_KEY,
        setting_value: JSON.stringify(randomBytes(32).toString('base64')),
        updated_at: now,
      })
      // Two processes starting together: the first value wins and both read it below.
      .onConflict((oc) => oc.column('setting_key').doNothing())
      .returning('setting_key')
      .executeTakeFirst();
    if (created) {
      await audit(
        trx,
        { now, actor: { type: 'system' } },
        { action: 'setting.create', entity_type: 'setting', entity_id: QR_SECRET_KEY },
      );
    }
    const row = await trx
      .selectFrom('settings')
      .select('setting_value')
      .where('setting_key', '=', QR_SECRET_KEY)
      .executeTakeFirstOrThrow();
    return Buffer.from(row.setting_value as string, 'base64');
  });
}
