// OIDC single sign-on (PRD IAM-05, DECISIONS A-12, B-103; ARCHITECTURE §9).
//
// The authorization code flow with PKCE (S256), `state` and `nonce`, through `openid-client`,
// which also validates the ID token: issuer, audience, expiry, nonce and, with
// enableNonRepudiationChecks, its signature against the provider's JWKS. The rules that decide
// what a valid sign-in does are pure functions in shared/domain/sso.ts.
//
// Nothing here logs or audits a code, state, nonce, token, the client secret or raw claims.

import { isDeepStrictEqual } from 'node:util';
import type { Transaction } from 'kysely';
import * as oidc from 'openid-client';
import {
  decideSsoSignIn,
  normalizeEmailClaim,
  provisionedName,
  type SsoRefusal,
} from '../../../shared/domain/sso.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import {
  DEFAULT_OIDC_SETTINGS,
  OIDC_SETTING_KEY,
  type OidcDiscoveryResult,
  type OidcLoginInfo,
  type OidcSettings,
  type OidcSettingsResponse,
  type OidcSettingsUpdate,
  oidcSettingsSchema,
} from '../../../shared/schemas/sso.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import { isUniqueViolation } from '../../db/errors.ts';
import type { Database } from '../../db/schema.ts';
import { createSession, type LoginResult, sessionTokenHash } from '../auth/service.ts';
import { createUser } from '../users/service.ts';

export const OIDC_CALLBACK_PATH = '/api/v1/auth/oidc/callback';
/** How long a started sign-in may take at the provider. */
export const PENDING_TTL_MS = 10 * 60 * 1000;
/** Started sign-ins kept at most (memory bound; the oldest are dropped first). */
const PENDING_MAX = 10_000;
/** Discovery documents are cached this long; a failure is not cached (B-103 point 9). */
export const DISCOVERY_TTL_MS = 60 * 60 * 1000;
/** Seconds the provider has to answer discovery and token requests. */
const HTTP_TIMEOUT_S = 5;
const SCOPE = 'openid email profile';

/** A started sign-in, keyed by the random value of the `manqi_oidc` cookie. */
type Pending = {
  state: string;
  nonce: string;
  verifier: string;
  next: string;
  expiresAt: number;
};

/**
 * Per-app state of the SSO flow: started sign-ins and the cached discovery. In memory, as one
 * process serves the installation (A-02); a restart only fails the sign-ins in progress.
 */
export type OidcRuntime = {
  pending: Map<string, Pending>;
  discovery: { key: string; config: oidc.Configuration; until: number } | null;
};

export function createOidcRuntime(): OidcRuntime {
  return { pending: new Map(), discovery: null };
}

// ── Settings ────────────────────────────────────────────────────────

/** The `oidc` setting with the defaults for a missing row or missing fields (SSO off). */
export async function readOidcSettings(db: Db | Transaction<Database>): Promise<OidcSettings> {
  const row = await db
    .selectFrom('settings')
    .select('setting_value')
    .where('setting_key', '=', OIDC_SETTING_KEY)
    .executeTakeFirst();
  if (!row) return DEFAULT_OIDC_SETTINGS;
  const parsed = oidcSettingsSchema.safeParse(row.setting_value);
  // Only the admin page writes it, validated; anything else means SSO off.
  return parsed.success ? parsed.data : DEFAULT_OIDC_SETTINGS;
}

/** SSO can be used: on, with an issuer and a client id. */
function isUsable(s: OidcSettings): boolean {
  return s.enabled && s.issuer !== '' && s.client_id !== '';
}

export function redirectUri(publicUrl: string): string {
  return `${publicUrl}${OIDC_CALLBACK_PATH}`;
}

function withoutSecret(s: OidcSettings): OidcSettingsResponse['settings'] {
  const { client_secret: _secret, ...rest } = s;
  return rest;
}

function settingsResponse(s: OidcSettings, publicUrl: string): OidcSettingsResponse {
  return {
    settings: withoutSecret(s),
    has_client_secret: s.client_secret !== '',
    redirect_uri: redirectUri(publicUrl),
  };
}

export async function getOidcSettings(db: Db, publicUrl: string): Promise<OidcSettingsResponse> {
  return settingsResponse(await readOidcSettings(db), publicUrl);
}

