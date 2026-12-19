// /api/v1/users: Admin only (PRD §13 "Users … Admin"). Users are global records (no site), so
// admins see all of them.

import type { FastifyInstance } from 'fastify';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import { importRequestSchema, type UsersImportReport } from '../../../shared/schemas/import.ts';
import {
  createUserSchema,
  temporaryPasswordSchema,
  updateUserSchema,
  userListQuerySchema,
} from '../../../shared/schemas/users.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import { EXPORT_MAX_ROWS, sendExport } from '../../http/export.ts';
import { runImport } from '../../import/framework.ts';
import { IMPORT_BODY_LIMIT } from '../sites/routes.ts';
import { listSites } from '../sites/service.ts';
import { USER_COLUMNS, usersImporter } from './import.ts';
import {
  createUserByAdmin,
  getUser,
  listUsers,
  setTemporaryPassword,
  setUserDisabled,
  unlinkSso,
  updateUser,
} from './service.ts';

export async function usersRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/users', async (request, reply) => {
    const user = authorize(request, 'users.manage');
    const query = userListQuerySchema.parse(request.query);
    const ctx = { db, now: request.now, user };
    if (!query.format) return listUsers(ctx, query);
    const { items } = await listUsers(ctx, { ...query, limit: EXPORT_MAX_ROWS, offset: 0 });
    // Site ids become codes, so the CSV has exactly the import columns.
    const sites = await listSites(ctx, {
      include_archived: true,
      limit: EXPORT_MAX_ROWS,
      offset: 0,
    });
    const code = new Map(sites.items.map((s) => [s.id, s.code]));
    return sendExport(reply, {
      now: request.now,
      name: 'users',
      context: { db, user, title: 'Users', query },
      format: query.format,
      items,
      csv: {
        header: [...USER_COLUMNS],
        row: (u) => [u.email, u.name, u.role, u.site_ids.map((id) => code.get(id) ?? id).join('|')],
      },
    });
  });

  app.post('/users/import', { bodyLimit: IMPORT_BODY_LIMIT }, async (request, reply) => {
    const user = authorize(request, 'users.manage');
    const body = importRequestSchema.parse(request.body);
    const { report, result } = await runImport({ db, now: request.now, user }, usersImporter, body);
    // New users' temporary passwords are in this answer only.
    reply.header('cache-control', 'no-store');
    const answer: UsersImportReport = { ...report, passwords: result?.passwords ?? [] };
    return answer;
  });

  app.get('/users/:id', async (request) => {
    const user = authorize(request, 'users.manage');
    const { id } = idParamsSchema.parse(request.params);
    return getUser({ db, now: request.now, user }, id);
  });

  app.post('/users', async (request, reply) => {
    const user = authorize(request, 'users.manage');
    const body = createUserSchema.parse(request.body);
    const created = await createUserByAdmin({ db, now: request.now, user }, body);
    reply.status(201);
    return created;
  });

  app.patch('/users/:id', async (request) => {
    const user = authorize(request, 'users.manage');
    const { id } = idParamsSchema.parse(request.params);
    const body = updateUserSchema.parse(request.body);
    return updateUser({ db, now: request.now, user }, id, body);
  });

  app.post('/users/:id/disable', async (request) => {
    const user = authorize(request, 'users.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setUserDisabled({ db, now: request.now, user }, id, true);
  });

  app.post('/users/:id/enable', async (request) => {
    const user = authorize(request, 'users.manage');
    const { id } = idParamsSchema.parse(request.params);
    return setUserDisabled({ db, now: request.now, user }, id, false);
  });

  app.post('/users/:id/temporary-password', async (request) => {
    const user = authorize(request, 'users.manage');
    const { id } = idParamsSchema.parse(request.params);
    const body = temporaryPasswordSchema.parse(request.body);
    return setTemporaryPassword({ db, now: request.now, user }, id, body.password);
  });

  // Unbinds the user's SSO identity (DECISIONS B-103 point 6); idempotent.
  app.post('/users/:id/sso-unlink', async (request) => {
    const user = authorize(request, 'users.manage');
    const { id } = idParamsSchema.parse(request.params);
    return unlinkSso({ db, now: request.now, user }, id);
  });
}
