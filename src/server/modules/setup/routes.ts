// /api/v1/setup: public by design (there is no user yet). The one-time token is the credential.

import type { FastifyInstance } from 'fastify';
import type { SessionResponse } from '../../../shared/schemas/auth.ts';
import { type SetupStatus, setupRequestSchema } from '../../../shared/schemas/setup.ts';
import type { Db } from '../../db/connection.ts';
import { type CookiePolicy, setSessionCookie } from '../../http/auth.ts';
import { completeSetup, isSetupNeeded, type SetupState } from './service.ts';

export async function setupRoutes(
  app: FastifyInstance,
  options: { db: Db; cookie: CookiePolicy; setup: SetupState },
): Promise<void> {
  const { db, cookie, setup } = options;

  app.get('/setup', async (): Promise<SetupStatus> => ({ needed: await isSetupNeeded(db, setup) }));

  app.post('/setup', async (request, reply): Promise<SessionResponse> => {
    const body = setupRequestSchema.parse(request.body);
    const result = await completeSetup({ db, now: request.now }, setup, body);
    setSessionCookie(reply, result.token, cookie);
    request.log.info({ user_id: result.user.id }, 'First-run setup completed');
    reply.status(201);
    return { user: result.user };
  });
}
