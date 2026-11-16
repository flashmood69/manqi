// In-app notifications (ARCHITECTURE §13, DECISIONS B-11, B-67). notify() is called by the
// services whose changes notify someone (wired by the next M8 task), in their transaction, so a
// rolled-back change notifies nobody. Users read and mark only their own notifications, and
// only those of their current sites (Admins: all), like every other list.
//
// Each new or read notification sends a NOTIFY for its user only (`entity` `notification`),
// so the bell of every open tab of that user refreshes (http/live-events.ts). Reading is
// personal UI state, not a business change: it writes no audit event (B-67).

import { type Kysely, sql, type Transaction } from 'kysely';
import { AppError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import type {
  Notification,
  NotificationEntity,
  NotificationKind,
  NotificationList,
  NotificationListQuery,
  NotificationParams,
} from '../../../shared/schemas/notifications.ts';
import { CHANGES_CHANNEL } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import type { Database } from '../../db/schema.ts';
import { siteScope } from '../../http/authorize.ts';

export type NotificationsContext = { db: Db; now: Date; user: SessionUser };

export type NewNotification = {
  /** Recipients; duplicates are notified once. */
  user_ids: readonly string[];
  kind: NotificationKind;
  site_id: string | null;
  entity_type: NotificationEntity;
  entity_id: string;
  params: NotificationParams;
};

/** The NOTIFY that refreshes the notifications of `userId` (read by the real-time hub). */
function changedFor(userId: unknown, id: unknown) {
  return sql<string>`pg_notify(${CHANGES_CHANNEL}, json_build_object('entity', 'notification', 'id', ${id}::uuid, 'user_id', ${userId}::uuid)::text)`;
}

/** Inserts one notification per recipient in the caller's transaction. */
export async function notify(
  db: Kysely<Database> | Transaction<Database>,
  now: Date,
  input: NewNotification,
): Promise<void> {
  const userIds = [...new Set(input.user_ids)];
  if (userIds.length === 0) return;
  await db
    .insertInto('notifications')
    .values(
      userIds.map((userId) => ({
        id: newId(),
        user_id: userId,
        site_id: input.site_id,
        kind: input.kind,
        entity_type: input.entity_type,
        entity_id: input.entity_id,
        params: JSON.stringify(input.params),
        created_at: now,
      })),
    )
    .returning(
      sql<string>`pg_notify(${CHANGES_CHANNEL}, json_build_object('entity', 'notification', 'id', id, 'user_id', user_id)::text)`.as(
        'notified',
      ),
    )
    .execute();
}

/** The enabled Managers of a site (not Admins: they have no sites, B-44). */
export async function siteManagerIds(db: Db, siteId: string): Promise<string[]> {
  const rows = await db
    .selectFrom('users as u')
    .innerJoin('user_sites as us', 'us.user_id', 'u.id')
    .select('u.id')
    .where('us.site_id', '=', siteId)
    .where('u.role', '=', 'manager')
    .where('u.disabled_at', 'is', null)
    .execute();
  return rows.map((r) => r.id);
}

/** The user's notifications in their current sites (any site for Admins). */
function visibleQuery(ctx: NotificationsContext) {
  const scope = siteScope(ctx.user);
  let query = ctx.db
    .selectFrom('notifications as n')
    .leftJoin('sites as s', 's.id', 'n.site_id')
    .where('n.user_id', '=', ctx.user.id);
  if (scope !== null) {
    query = query.where((eb) =>
      scope.length === 0
        ? eb('n.site_id', 'is', null)
        : eb.or([eb('n.site_id', 'is', null), eb('n.site_id', 'in', scope)]),
    );
  }
  return query;
}

function selectNotification(ctx: NotificationsContext) {
  return visibleQuery(ctx).select([
    'n.id',
    'n.kind',
    'n.site_id',
    's.time_zone as site_time_zone',
    'n.entity_type',
    'n.entity_id',
    'n.params',
    'n.created_at',
    'n.read_at',
  ]);
}

type Row = Awaited<ReturnType<ReturnType<typeof selectNotification>['execute']>>[number];

function toNotification(row: Row): Notification {
  return {
    ...row,
    created_at: row.created_at.toISOString(),
    read_at: row.read_at?.toISOString() ?? null,
  };
}

/** Newest first; `unread` counts every unread notification, whatever the filter. */
export async function listNotifications(
  ctx: NotificationsContext,
  query: NotificationListQuery,
): Promise<NotificationList> {
  let items = selectNotification(ctx);
  let total = visibleQuery(ctx).select((eb) => eb.fn.countAll<number>().as('n'));
  if (query.unread) {
    items = items.where('n.read_at', 'is', null);
    total = total.where('n.read_at', 'is', null);
  }
  const [rows, counted, unread] = await Promise.all([
    items
      .orderBy('n.created_at', 'desc')
      .orderBy('n.id', 'desc')
      .limit(query.limit)
      .offset(query.offset)
      .execute(),
    total.executeTakeFirstOrThrow(),
    visibleQuery(ctx)
      .where('n.read_at', 'is', null)
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .executeTakeFirstOrThrow(),
  ]);
  return { items: rows.map(toNotification), total: counted.n, unread: unread.n };
}

/** Marks one notification read; repeating it changes nothing. Others' are not found. */
export async function markRead(ctx: NotificationsContext, id: string): Promise<Notification> {
  const row = await selectNotification(ctx).where('n.id', '=', id).executeTakeFirst();
  if (!row) throw new AppError('NOT_FOUND', 'Notification not found.', { id });
  if (row.read_at !== null) return toNotification(row);
  const updated = await ctx.db
    .updateTable('notifications')
    .set({ read_at: ctx.now })
    .where('id', '=', id)
    .where('read_at', 'is', null)
    .returning(['read_at', changedFor(ctx.user.id, id).as('notified')])
    .executeTakeFirst();
  return toNotification({ ...row, read_at: updated?.read_at ?? ctx.now });
}

/**
 * Marks every unread notification created up to now read; one that arrives meanwhile stays
 * unread. Returns how many were marked.
 */
export async function markAllRead(ctx: NotificationsContext): Promise<{ marked: number }> {
  const ids = visibleQuery(ctx)
    .select('n.id')
    .where('n.read_at', 'is', null)
    .where('n.created_at', '<=', ctx.now);
  return ctx.db.transaction().execute(async (trx) => {
    const marked = await trx
      .updateTable('notifications')
      .set({ read_at: ctx.now })
      .where('id', 'in', ids)
      .where('read_at', 'is', null)
      .returning('id')
      .execute();
    if (marked.length > 0) {
      await sql`select ${changedFor(ctx.user.id, null)}`.execute(trx);
    }
    return { marked: marked.length };
  });
}