/** `GET /auth/oidc` (public): never contacts the provider (B-103 point 9). */
export async function loginInfo(db: Db): Promise<OidcLoginInfo> {
  const s = await readOidcSettings(db);
  return isUsable(s)
    ? { enabled: true, display_name: s.display_name }
    : { enabled: false, display_name: '' };
}

export type SsoAdminContext = { db: Db; now: Date; user: SessionUser; publicUrl: string };

/**
 * `PUT /sso/settings`: saves the setting with a `settings.update` audit event in the same
 * transaction. The secret is kept when omitted, replaced by a string, removed by null; the
 * audit event says only whether it changed. Equal values write nothing (no `op_id` needed).
 */
export async function saveOidcSettings(
  ctx: SsoAdminContext,
  runtime: OidcRuntime,
  body: OidcSettingsUpdate,
): Promise<OidcSettingsResponse> {
  return ctx.db.transaction().execute(async (trx) => {
    await trx
      .selectFrom('settings')
      .select('setting_key')
      .where('setting_key', '=', OIDC_SETTING_KEY)
      .forUpdate()
      .execute();
    const before = await readOidcSettings(trx);
    const { client_secret: secretInput, ...values } = body;
    const after: OidcSettings = {
      ...values,
      client_secret:
        secretInput === undefined
          ? before.client_secret
          : secretInput === null
            ? ''
            : secretInput,
    };
    if (isDeepStrictEqual(before, after)) return settingsResponse(before, ctx.publicUrl);
    const value = JSON.stringify(after);
    await trx
      .insertInto('settings')
      .values({ setting_key: OIDC_SETTING_KEY, setting_value: value, updated_at: ctx.now })
      .onConflict((oc) =>
        oc.column('setting_key').doUpdateSet({ setting_value: value, updated_at: ctx.now }),
      )
      .execute();
    const view = (s: OidcSettings) => ({
      ...withoutSecret(s),
      has_client_secret: s.client_secret !== '',
    });
    await audit(
      trx,
      { now: ctx.now, actor: userActor(ctx.user) },
      {
        action: 'settings.update',
        entity_type: 'setting',
        entity_id: OIDC_SETTING_KEY,
        details: {
          before: view(before),
          after: view(after),
          client_secret_changed: before.client_secret !== after.client_secret,
        },
      },
    );
    runtime.discovery = null;
    return settingsResponse(after, ctx.publicUrl);
  });
}

// ── Provider ────────────────────────────────────────────────────────

/** Plain http only for loopback issuers; the shared schema already refused anything else. */
function insecureAllowed(issuer: string): boolean {
  return new URL(issuer).protocol === 'http:';
}

function discover(
  issuer: string,
  clientId: string,
  clientSecret: string,
): Promise<oidc.Configuration> {
  const execute: Array<(config: oidc.Configuration) => void> = [
    oidc.enableNonRepudiationChecks,
  ];
  if (insecureAllowed(issuer)) execute.push(oidc.allowInsecureRequests);
  return oidc.discovery(
    new URL(issuer),
    clientId,
    clientSecret === '' ? undefined : clientSecret,
    clientSecret === '' ? oidc.None() : oidc.ClientSecretPost(clientSecret),
    { execute, timeout: HTTP_TIMEOUT_S },
  );
}

async function configuration(
  runtime: OidcRuntime,
  s: OidcSettings,
  now: Date,
): Promise<oidc.Configuration> {
  const key = JSON.stringify([s.issuer, s.client_id, s.client_secret]);
  const cached = runtime.discovery;
  if (cached && cached.key === key && cached.until > now.getTime()) return cached.config;
  const config = await discover(s.issuer, s.client_id, s.client_secret);
  runtime.discovery = { key, config, until: now.getTime() + DISCOVERY_TTL_MS };
  return config;
}

/** `POST /sso/test`: discovery of an unsaved issuer, so the admin sees it works. */
export async function testDiscovery(issuer: string): Promise<OidcDiscoveryResult> {
  try {
    const config = await discover(issuer, 'manqi-discovery-test', '');
    const meta = config.serverMetadata();
    const methods = meta.code_challenge_methods_supported;
    return {
      ok: true,
      issuer: meta.issuer,
      authorization_endpoint: meta.authorization_endpoint ?? '',
      token_endpoint: meta.token_endpoint ?? '',
      pkce_s256: methods === undefined || methods.includes('S256'),
    };
  } catch (err) {
    return { ok: false, message: errorSummary(err) };
  }
}

