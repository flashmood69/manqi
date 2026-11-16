// /api/v1/notifications (ARCHITECTURE §13, DECISIONS B-11, B-67): every role reads and marks
// its own notifications. Another user's notification is reported as not found.

import type { FastifyInstance } from 'fastify';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import { notificationListQuerySchema } from '../../../shared/schemas/notifications.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { listNotifications, markAllRead, markRead } from './service.ts';

export async function notificationsRoutes(
  app: FastifyInstance,
  options: { db: Db },
): Promise<void> {
  const { db } = options;

  app.get('/notifications', async (request) => {
    const user = authorize(request, 'notifications.view_own');
    const query = notificationListQuerySchema.parse(request.query);
    return listNotifications({ db, now: request.now, user }, query);
  });

  // Static path before /notifications/:id.
  app.post('/notifications/read-all', async (request) => {
    const user = authorize(request, 'notifications.view_own');
    return markAllRead({ db, now: request.now, user });
  });

  app.post('/notifications/:id/read', async (request) => {
    const user = authorize(request, 'notifications.view_own');
    const { id } = idParamsSchema.parse(request.params);
    return markRead({ db, now: request.now, user }, id);
  });
}
