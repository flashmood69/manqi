import { describe, expect, test } from 'vitest';
import {
  DEFAULT_OIDC_SETTINGS,
  oidcSettingsSchema,
  testOidcDiscoverySchema,
  updateOidcSettingsSchema,
} from './sso.ts';

const valid = {
  enabled: true,
  display_name: 'Keycloak',
  issuer: 'https://login.example.test/realms/plant/',
  client_id: 'manqi',
  trust_unverified_email: false,
  prompt_login: false,
  auto_provision: true,
  default_role: 'technician',
  allowed_domains: ['@Plant.Example.test', 'plant.example.test', 'example.test'],
};

function paths(input: unknown): string[] {
  const result = updateOidcSettingsSchema.safeParse(input);
  return result.success ? [] : result.error.issues.map((i) => i.path.join('.'));
}

describe('oidc settings (B-103)', () => {
  test('a missing setting means SSO off', () => {
    expect(DEFAULT_OIDC_SETTINGS).toMatchObject({
      enabled: false,
      issuer: '',
      client_secret: '',
      auto_provision: false,
      default_role: 'requester',
      allowed_domains: [],
    });
    expect(oidcSettingsSchema.parse({ enabled: true }).client_secret).toBe('');
  });

  test('the update trims the issuer slash and normalizes domains; the secret is optional', () => {
    const parsed = updateOidcSettingsSchema.parse(valid);
    expect(parsed.issuer).toBe('https://login.example.test/realms/plant');
    expect(parsed.allowed_domains).toEqual(['plant.example.test', 'example.test']);
    expect(parsed.client_secret).toBeUndefined();
    expect(updateOidcSettingsSchema.parse({ ...valid, client_secret: null }).client_secret).toBe(
      null,
    );
    expect(paths({ ...valid, client_secret: '' })).toEqual(['client_secret']);
  });

  test('an enabled provider needs issuer, client id and label', () => {
    expect(paths({ ...valid, issuer: '', client_id: '', display_name: ' ' })).toEqual([
      'issuer',
      'client_id',
      'display_name',
    ]);
    // Off: incomplete values may be kept.
    expect(paths({ ...valid, enabled: false, issuer: '', client_id: '' })).toEqual([]);
  });

  test('issuers must be https, plain http only on loopback, never with a query', () => {
    expect(paths({ ...valid, issuer: 'http://localhost:8080/realms/manqi' })).toEqual([]);
    expect(paths({ ...valid, issuer: 'http://idp.example.test' })).toEqual(['issuer']);
    expect(paths({ ...valid, issuer: 'https://idp.example.test/?x=1' })).toEqual(['issuer']);
    expect(paths({ ...valid, enabled: false, issuer: 'nope' })).toEqual(['issuer']);
  });

  test('auto-provisioning needs a domain; only technician or requester', () => {
    expect(paths({ ...valid, allowed_domains: [] })).toEqual(['allowed_domains']);
    expect(paths({ ...valid, auto_provision: false, allowed_domains: [] })).toEqual([]);
    expect(paths({ ...valid, allowed_domains: ['not a domain'] })).toEqual(['allowed_domains.0']);
    expect(paths({ ...valid, default_role: 'admin' })).toEqual(['default_role']);
    expect(paths({ ...valid, extra: true })).toEqual(['']);
  });

  test('test discovery takes one issuer', () => {
    expect(testOidcDiscoverySchema.parse({ issuer: ' https://idp.example.test/ ' })).toEqual({
      issuer: 'https://idp.example.test',
    });
    expect(testOidcDiscoverySchema.safeParse({ issuer: '' }).success).toBe(false);
    expect(testOidcDiscoverySchema.safeParse({ issuer: 'http://idp.example.test' }).success).toBe(
      false,
    );
  });
});