/** A short, secret-free description of an openid-client or network error. */
export function errorSummary(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    const cause = (err.cause as { code?: unknown } | undefined)?.code;
    const parts = [err.message];
    if (typeof code === 'string') parts.push(code);
    if (typeof cause === 'string') parts.push(cause);
    return parts.join(' · ');
  }
  return 'unknown error';
}

// ── Sign-in flow ────────────────────────────────────────────────────

export type SsoStart =
  | { ok: true; location: string; pendingKey: string }
  | { ok: false; error: 'unavailable'; cause?: unknown };

/** Starts a sign-in: the provider's authorization URL, and the key of the remembered checks. */
export async function startSignIn(
  ctx: { db: Db; now: Date; publicUrl: string },
  runtime: OidcRuntime,
  next: string,
): Promise<SsoStart> {
  const s = await readOidcSettings(ctx.db);
  if (!isUsable(s)) return { ok: false, error: 'unavailable' };
  let config: oidc.Configuration;
  try {
    config = await configuration(runtime, s, ctx.now);
  } catch (cause) {
    return { ok: false, error: 'unavailable', cause };
  }
  const verifier = oidc.randomPKCECodeVerifier();
  const pending: Pending = {
    state: oidc.randomState(),
    nonce: oidc.randomNonce(),
    verifier,
    next,
    expiresAt: ctx.now.getTime() + PENDING_TTL_MS,
  };
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: redirectUri(ctx.publicUrl),
    scope: SCOPE,
    response_type: 'code',
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: 'S256',
    state: pending.state,
    nonce: pending.nonce,
    ...(s.prompt_login ? { prompt: 'login' } : {}),
  });
  const pendingKey = oidc.randomState();
  remember(runtime, pendingKey, pending, ctx.now);
  return { ok: true, location: url.href, pendingKey };
}

function remember(runtime: OidcRuntime, key: string, pending: Pending, now: Date): void {
  for (const [k, p] of runtime.pending) {
    if (p.expiresAt <= now.getTime()) runtime.pending.delete(k);
  }
  while (runtime.pending.size >= PENDING_MAX) {
    const oldest = runtime.pending.keys().next().value as string;
    runtime.pending.delete(oldest);
  }
  runtime.pending.set(key, pending);
}

/** Takes (and forgets) a started sign-in: each can be completed once. */
function take(runtime: OidcRuntime, key: string | null, now: Date): Pending | null {
  if (key === null) return null;
  const pending = runtime.pending.get(key);
  runtime.pending.delete(key);
  if (!pending || pending.expiresAt <= now.getTime()) return null;
  return pending;
}

export type SsoCallback =
  | { ok: true; login: LoginResult; next: string }
  | {
      ok: false;
      error: 'unavailable' | 'failed' | SsoRefusal;
      /** For the server log only (never shown, never audited). */
      cause?: unknown;
    };

/**
 * Completes a sign-in from the provider's redirect: checks the pending sign-in, lets
 * openid-client validate the response and the ID token, then applies the B-103 rules.
 * `previousSession`: the session token the browser sent, ended here (a new id is issued).
 */
export async function completeSignIn(
  ctx: { db: Db; now: Date; publicUrl: string },
  runtime: OidcRuntime,
  input: { search: string; pendingKey: string | null; previousSession: string | null },
): Promise<SsoCallback> {
  const s = await readOidcSettings(ctx.db);
  if (!isUsable(s)) return { ok: false, error: 'unavailable' };
  const pending = take(runtime, input.pendingKey, ctx.now);
  if (!pending) return { ok: false, error: 'failed', cause: 'no pending sign-in' };
  let config: oidc.Configuration;
  try {
    config = await configuration(runtime, s, ctx.now);
  } catch (cause) {
    return { ok: false, error: 'unavailable', cause };
  }
  let claims: oidc.IDToken;
  try {
    const tokens = await oidc.authorizationCodeGrant(
      config,
      new URL(`${redirectUri(ctx.publicUrl)}${input.search}`),
      {
        pkceCodeVerifier: pending.verifier,
        expectedState: pending.state,
        expectedNonce: pending.nonce,
        idTokenExpected: true,
      },
    );
    const idClaims = tokens.claims();
    if (!idClaims) return { ok: false, error: 'failed', cause: 'no ID token' };
    claims = idClaims;
  } catch (cause) {
    return { ok: false, error: 'failed', cause };
  }
  return signInWithClaims(ctx, s, claims, pending.next, input.previousSession);
}

