// /api/v1/users: Admin only (PRD §13 "Users … Admin"). Users are global records (no site), so
// admins see all of them.

import type { FastifyInstance } from 'fastify';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import {
  createUserSchema,
  temporaryPasswordSchema,
  updateUserSchema,
  userListQuerySchema,
} from '../../../shared/schemas/users.ts';
import type { Db } from '../../db/connection.ts';
import { authorize } from '../../http/authorize.ts';
import {
  createUserByAdmin,
  getUser,
  listUsers,
  setTemporaryPassword,
  setUserDisabled,
  updateUser,
} from './service.ts';

export async function usersRoutes(app: FastifyInstance, options: { db: Db }): Promise<void> {
  const { db } = options;

  app.get('/users', async (request) => {
    const user = authorize(request, 'users.manage');
    const query = userListQuerySchema.parse(request.query);
    return listUsers({ db, now: request.now, user }, query);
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
}
