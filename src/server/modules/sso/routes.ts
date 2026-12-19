// OIDC single sign-on routes (PRD IAM-05, DECISIONS A-12, B-103; ARCHITECTURE §9).
//
// Public, for the browser's sign-in (they need no authorize(): they open a session):
//   GET /auth/oidc            whether the login page shows the SSO button
//   GET /auth/oidc/start      remembers PKCE, state and nonce; redirects to the provider
//   GET /auth/oidc/callback   the provider's redirect; opens a session; redirects into the app
// Admins only (`settings.manage`): GET/PUT /sso/settings, POST /sso/test.
//
// Start and callback are page navigations, so they always answer with a redirect: into the app,
// or to `/login?sso_error=<code>`.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../../shared/errors.ts';
import { safeNext } from '../../../shared/redirect.ts';
import { testOidcDiscoverySchema, updateOidcSettingsSchema } from '../../../shared/schemas/sso.ts';
import type { Db } from '../../db/connection.ts';
import { type CookiePolicy, readSessionCookie, setSessionCookie } from '../../http/auth.ts';
import { authorize } from '../../http/authorize.ts';
import {
  completeSignIn,
  createOidcRuntime,
  errorSummary,
  getOidcSettings,
  loginInfo,
  PENDING_TTL_MS,
  saveOidcSettings,
  startSignIn,
  testDiscovery,
} from './service.ts';

export const OIDC_COOKIE = 'manqi_oidc';
const OIDC_COOKIE_PATH = '/api/v1/auth/oidc';

/** Starts and callbacks per client address (B-103 point 13). */
export const SSO_RATE_LIMIT = { max: 30, timeWindowMs: 15 * 60 * 1000 } as const;

function loginError(code: string): string {
  return `/login?sso_error=${code}`;
}

/** A redirect to the login page for any error of these routes (they are page navigations). */
function redirectOnError(error: unknown, request: FastifyRequest, reply: FastifyReply) {
  if (error instanceof AppError && error.code === 'RATE_LIMITED') {
    request.log.warn('SSO rate limit reached');
    return reply.redirect(loginError('rate_limited'));
  }
  request.log.error({ err: error }, 'SSO sign-in error');
  return reply.redirect(loginError('failed'));
}

const RATE_LIMIT = {
  rateLimit: {
    max: SSO_RATE_LIMIT.max,
    timeWindow: SSO_RATE_LIMIT.timeWindowMs,
    errorResponseBuilder: () => new AppError('RATE_LIMITED', 'Too many sign-in attempts.'),
  },
};

export async function ssoRoutes(
  app: FastifyInstance,
  options: { db: Db; cookie: CookiePolicy; publicUrl: string },
): Promise<void> {
  const { db, cookie, publicUrl } = options;
  const runtime = createOidcRuntime();

  function readPendingCookie(request: FastifyRequest): string | null {
    const header = request.headers.cookie;
    if (!header) return null;
    return app.parseCookie(header)[OIDC_COOKIE] || null;
  }

  function setPendingCookie(reply: FastifyReply, value: string, maxAgeMs: number) {
    reply.setCookie(OIDC_COOKIE, value, {
      path: OIDC_COOKIE_PATH,
      httpOnly: true,
      // Lax: sent on the provider's top-level redirect back to the callback.
      sameSite: 'lax',
      secure: cookie.secure,
      maxAge: maxAgeMs / 1000,
    });
  }

  app.get('/auth/oidc', async () => loginInfo(db));

  app.get(
    '/auth/oidc/start',
    { config: RATE_LIMIT, errorHandler: redirectOnError },
    async (request, reply) => {
      const query = request.query as { next?: unknown };
      const next = safeNext(typeof query.next === 'string' ? query.next : null);
      const result = await startSignIn({ db, now: request.now, publicUrl }, runtime, next);
      if (!result.ok) {
        if (result.cause !== undefined) {
          request.log.warn({ cause: errorSummary(result.cause) }, 'SSO provider not reachable');
        }
        return reply.redirect(loginError(result.error));
      }
      setPendingCookie(reply, result.pendingKey, PENDING_TTL_MS);
      return reply.redirect(result.location);
    },
  );

  app.get(
    '/auth/oidc/callback',
    { config: RATE_LIMIT, errorHandler: redirectOnError },
    async (request, reply) => {
      const q = request.url.indexOf('?');
      const result = await completeSignIn({ db, now: request.now, publicUrl }, runtime, {
        search: q === -1 ? '' : request.url.slice(q),
        pendingKey: readPendingCookie(request),
        previousSession: readSessionCookie(app, request),
      });
      // The started sign-in is used up either way.
      setPendingCookie(reply, '', 0);
      if (!result.ok) {
        request.log.warn(
          {
            reason: result.error,
            ...(result.cause !== undefined ? { cause: errorSummary(result.cause) } : {}),
          },
          'SSO sign-in failed',
        );
        return reply.redirect(loginError(result.error));
      }
      setSessionCookie(reply, result.login.token, cookie);
      request.log.info({ user_id: result.login.user.id }, 'SSO sign-in succeeded');
      return reply.redirect(result.next);
    },
  );

  app.get('/sso/settings', async (request) => {
    authorize(request, 'settings.manage');
    return getOidcSettings(db, publicUrl);
  });

  app.put('/sso/settings', async (request) => {
    const user = authorize(request, 'settings.manage');
    const body = updateOidcSettingsSchema.parse(request.body);
    return saveOidcSettings({ db, now: request.now, user, publicUrl }, runtime, body);
  });

  app.post('/sso/test', async (request) => {
    authorize(request, 'settings.manage');
    const body = testOidcDiscoverySchema.parse(request.body);
    return testDiscovery(body.issuer);
  });
}