/** Applies the B-103 rules to validated claims, in one transaction with its audit events. */
async function signInWithClaims(
  ctx: { db: Db; now: Date },
  s: OidcSettings,
  claims: oidc.IDToken,
  next: string,
  previousSession: string | null,
): Promise<SsoCallback> {
  const issuer = claims.iss;
  const subject = claims.sub;
  try {
    return await ctx.db.transaction().execute(async (trx): Promise<SsoCallback> => {
      const linked = await trx
        .selectFrom('users')
        .select(['id', 'disabled_at', 'oidc_subject'])
        .where('oidc_issuer', '=', issuer)
        .where('oidc_subject', '=', subject)
        .forUpdate()
        .executeTakeFirst();
      const email = normalizeEmailClaim(claims.email);
      const byEmail =
        !linked && email !== null
          ? await trx
              .selectFrom('users')
              .select(['id', 'disabled_at', 'oidc_subject'])
              .where('email', '=', email)
              .forUpdate()
              .executeTakeFirst()
          : undefined;
      const account = (row: typeof linked) =>
        row
          ? { id: row.id, disabled: row.disabled_at !== null, linked: row.oidc_subject !== null }
          : null;
      const decision = decideSsoSignIn({
        claims: { email: claims.email, email_verified: claims.email_verified },
        settings: s,
        linkedUser: account(linked),
        emailUser: account(byEmail),
      });

      if (decision.kind === 'refuse') {
        // A valid ID token: the provider vouched for this identity (B-103 point 12).
        await audit(
          trx,
          { now: ctx.now, actor: { type: 'system' } },
          {
            action: 'auth.sso_failed',
            entity_type: 'user',
            entity_id: decision.user_id,
            details: { reason: decision.reason, email: email ?? null, issuer },
          },
        );
        return { ok: false, error: decision.reason };
      }

      let userId: string;
      if (decision.kind === 'sign_in') {
        userId = decision.user_id;
      } else if (decision.kind === 'link') {
        userId = decision.user_id;
        await trx
          .updateTable('users')
          .set({ oidc_issuer: issuer, oidc_subject: subject, updated_at: ctx.now })
          .where('id', '=', userId)
          .execute();
        await audit(
          trx,
          { now: ctx.now, actor: { type: 'user', id: userId } },
          {
            action: 'user.sso_link',
            entity_type: 'user',
            entity_id: userId,
            details: { issuer, email: decision.email },
          },
        );
      } else {
        const created = await createUser(
          trx,
          { now: ctx.now, actor: { type: 'system' } },
          {
            email: decision.email,
            name: provisionedName(claims.name, decision.email),
            role: s.default_role,
            password_hash: null,
            is_password_temporary: false,
            site_ids: [],
            oidc: { issuer, subject },
          },
          { via: 'sso', issuer },
        );
        userId = created.id;
      }

      if (previousSession !== null) {
        await trx
          .deleteFrom('sessions')
          .where('token_hash', '=', sessionTokenHash(previousSession))
          .execute();
      }
      const login = await createSession({ db: trx, now: ctx.now }, userId, 'oidc');
      await audit(
        trx,
        { now: ctx.now, actor: { type: 'user', id: userId } },
        {
          action: 'auth.login',
          entity_type: 'user',
          entity_id: userId,
          details: { method: 'oidc' },
        },
      );
      return { ok: true, login, next };
    });
  } catch (cause) {
    // Two sign-ins racing to link or provision the same identity or email.
    if (
      isUniqueViolation(cause, 'users_oidc_identity_key') ||
      isUniqueViolation(cause, 'users_email_key') ||
      (cause as { code?: unknown }).code === 'EMAIL_TAKEN'
    ) {
      return { ok: false, error: 'failed', cause };
    }
    throw cause;
  }
}
