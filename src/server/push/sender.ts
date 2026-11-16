// Sends Web Push for new notifications (ARCHITECTURE §13, DECISIONS B-11, B-68).
//
// Each notification is pushed at most once: a run claims notifications not handled yet with
// one `UPDATE … SET pushed_at … RETURNING` (rows locked by another run are skipped), then sends.
// A claimed notification is not pushed when it is already read, older than an hour, its kind
// is muted by the user, or push is off (no MANQI_PUSH_CONTACT); a crash after the claim loses
// that push, never duplicates it. The in-app list is the fallback for every case.
//
// Runs are started by the real-time hub as soon as a notification commits (`kick`), and by the
// `notifications.push` job every 30 s for anything the hub missed.

import { type RequestOptions, type SendResult, sendNotification, WebPushError } from 'web-push';
import { notificationPath, notificationText } from '../../shared/notification-text.ts';
import type { NotificationKind } from '../../shared/schemas/notifications.ts';
import { isPushEndpoint, type PushMessage } from '../../shared/schemas/push.ts';
import type { Db } from '../db/connection.ts';
import type { Job, SchedulerLogger } from '../jobs/scheduler.ts';
import { vapidKeys } from './vapid.ts';

/** `web-push`'s sendNotification; tests pass a fake. */
export type SendPush = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  options: RequestOptions,
) => Promise<SendResult>;

export type PushLogger = Pick<SchedulerLogger, 'info' | 'warn' | 'error'>;

export type PushRun = { claimed: number; sent: number; failed: number; removed: number };

export type PushSender = {
  /** Handles every notification not handled yet. */
  run: (ctx: { now: Date; log: PushLogger }) => Promise<PushRun>;
  /** Starts a run soon; while one runs, another follows it. Never throws. */
  kick: (log: PushLogger) => void;
  /** Waits for a started run (shutdown, tests). */
  idle: () => Promise<void>;
};

/** Older notifications are no longer worth a phone buzzing. */
export const PUSH_MAX_AGE_MS = 60 * 60 * 1000;
const BATCH = 100;
const URGENT: readonly NotificationKind[] = ['wo_critical', 'alert_fired'];

export function createPushSender(options: {
  db: Db;
  /** MANQI_PUSH_CONTACT (config.pushContact); null turns push off. */
  contact: string | null;
  /** The clock of kicked runs; the job passes its own. */
  now: () => Date;
  send?: SendPush;
}): PushSender {
  const { db, contact } = options;
  const send: SendPush = options.send ?? sendNotification;

  async function claim(now: Date) {
    const pending = db
      .selectFrom('notifications')
      .select('id')
      .where('pushed_at', 'is', null)
      .orderBy('created_at')
      .orderBy('id')
      .limit(BATCH)
      .forUpdate()
      .skipLocked();
    return db
      .updateTable('notifications')
      .set({ pushed_at: now })
      .where('id', 'in', pending)
      .returning([
        'id',
        'user_id',
        'kind',
        'entity_type',
        'entity_id',
        'params',
        'created_at',
        'read_at',
      ])
      .execute();
  }

  async function run({ now, log }: { now: Date; log: PushLogger }): Promise<PushRun> {
    const result: PushRun = { claimed: 0, sent: 0, failed: 0, removed: 0 };
    for (;;) {
      const claimed = await claim(now);
      result.claimed += claimed.length;
      if (contact !== null && claimed.length > 0) {
        await sendAll(claimed, now, log, contact, result);
      }
      if (claimed.length < BATCH) break;
    }
    if (result.sent + result.failed > 0) log.info({ ...result }, 'Web Push sent');
    return result;
  }

  async function sendAll(
    claimed: Awaited<ReturnType<typeof claim>>,
    now: Date,
    log: PushLogger,
    subject: string,
    result: PushRun,
  ): Promise<void> {
    const due = claimed.filter(
      (n) => n.read_at === null && now.getTime() - n.created_at.getTime() <= PUSH_MAX_AGE_MS,
    );
    if (due.length === 0) return;
    const userIds = [...new Set(due.map((n) => n.user_id))];
    const [mutes, subscriptions, keys] = await Promise.all([
      db
        .selectFrom('push_mutes')
        .select(['user_id', 'kind'])
        .where('user_id', 'in', userIds)
        .execute(),
      // Only subscriptions of live sessions of enabled users.
      db
        .selectFrom('push_subscriptions as p')
        .innerJoin('sessions as s', 's.id', 'p.session_id')
        .innerJoin('users as u', 'u.id', 'p.user_id')
        .select(['p.id', 'p.user_id', 'p.endpoint', 'p.p256dh', 'p.auth'])
        .where('p.user_id', 'in', userIds)
        .where('s.expires_at', '>', now)
        .where('u.disabled_at', 'is', null)
        .execute(),
      vapidKeys(db, now),
    ]);
    const muted = new Set(mutes.map((m) => `${m.user_id} ${m.kind}`));
    const vapidDetails = { subject, publicKey: keys.publicKey, privateKey: keys.privateKey };

    for (const n of due) {
      if (muted.has(`${n.user_id} ${n.kind}`)) continue;
      const message: PushMessage = {
        tag: n.id,
        title: 'ManQI',
        body: notificationText(n),
        url: notificationPath(n),
      };
      const payload = JSON.stringify(message);
      for (const sub of subscriptions.filter((s) => s.user_id === n.user_id)) {
        // Checked when stored; checked again before the server calls it.
        if (!isPushEndpoint(sub.endpoint)) continue;
        try {
          await send(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            payload,
            {
              vapidDetails,
              TTL: PUSH_MAX_AGE_MS / 1000,
              urgency: URGENT.includes(n.kind) ? 'high' : 'normal',
              timeout: 10_000,
            },
          );
          result.sent += 1;
        } catch (err) {
          const status = err instanceof WebPushError ? err.statusCode : null;
          // The browser dropped the subscription: forget it.
          if (status === 404 || status === 410) {
            await db.deleteFrom('push_subscriptions').where('id', '=', sub.id).execute();
            result.removed += 1;
          } else {
            result.failed += 1;
            // The host only: the endpoint path identifies the browser.
            log.warn(
              { status, host: new URL(sub.endpoint).hostname, message: (err as Error).message },
              'Web Push failed',
            );
          }
        }
      }
    }
  }

  let running: Promise<void> | null = null;
  let again = false;

  function kick(log: PushLogger): void {
    if (running) {
      again = true;
      return;
    }
    running = (async () => {
      do {
        again = false;
        try {
          await run({ now: options.now(), log });
        } catch (err) {
          log.error({ err }, 'Web Push run failed');
        }
      } while (again);
    })().finally(() => {
      // In `finally`, not at the end of the function above: that may finish before `running`
      // is even assigned (a run failing before its first await), and would leave it set.
      running = null;
    });
  }

  return {
    run,
    kick,
    idle: async () => {
      while (running) await running;
    },
  };
}

/** The `notifications.push` job: catches what the hub's wake-ups missed. */
export function pushJob(sender: PushSender): Job {
  return {
    name: 'notifications.push',
    intervalMs: 30_000,
    run: async ({ now, log }) => {
      await sender.run({ now, log });
    },
  };
}
