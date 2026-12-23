// /api/v1/auth: login, logout, me, password, locale (ARCHITECTURE §9). These act on the caller's own
// session and account, so they need no authorize(): login is public, the rest require a
// signed-in user.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from '../../../shared/errors.ts';
import {
  changeLocaleSchema,
  loginRequestSchema,
  type SessionResponse,
} from '../../../shared/schemas/auth.ts';
import { changePasswordSchema } from '../../../shared/schemas/users.ts';
import type { Db } from '../../db/connection.ts';
import {
  type CookiePolicy,
  clearSessionCookie,
  readSessionCookie,
  requireUser,
  setSessionCookie,
} from '../../http/auth.ts';
import { changeLocale, changePassword, login, logout } from './service.ts';

/** Login attempts per IP + email address (ARCHITECTURE §9). */
export const LOGIN_RATE_LIMIT = { max: 10, timeWindowMs: 15 * 60 * 1000 } as const;

function loginRateKey(request: FastifyRequest): string {
  const body = request.body as { email?: unknown } | undefined;
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  return `${request.ip}|${email}`;
}

export async function authRoutes(
  app: FastifyInstance,
  options: { db: Db; cookie: CookiePolicy },
): Promise<void> {
  const { db, cookie } = options;

  app.post(
    '/auth/login',
    {
      config: {
        rateLimit: {
          max: LOGIN_RATE_LIMIT.max,
          timeWindow: LOGIN_RATE_LIMIT.timeWindowMs,
          // After body parsing, so the key can include the email.
          hook: 'preHandler',
          keyGenerator: loginRateKey,
          errorResponseBuilder: () =>
            new AppError('RATE_LIMITED', 'Too many login attempts. Try again in 15 minutes.'),
        },
      },
    },
    async (request, reply): Promise<SessionResponse> => {
      const body = loginRequestSchema.parse(request.body);
      const result = await login({ db, now: request.now }, body.email, body.password);
      if (!result) {
        request.log.warn({ email: body.email }, 'Login failed');
        throw new AppError('INVALID_CREDENTIALS', 'Email or password is wrong.');
      }
      setSessionCookie(reply, result.token, cookie);
      request.log.info({ user_id: result.user.id }, 'Login succeeded');
      return { user: result.user };
    },
  );

  app.post('/auth/logout', async (request, reply) => {
    // Also ends an expired or unknown session's cookie; the row may already be gone.
    const token = request.sessionToken ?? readSessionCookie(app, request);
    if (token !== null) await logout({ db, now: request.now }, token);
    clearSessionCookie(reply, cookie);
    return reply.status(204).send();
  });

  app.get('/auth/me', async (request): Promise<SessionResponse> => {
    return { user: requireUser(request) };
  });

  app.post('/auth/password', async (request): Promise<SessionResponse> => {
    const user = requireUser(request);
    const body = changePasswordSchema.parse(request.body);
    // requireUser() succeeded, so the hook found a valid session token.
    const token = request.sessionToken as string;
    return { user: await changePassword({ db, now: request.now }, user.id, token, body) };
  });

  app.put('/auth/locale', async (request): Promise<SessionResponse> => {
    const user = requireUser(request);
    const { locale } = changeLocaleSchema.parse(request.body);
    await changeLocale({ db, now: request.now }, user.id, locale);
    return { user: { ...user, locale } };
  });
}
