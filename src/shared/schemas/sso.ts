// OIDC single sign-on settings and the public login-page info (PRD IAM-05, DECISIONS A-12,
// B-103). One provider: one `settings` row (`setting_key = 'oidc'`, a jsonb object); a missing
// row or missing fields mean the defaults (SSO off).

import { z } from 'zod';
import { issuerUrlProblem, normalizeDomains } from '../domain/sso.ts';

export const OIDC_SETTING_KEY = 'oidc';

/** Roles an auto-provisioned user may get (B-103 point 5). */
export const PROVISION_ROLES = ['technician', 'requester'] as const;
export type ProvisionRole = (typeof PROVISION_ROLES)[number];

/** The stored setting. `client_secret` never leaves the server (point 10). */
export const oidcSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  /** Shown on the login button: "Sign in with <display_name>". */
  display_name: z.string().default(''),
  issuer: z.string().default(''),
  client_id: z.string().default(''),
  /** Empty: a public client (PKCE only, no client authentication). */
  client_secret: z.string().default(''),
  /** Accept `email` without `email_verified = true` (Microsoft Entra ID; point 1). */
  trust_unverified_email: z.boolean().default(false),
  /** Always ask the provider for the password (`prompt=login`; point 8). */
  prompt_login: z.boolean().default(false),
  auto_provision: z.boolean().default(false),
  default_role: z.enum(PROVISION_ROLES).default('requester'),
  allowed_domains: z.array(z.string()).default([]),
});
export type OidcSettings = z.infer<typeof oidcSettingsSchema>;

export const DEFAULT_OIDC_SETTINGS: OidcSettings = oidcSettingsSchema.parse({});

/** Domains as typed: `example.com` or `@example.com`, no spaces or slashes. */
const DOMAIN = /^@?[a-z0-9.-]+\.[a-z0-9-]+$/i;

function issuerIssue(value: string): string | null {
  const problem = issuerUrlProblem(value);
  if (problem === 'INVALID') return 'must be an http(s) URL without query or fragment';
  if (problem === 'INSECURE') return 'must use https (plain http only for localhost)';
  return null;
}

/**
 * `PUT /sso/settings`: every value except the secret. `client_secret`: omitted keeps the stored
 * one, a string replaces it, null removes it (a public client).
 */
export const updateOidcSettingsSchema = z
  .object({
    enabled: z.boolean(),
    display_name: z.string().trim().max(60),
    issuer: z
      .string()
      .trim()
      .max(500)
      .transform((v) => v.replace(/\/+$/, '')),
    client_id: z.string().trim().max(500),
    client_secret: z.string().min(1).max(2000).nullable().optional(),
    trust_unverified_email: z.boolean(),
    prompt_login: z.boolean(),
    auto_provision: z.boolean(),
    default_role: z.enum(PROVISION_ROLES),
    allowed_domains: z
      .array(z.string().trim().max(253).regex(DOMAIN, 'must be a domain such as example.com'))
      .max(50)
      .transform(normalizeDomains),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.issuer !== '') {
      const message = issuerIssue(v.issuer);
      if (message) ctx.addIssue({ code: 'custom', path: ['issuer'], message });
    }
    if (!v.enabled) return;
    if (v.issuer === '') ctx.addIssue({ code: 'custom', path: ['issuer'], message: 'is required' });
    if (v.client_id === '') {
      ctx.addIssue({ code: 'custom', path: ['client_id'], message: 'is required' });
    }
    if (v.display_name === '') {
      ctx.addIssue({ code: 'custom', path: ['display_name'], message: 'is required' });
    }
    if (v.auto_provision && v.allowed_domains.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['allowed_domains'],
        message: 'at least one domain is required with auto-provisioning',
      });
    }
  });
export type UpdateOidcSettings = z.input<typeof updateOidcSettingsSchema>;
/** The validated body: issuer without trailing slash, domains normalized. */
export type OidcSettingsUpdate = z.output<typeof updateOidcSettingsSchema>;

/** `GET /sso/settings`: the setting without the secret, and what to register at the provider. */
export type OidcSettingsResponse = {
  settings: Omit<OidcSettings, 'client_secret'>;
  has_client_secret: boolean;
  /** `MANQI_PUBLIC_URL` + the callback path: register it at the provider. */
  redirect_uri: string;
};

/** `POST /sso/test`: the issuer to try (unsaved values from the form). */
export const testOidcDiscoverySchema = z
  .object({
    issuer: z
      .string()
      .trim()
      .min(1, 'is required')
      .max(500)
      .transform((v) => v.replace(/\/+$/, ''))
      .superRefine((v, ctx) => {
        const message = issuerIssue(v);
        if (message) ctx.addIssue({ code: 'custom', message });
      }),
  })
  .strict();

export type OidcDiscoveryResult =
  | {
      ok: true;
      issuer: string;
      authorization_endpoint: string;
      token_endpoint: string;
      /** The provider supports PKCE with S256 (or does not say). */
      pkce_s256: boolean;
    }
  | { ok: false; message: string };

/** `GET /auth/oidc` (public): whether the login page shows the SSO button. */
export type OidcLoginInfo = { enabled: boolean; display_name: string };

/** `sso_error` on `/login?sso_error=…` after a failed SSO sign-in. */
export const SSO_LOGIN_ERRORS = [
  'unavailable',
  'failed',
  'rate_limited',
  'disabled',
  'email_missing',
  'email_unverified',
  'linked_elsewhere',
  'no_account',
  'domain_not_allowed',
] as const;
export type SsoLoginError = (typeof SSO_LOGIN_ERRORS)[number];
