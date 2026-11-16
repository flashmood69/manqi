// Request authentication (ARCHITECTURE §9): reads the session cookie on /api requests, sets
// `request.user`, and re-sends the cookie when the session's sliding expiry moved.
// Routes that need a signed-in user call requireUser(); permissions are checked with
// authorize() on top of it.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../shared/errors.ts';
import type { SessionUser } from '../../shared/schemas/auth.ts';
import type { Db } from '../db/connection.ts';
import { authenticate, SESSION_TTL_MS } from '../modules/auth/service.ts';

declare module 'fastify' {
  interface FastifyRequest {
    /** The clock at the start of this request: the `ctx.now` of everything it does. */
    now: Date;
    /** The signed-in user, or null. Set for /api requests only. */
    user: SessionUser | null;
    /** The raw session token of a valid session (for logout). */
    sessionToken: string | null;
    /** The id of that session. */
    sessionId: string | null;
  }
}

export const SESSION_COOKIE = 'manqi_session';

/**
 * What a user with a temporary password may still call (DECISIONS B-21): who am I, sign out,
 * and change the password. Everything else answers 403 PASSWORD_CHANGE_REQUIRED.
 */
const ALLOWED_WITH_TEMPORARY_PASSWORD = new Set([
  'GET /api/v1/auth/me',
  'POST /api/v1/auth/logout',
  'POST /api/v1/auth/password',
]);

export type CookiePolicy = {
  /** `Secure` flag: on when ManQI is reached over https (MANQI_PUBLIC_URL). */
  secure: boolean;
};

/** The session token from the Cookie header, or null. */
export function readSessionCookie(app: FastifyInstance, request: FastifyRequest): string | null {
  const header = request.headers.cookie;
  if (!header) return null;
  const value = app.parseCookie(header)[SESSION_COOKIE];
  return value ? value : null;
}

export function setSessionCookie(reply: FastifyReply, token: string, policy: CookiePolicy): void {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: policy.secure,
    maxAge: SESSION_TTL_MS / 1000,
  });
}

export function clearSessionCookie(reply: FastifyReply, policy: CookiePolicy): void {
  reply.setCookie(SESSION_COOKIE, '', {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: policy.secure,
    maxAge: 0,
  });
}

/** The signed-in user; 401 UNAUTHENTICATED otherwise. */
export function requireUser(request: FastifyRequest): SessionUser {
  if (!request.user) throw new AppError('UNAUTHENTICATED', 'Sign in to continue.');
  return request.user;
}

export function registerAuthentication(
  app: FastifyInstance,
  options: { db: Db; now: () => Date; cookie: CookiePolicy },
): void {
  // A Date is a reference type, which Fastify refuses as a decorator default; the first
  // onRequest hook below sets it on every request.
  app.decorateRequest('now', null as unknown as Date);
  app.decorateRequest('user', null);
  app.decorateRequest('sessionToken', null);
  app.decorateRequest('sessionId', null);

  app.addHook('onRequest', async (request) => {
    request.now = options.now();
  });

  app.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/api/')) return;
    const token = readSessionCookie(app, request);
    if (token === null) return;
    const result = await authenticate({ db: options.db, now: request.now }, token);
    if (!result) return;
    request.user = result.user;
    request.sessionToken = token;
    request.sessionId = result.sessionId;
    if (result.refreshed) setSessionCookie(reply, token, options.cookie);
    if (
      result.user.is_password_temporary &&
      !ALLOWED_WITH_TEMPORARY_PASSWORD.has(`${request.method} ${request.routeOptions.url}`)
    ) {
      throw new AppError(
        'PASSWORD_CHANGE_REQUIRED',
        'Change your temporary password before continuing.',
      );
    }
  });
}
