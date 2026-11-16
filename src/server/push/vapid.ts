// The VAPID key pair (DECISIONS B-68): ManQI's identity towards the push services. Created at
// first start (main.ts, right after migrations) and kept in `settings` as `push.vapid`. The
// public key goes to browsers; the private key is never logged and never returned by the API.
// Replacing the pair would end every browser's subscription.

import { generateVAPIDKeys } from 'web-push';
import { audit } from '../audit.ts';
import type { Db } from '../db/connection.ts';

export const VAPID_KEY = 'push.vapid';

export type VapidKeys = { publicKey: string; privateKey: string };

async function readKeys(db: Db): Promise<VapidKeys | null> {
  const row = await db
    .selectFrom('settings')
    .select('setting_value')
    .where('setting_key', '=', VAPID_KEY)
    .executeTakeFirst();
  if (!row) return null;
  const value = row.setting_value as { public_key: string; private_key: string };
  return { publicKey: value.public_key, privateKey: value.private_key };
}

/** The key pair, created (and audited, without the keys) when it does not exist yet. */
export async function vapidKeys(db: Db, now: Date): Promise<VapidKeys> {
  const existing = await readKeys(db);
  if (existing) return existing;
  const keys = generateVAPIDKeys();
  await db.transaction().execute(async (trx) => {
    const created = await trx
      .insertInto('settings')
      .values({
        setting_key: VAPID_KEY,
        setting_value: JSON.stringify({ public_key: keys.publicKey, private_key: keys.privateKey }),
        updated_at: now,
      })
      // Two processes starting together: the first pair wins and both read it below.
      .onConflict((oc) => oc.column('setting_key').doNothing())
      .returning('setting_key')
      .executeTakeFirst();
    if (created) {
      await audit(
        trx,
        { now, actor: { type: 'system' } },
        { action: 'setting.create', entity_type: 'setting', entity_id: VAPID_KEY },
      );
    }
  });
  return (await readKeys(db)) as VapidKeys;
}
