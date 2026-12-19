import { describe, expect, test } from 'vitest';
import {
  decideSsoSignIn,
  emailDomain,
  issuerUrlProblem,
  normalizeDomains,
  normalizeEmailClaim,
  provisionedName,
  type SsoAccount,
  type SsoDecisionInput,
} from './sso.ts';

const account = (over: Partial<SsoAccount> = {}): SsoAccount => ({
  id: 'u1',
  disabled: false,
  linked: false,
  ...over,
});

const base = (over: Partial<SsoDecisionInput> = {}): SsoDecisionInput => ({
  claims: { email: 'Ana@Example.com', email_verified: true },
  settings: { trust_unverified_email: false, auto_provision: false, allowed_domains: [] },
  linkedUser: null,
  emailUser: null,
  ...over,
});

describe('normalizeEmailClaim', () => {
  test('trims and lower-cases an email', () => {
    expect(normalizeEmailClaim('  Ana@Example.COM ')).toBe('ana@example.com');
  });
  test('null for a missing, non-string or malformed claim', () => {
    expect(normalizeEmailClaim(undefined)).toBeNull();
    expect(normalizeEmailClaim(42)).toBeNull();
    expect(normalizeEmailClaim('')).toBeNull();
    expect(normalizeEmailClaim('no-at-sign')).toBeNull();
    expect(normalizeEmailClaim('a@')).toBeNull();
    expect(normalizeEmailClaim('@b.c')).toBeNull();
    expect(normalizeEmailClaim('a b@c.d')).toBeNull();
  });
});

describe('emailDomain and normalizeDomains', () => {
  test('the part after the last @', () => {
    expect(emailDomain('ana@plant.example.com')).toBe('plant.example.com');
  });
  test('domains are trimmed, lower-cased, stripped of a leading @, de-duplicated, empty dropped', () => {
    expect(normalizeDomains([' Example.com', '@example.com', '', 'other.org '])).toEqual([
      'example.com',
      'other.org',
    ]);
  });
});

describe('provisionedName', () => {
  test('the name claim, trimmed and at most 200 characters', () => {
    expect(provisionedName('  Ana Lima ', 'ana@example.com')).toBe('Ana Lima');
    expect(provisionedName('x'.repeat(250), 'ana@example.com')).toHaveLength(200);
  });
  test('the email without a usable name', () => {
    expect(provisionedName(undefined, 'ana@example.com')).toBe('ana@example.com');
    expect(provisionedName('   ', 'ana@example.com')).toBe('ana@example.com');
    expect(provisionedName(7, 'ana@example.com')).toBe('ana@example.com');
  });
});

describe('issuerUrlProblem (B-103 point 11)', () => {
  test('https issuers are fine', () => {
    expect(issuerUrlProblem('https://login.example.com/realms/plant')).toBeNull();
  });
  test('plain http only on loopback hosts', () => {
    expect(issuerUrlProblem('http://localhost:8080/realms/manqi')).toBeNull();
    expect(issuerUrlProblem('http://127.0.0.1:9000')).toBeNull();
    expect(issuerUrlProblem('http://[::1]:9000')).toBeNull();
    expect(issuerUrlProblem('http://idp.example.com')).toBe('INSECURE');
  });
  test('anything else is invalid', () => {
    expect(issuerUrlProblem('not a url')).toBe('INVALID');
    expect(issuerUrlProblem('ftp://idp.example.com')).toBe('INVALID');
    expect(issuerUrlProblem('https://user:pw@idp.example.com')).toBe('INVALID');
    expect(issuerUrlProblem('https://idp.example.com/?q=1')).toBe('INVALID');
    expect(issuerUrlProblem('https://idp.example.com/#x')).toBe('INVALID');
  });
});

describe('decideSsoSignIn (B-103 points 1–5)', () => {
  test('a bound user signs in by issuer + subject; the email claim is ignored', () => {
    expect(
      decideSsoSignIn(
        base({ linkedUser: account({ linked: true }), claims: { email: undefined } }),
      ),
    ).toEqual({ kind: 'sign_in', user_id: 'u1' });
  });

  test('a bound but disabled user is refused', () => {
    expect(
      decideSsoSignIn(base({ linkedUser: account({ linked: true, disabled: true }) })),
    ).toEqual({ kind: 'refuse', reason: 'disabled', user_id: 'u1' });
  });

  test('no usable email claim', () => {
    expect(decideSsoSignIn(base({ claims: { email: 'nope', email_verified: true } }))).toEqual({
      kind: 'refuse',
      reason: 'email_missing',
      user_id: null,
    });
  });

  test('an unverified email is refused unless the provider is trusted', () => {
    const unverified = { email: 'ana@example.com', email_verified: false };
    expect(decideSsoSignIn(base({ claims: unverified, emailUser: account() }))).toEqual({
      kind: 'refuse',
      reason: 'email_unverified',
      user_id: null,
    });
    // email_verified missing (Microsoft Entra ID) or a string: not verified.
    expect(decideSsoSignIn(base({ claims: { email: 'ana@example.com' } })).kind).toBe('refuse');
    expect(
      decideSsoSignIn(base({ claims: { email: 'ana@example.com', email_verified: 'true' } })).kind,
    ).toBe('refuse');
    expect(
      decideSsoSignIn(
        base({
          claims: unverified,
          emailUser: account(),
          settings: { trust_unverified_email: true, auto_provision: false, allowed_domains: [] },
        }),
      ),
    ).toEqual({ kind: 'link', user_id: 'u1', email: 'ana@example.com' });
  });

  test('the first email match links the user', () => {
    expect(decideSsoSignIn(base({ emailUser: account() }))).toEqual({
      kind: 'link',
      user_id: 'u1',
      email: 'ana@example.com',
    });
  });

  test('an email user bound to another identity is never re-linked', () => {
    expect(decideSsoSignIn(base({ emailUser: account({ linked: true }) }))).toEqual({
      kind: 'refuse',
      reason: 'linked_elsewhere',
      user_id: 'u1',
    });
  });

  test('a disabled email user is refused and never provisioned again', () => {
    expect(
      decideSsoSignIn(
        base({
          emailUser: account({ disabled: true }),
          settings: { trust_unverified_email: false, auto_provision: true, allowed_domains: [] },
        }),
      ),
    ).toEqual({ kind: 'refuse', reason: 'disabled', user_id: 'u1' });
  });

  test('an unknown email without auto-provisioning has no account', () => {
    expect(decideSsoSignIn(base())).toEqual({
      kind: 'refuse',
      reason: 'no_account',
      user_id: null,
    });
  });

  test('auto-provisioning needs an allowed domain', () => {
    const settings = {
      trust_unverified_email: false,
      auto_provision: true,
      allowed_domains: ['example.com'],
    };
    expect(decideSsoSignIn(base({ settings }))).toEqual({
      kind: 'provision',
      email: 'ana@example.com',
    });
    expect(
      decideSsoSignIn(base({ settings, claims: { email: 'eve@evil.test', email_verified: true } })),
    ).toEqual({ kind: 'refuse', reason: 'domain_not_allowed', user_id: null });
    // Sub-domains are other domains.
    expect(
      decideSsoSignIn(
        base({ settings, claims: { email: 'x@sub.example.com', email_verified: true } }),
      ).kind,
    ).toBe('refuse');
    // An empty list allows nothing.
    expect(decideSsoSignIn(base({ settings: { ...settings, allowed_domains: [] } })).kind).toBe(
      'refuse',
    );
  });
});
