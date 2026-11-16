// /api/v1/push (ARCHITECTURE §13, DECISIONS B-11, B-68): every role manages Web Push for itself
// (`notifications.view_own`). Only endpoints of known push services are accepted.

import type { FastifyInstance } from 'fastify';
import {
  pushMutesSchema,
  pushSubscriptionSchema,
  pushUnsubscribeSchema,
} from '../../../shared/schemas/push.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { getPushSettings, removeSubscription, saveSubscription, setMutes } from './service.ts';

export async function pushRoutes(
  app: FastifyInstance,
  options: { db: Db; enabled: boolean },
): Promise<void> {
  const { db, enabled } = options;

  app.get('/push', async (request) => {
    const user = authorize(request, 'notifications.view_own');
    return getPushSettings({ db, now: request.now, user }, enabled);
  });

  app.put('/push/subscription', async (request, reply) => {
    const user = authorize(request, 'notifications.view_own');
    const body = pushSubscriptionSchema.parse(request.body);
    // Set together with request.user by the authentication hook.
    await saveSubscription({ db, now: request.now, user }, request.sessionId as string, body);
    return reply.status(204).send();
  });

  app.post('/push/unsubscribe', async (request, reply) => {
    const user = authorize(request, 'notifications.view_own');
    const { endpoint } = pushUnsubscribeSchema.parse(request.body);
    await removeSubscription({ db, now: request.now, user }, endpoint);
    return reply.status(204).send();
  });

  app.put('/push/mutes', async (request) => {
    const user = authorize(request, 'notifications.view_own');
    const { muted_kinds } = pushMutesSchema.parse(request.body);
    const ctx = { db, now: request.now, user };
    await setMutes(ctx, muted_kinds);
    return getPushSettings(ctx, enabled);
  });
}
