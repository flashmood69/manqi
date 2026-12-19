// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { OidcSettingsResponse } from '../../shared/schemas/sso.ts';
import { apiError, type FakeRequest, fakeServer, json, renderApp } from '../testing.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function settings(overrides: Partial<OidcSettingsResponse> = {}): OidcSettingsResponse {
  return {
    settings: {
      enabled: false,
      display_name: '',
      issuer: '',
      client_id: '',
      trust_unverified_email: false,
      prompt_login: false,
      auto_provision: false,
      default_role: 'requester',
      allowed_domains: [],
    },
    has_client_secret: false,
    redirect_uri: 'https://manqi.example.test/api/v1/auth/oidc/callback',
    ...overrides,
  };
}

function ssoServer(
  initial = settings(),
  onRequest?: (req: FakeRequest) => Response | undefined,
) {
  let state = initial;
  return fakeServer('admin', (req) => {
    const custom = onRequest?.(req);
    if (custom) return custom;
    if (req.method === 'GET' && req.url === '/api/v1/sso/settings') return json(state);
    if (req.method === 'PUT' && req.url === '/api/v1/sso/settings') {
      const { client_secret, ...rest } = req.body as Record<string, unknown>;
      state = {
        ...state,
        settings: rest as OidcSettingsResponse['settings'],
        has_client_secret:
          client_secret === null ? false : client_secret ? true : state.has_client_secret,
      };
      return json(state);
    }
    if (req.method === 'POST' && req.url === '/api/v1/sso/test') {
      return json({
        ok: true,
        issuer: 'https://login.example.test/realms/plant',
        authorization_endpoint: 'https://login.example.test/auth',
        token_endpoint: 'https://login.example.test/token',
        pkce_s256: true,
      });
    }
    return undefined;
  });
}

describe('Admin › Single sign-on', () => {
  test('shows the redirect URI and saves the provider, the secret and new-user rules', async () => {
    const requests = ssoServer();
    renderApp('/admin/sso');
    const form = await screen.findByRole('form', { name: 'Single sign-on' });
    expect(
      within(form).getByText('https://manqi.example.test/api/v1/auth/oidc/callback'),
    ).toBeTruthy();
    expect(within(form).getByText(/No client secret is stored/)).toBeTruthy();

    fireEvent.click(within(form).getByLabelText('Allow sign-in with this provider'));
    fireEvent.change(within(form).getByLabelText('Button label'), {
      target: { value: 'Keycloak' },
    });
    fireEvent.change(within(form).getByLabelText('Issuer URL'), {
      target: { value: 'https://login.example.test/realms/plant' },
    });
    fireEvent.change(within(form).getByLabelText('Client ID'), { target: { value: 'manqi' } });
    fireEvent.change(within(form).getByLabelText('Client secret'), {
      target: { value: 'not-a-real-secret' },
    });
    fireEvent.click(within(form).getByLabelText('Always ask for the provider password'));
    fireEvent.click(within(form).getByLabelText('Create accounts for new users'));
    fireEvent.change(within(form).getByLabelText('Role of new users'), {
      target: { value: 'technician' },
    });
    fireEvent.change(within(form).getByLabelText('Allowed email domains'), {
      target: { value: 'plant.example.test\n example.test ' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Single sign-on settings saved.')).toBeTruthy();
    expect(requests.find((r) => r.method === 'PUT')?.body).toEqual({
      enabled: true,
      display_name: 'Keycloak',
      issuer: 'https://login.example.test/realms/plant',
      client_id: 'manqi',
      client_secret: 'not-a-real-secret',
      trust_unverified_email: false,
      prompt_login: true,
      auto_provision: true,
      default_role: 'technician',
      allowed_domains: ['plant.example.test', 'example.test'],
    });
    // The secret is never shown again, only that one is stored.
    expect(await screen.findByText(/A client secret is stored/)).toBeTruthy();
    expect((within(form).getByLabelText('Client secret') as HTMLInputElement).value).toBe('');
  });

  test('an empty secret field keeps the stored secret; Remove sends null', async () => {
    const requests = ssoServer(settings({ has_client_secret: true }));
    renderApp('/admin/sso');
    const form = await screen.findByRole('form', { name: 'Single sign-on' });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await screen.findByText('Single sign-on settings saved.');
    expect(requests.filter((r) => r.method === 'PUT')[0]?.body).not.toHaveProperty(
      'client_secret',
    );
    fireEvent.click(within(form).getByLabelText('Remove the stored secret'));
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(requests.filter((r) => r.method === 'PUT')).toHaveLength(2));
    expect(requests.filter((r) => r.method === 'PUT')[1]?.body).toMatchObject({
      client_secret: null,
    });
  });

  test('Test discovery reports the provider, or why it failed', async () => {
    const requests = ssoServer();
    renderApp('/admin/sso');
    const form = await screen.findByRole('form', { name: 'Single sign-on' });
    const button = within(form).getByRole('button', { name: 'Test discovery' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(form).getByLabelText('Issuer URL'), {
      target: { value: 'https://login.example.test/realms/plant' },
    });
    fireEvent.click(button);
    expect(
      await screen.findByText(
        'The provider answered: issuer https://login.example.test/realms/plant.',
      ),
    ).toBeTruthy();
    expect(requests.find((r) => r.url === '/api/v1/sso/test')?.body).toEqual({
      issuer: 'https://login.example.test/realms/plant',
    });
    cleanup();

    ssoServer(settings(), (req) =>
      req.url === '/api/v1/sso/test' ? json({ ok: false, message: 'fetch failed' }) : undefined,
    );
    renderApp('/admin/sso');
    const again = await screen.findByRole('form', { name: 'Single sign-on' });
    fireEvent.change(within(again).getByLabelText('Issuer URL'), {
      target: { value: 'https://down.example.test' },
    });
    fireEvent.click(within(again).getByRole('button', { name: 'Test discovery' }));
    expect(
      await screen.findByText(
        'The provider could not be reached or answered wrongly: fetch failed',
      ),
    ).toBeTruthy();
  });

  test('a refused save shows why', async () => {
    ssoServer(settings(), (req) =>
      req.method === 'PUT' ? apiError(400, 'VALIDATION_FAILED') : undefined,
    );
    renderApp('/admin/sso');
    const form = await screen.findByRole('form', { name: 'Single sign-on' });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText('Some fields are not valid. Check them and try again.'),
    ).toBeTruthy();
  });

  test('the admin hub links to it; other roles cannot open it', async () => {
    ssoServer();
    renderApp('/admin');
    expect(await screen.findByRole('link', { name: /Single sign-on/ })).toBeTruthy();
    cleanup();
    const requests = fakeServer('manager', () => undefined);
    renderApp('/admin/sso');
    expect(await screen.findByText('You do not have access to this page.')).toBeTruthy();
    expect(requests.some((r) => r.url === '/api/v1/sso/settings')).toBe(false);
  });
});
