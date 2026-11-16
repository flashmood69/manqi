// Web Push settings of the signed-in user (ARCHITECTURE §13, DECISIONS B-11, B-68): the VAPID
// public key, this browser's subscription and the muted event types. Subscriptions belong to
// the session that registered them and end with it. Like reading notifications (B-67), these
// are personal preferences, not business changes: no audit events.

import type { SessionUser } from '../../../shared/schemas/auth.ts';
import type { NotificationKind } from '../../../shared/schemas/notifications.ts';
import type { PushSettings, PushSubscriptionInput } from '../../../shared/schemas/push.ts';
import type { Db } from '../../db/connection.ts';
import { vapidKeys } from '../../push/vapid.ts';

export type PushContext = { db: Db; now: Date; user: SessionUser };

export async function getPushSettings(ctx: PushContext, enabled: boolean): Promise<PushSettings> {
  const [keys, mutes] = await Promise.all([
    vapidKeys(ctx.db, ctx.now),
    ctx.db
      .selectFrom('push_mutes')
      .select('kind')
      .where('user_id', '=', ctx.user.id)
      .orderBy('kind')
      .execute(),
  ]);
  return { enabled, public_key: keys.publicKey, muted_kinds: mutes.map((m) => m.kind) };
}

/**
 * Stores this browser's subscription for the current session. A browser has one endpoint: when
 * another user signs in on it, the subscription moves to them. Repeating it changes nothing.
 */
export async function saveSubscription(
  ctx: PushContext,
  sessionId: string,
  input: PushSubscriptionInput,
): Promise<void> {
  await ctx.db
    .insertInto('push_subscriptions')
    .values({
      user_id: ctx.user.id,
      session_id: sessionId,
      endpoint: input.endpoint,
      p256dh: input.keys.p256dh,
      auth: input.keys.auth,
      created_at: ctx.now,
      updated_at: ctx.now,
    })
    .onConflict((oc) =>
      oc.column('endpoint').doUpdateSet({
        user_id: ctx.user.id,
        session_id: sessionId,
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
        updated_at: ctx.now,
      }),
    )
    .execute();
}

/** Forgets the user's subscription with this endpoint, if any. */
export async function removeSubscription(ctx: PushContext, endpoint: string): Promise<void> {
  await ctx.db
    .deleteFrom('push_subscriptions')
    .where('endpoint', '=', endpoint)
    .where('user_id', '=', ctx.user.id)
    .execute();
}

/** Replaces the user's muted event types. */
export async function setMutes(
  ctx: PushContext,
  kinds: readonly NotificationKind[],
): Promise<void> {
  await ctx.db.transaction().execute(async (trx) => {
    await trx.deleteFrom('push_mutes').where('user_id', '=', ctx.user.id).execute();
    if (kinds.length === 0) return;
    await trx
      .insertInto('push_mutes')
      .values(kinds.map((kind) => ({ user_id: ctx.user.id, kind, created_at: ctx.now })))
      .execute();
  });
}
