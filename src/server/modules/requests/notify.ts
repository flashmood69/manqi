// Notifications of work requests (DECISIONS B-11, B-30, B-70): "submitted" to the users the
// request is routed to (else the site's managers), and "moved to your category" to the people
// newly responsible after a recategorization. Written in the change's transaction; nobody is
// told of their own action.

import { recategorizedRecipients, recipients } from '../../../shared/domain/notifications.ts';
import { requestNumber, titleFromDescription } from '../../../shared/schemas/requests.ts';
import type { Db } from '../../db/connection.ts';
import { notify } from '../notifications/service.ts';
import { requestRecipients } from './routing.ts';

export type NotifiedRequest = {
  id: string;
  site_id: string;
  number: number;
  category_id: string | null;
  description: string;
};

function params(request: NotifiedRequest) {
  return {
    number: requestNumber(request.number),
    summary: titleFromDescription(request.description),
  };
}

/** A new request (in-app or portal; `actorId` null for the portal). */
export async function notifyRequestSubmitted(
  trx: Db,
  now: Date,
  input: { request: NotifiedRequest; actorId: string | null },
): Promise<void> {
  const { request } = input;
  const routed = await requestRecipients(trx, request.site_id, request.category_id);
  await notify(trx, now, {
    user_ids: recipients(routed, input.actorId),
    kind: 'request_submitted',
    site_id: request.site_id,
    entity_type: 'work_request',
    entity_id: request.id,
    params: params(request),
  });
}

/** A request moved from `beforeCategoryId` to its current category. */
export async function notifyRequestRecategorized(
  trx: Db,
  now: Date,
  input: { request: NotifiedRequest; beforeCategoryId: string | null; actorId: string },
): Promise<void> {
  const { request } = input;
  const [before, after] = await Promise.all([
    requestRecipients(trx, request.site_id, input.beforeCategoryId),
    requestRecipients(trx, request.site_id, request.category_id),
  ]);
  const userIds = recategorizedRecipients({ before, after, actorId: input.actorId });
  if (userIds.length === 0) return;
  const category =
    request.category_id === null
      ? null
      : await trx
          .selectFrom('lookups')
          .select('label')
          .where('id', '=', request.category_id)
          .executeTakeFirst();
  await notify(trx, now, {
    user_ids: userIds,
    kind: 'request_recategorized',
    site_id: request.site_id,
    entity_type: 'work_request',
    entity_id: request.id,
    params: { ...params(request), category: category?.label ?? '—' },
  });
}
