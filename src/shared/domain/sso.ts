// OIDC single sign-on rules (PRD IAM-05, DECISIONS B-103). Pure: the server validates the ID
// token with openid-client, loads the matching users and passes them in.

/** A ManQI user as the sign-in decision needs it. */
export type SsoAccount = {
  id: string;
  disabled: boolean;
  /** Bound to some provider identity (`oidc_issuer` + `oidc_subject`). */
  linked: boolean;
};

export type SsoDecisionInput = {
  /** Claims of a validated ID token (or userinfo); values are untrusted in shape. */
  claims: { email?: unknown; email_verified?: unknown };
  settings: {
    /** Accept `email` without `email_verified = true` (Microsoft Entra ID, point 1). */
    trust_unverified_email: boolean;
    auto_provision: boolean;
    /** Normalized (see normalizeDomains). */
    allowed_domains: readonly string[];
  };
  /** The user bound to this token's `iss` + `sub`, if any. */
  linkedUser: SsoAccount | null;
  /** The user whose email equals the normalized email claim, if any. */
  emailUser: SsoAccount | null;
};

export const SSO_REFUSALS = [
  'disabled',
  'email_missing',
  'email_unverified',
  'linked_elsewhere',
  'no_account',
  'domain_not_allowed',
] as const;
export type SsoRefusal = (typeof SSO_REFUSALS)[number];

export type SsoDecision =
  | { kind: 'sign_in'; user_id: string }
  | { kind: 'link'; user_id: string; email: string }
  | { kind: 'provision'; email: string }
  /** `user_id`: the ManQI user concerned, when there is one (for the audit event). */
  | { kind: 'refuse'; reason: SsoRefusal; user_id: string | null };

/** Same shape check as elsewhere: one `@`, something on both sides, no spaces. */
const EMAIL = /^[^\s@]+@[^\s@]+$/;

/** The email claim trimmed and lower-cased (as ManQI stores emails), or null. */
export function normalizeEmailClaim(claim: unknown): string | null {
  if (typeof claim !== 'string') return null;
  const email = claim.trim().toLowerCase();
  return EMAIL.test(email) ? email : null;
}

export function emailDomain(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1);
}

/** *Allowed email domains* as stored: lower-case, no leading `@`, unique, none empty. */
export function normalizeDomains(domains: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of domains) {
    const d = raw.trim().toLowerCase().replace(/^@/, '');
    if (d !== '' && !out.includes(d)) out.push(d);
  }
  return out;
}

/** Name of an auto-provisioned user: the `name` claim, else the email (point 5). */
export function provisionedName(claim: unknown, email: string): string {
  const name = typeof claim === 'string' ? claim.trim() : '';
  return name === '' ? email : name.slice(0, 200);
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Why an issuer URL cannot be used, or null (point 11): `INVALID` (not an http(s) URL, or it has
 * credentials, a query or a fragment), `INSECURE` (plain http on a host other than loopback).
 */
export function issuerUrlProblem(value: string): 'INVALID' | 'INSECURE' | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'INVALID';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'INVALID';
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    return 'INVALID';
  }
  if (url.protocol === 'http:' && !LOOPBACK.has(url.hostname)) return 'INSECURE';
  return null;
}

/**
 * What a validated SSO sign-in does (B-103 points 1–5):
 * - a user bound to the token's `iss` + `sub` signs in, whatever the email claim says;
 * - otherwise the email must be present and verified (or the provider trusted), and it is
 *   matched case-insensitively: an enabled, unbound user is linked; a user bound to another
 *   identity is never re-linked; a disabled user is refused, never provisioned again;
 * - an unknown email is provisioned only when auto-provisioning is on and its domain is
 *   allowed (an empty list allows nothing).
 */
export function decideSsoSignIn(input: SsoDecisionInput): SsoDecision {
  const { linkedUser, emailUser, settings } = input;
  if (linkedUser) {
    return linkedUser.disabled
      ? { kind: 'refuse', reason: 'disabled', user_id: linkedUser.id }
      : { kind: 'sign_in', user_id: linkedUser.id };
  }
  const email = normalizeEmailClaim(input.claims.email);
  if (email === null) return { kind: 'refuse', reason: 'email_missing', user_id: null };
  if (input.claims.email_verified !== true && !settings.trust_unverified_email) {
    return { kind: 'refuse', reason: 'email_unverified', user_id: null };
  }
  if (emailUser) {
    if (emailUser.linked) {
      return { kind: 'refuse', reason: 'linked_elsewhere', user_id: emailUser.id };
    }
    if (emailUser.disabled) return { kind: 'refuse', reason: 'disabled', user_id: emailUser.id };
    return { kind: 'link', user_id: emailUser.id, email };
  }
  if (!settings.auto_provision) return { kind: 'refuse', reason: 'no_account', user_id: null };
  if (!settings.allowed_domains.includes(emailDomain(email))) {
    return { kind: 'refuse', reason: 'domain_not_allowed', user_id: null };
  }
  return { kind: 'provision', email };
}
