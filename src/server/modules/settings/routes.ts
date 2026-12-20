// /api/v1/settings/permissions: the matrix settings of PRD §13 (DECISIONS B-110). Admins only
// (`settings.manage`). Every user gets the values with their session (`/auth/me`).

import type { FastifyInstance } from 'fastify';
import { updatePermissionSettingsSchema } from '../../../shared/schemas/settings.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { readPermissionSettings, savePermissionSettings } from './service.ts';

export async function settingsRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/settings/permissions', async (request) => {
    authorize(request, 'settings.manage');
    return readPermissionSettings(db);
  });

  app.put('/settings/permissions', async (request) => {
    const user = authorize(request, 'settings.manage');
    const body = updatePermissionSettingsSchema.parse(request.body);
    return savePermissionSettings({ db, now: request.now, user }, body);
  });
}
