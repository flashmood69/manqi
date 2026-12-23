// Sign-in page (ARCHITECTURE §9). Outside the app shell. On a brand-new install (no user yet)
// it forwards to /setup; a user who is already signed in goes straight on. When single sign-on
// is configured (DECISIONS B-103) it also offers "Sign in with …"; the password form always
// stays, so the local admin can sign in when the provider is down.

import { type FormEvent, type MouseEvent, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { type MessageKey, t } from '../shared/i18n/index.ts';
import { type OidcLoginInfo, SSO_LOGIN_ERRORS, type SsoLoginError } from '../shared/schemas/sso.ts';
import { DeviceLanguage } from './components/LanguagePicker.tsx';
import { Button } from './components/ui/button.tsx';
import { clearPendingLogout, endPendingLogout, isLogoutPending } from './lib/pending-logout.ts';
import { safeNext } from './lib/redirect.ts';
import { fetchSessionUser } from './session.tsx';

const INPUT =
  'mt-1 block h-9 w-full rounded-md border border-input bg-transparent px-3 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm';

function errorMessage(code: unknown): string {
  if (code === 'INVALID_CREDENTIALS') return t('login.error.credentials');
  if (code === 'RATE_LIMITED') return t('login.error.rate_limited');
  return t('login.error.generic');
}

const SSO_ERROR_KEYS: Record<SsoLoginError, MessageKey> = {
  unavailable: 'login.sso.error.unavailable',
  failed: 'login.sso.error.failed',
  rate_limited: 'login.error.rate_limited',
  disabled: 'login.sso.error.disabled',
  email_missing: 'login.sso.error.email_missing',
  email_unverified: 'login.sso.error.email_unverified',
  linked_elsewhere: 'login.sso.error.linked_elsewhere',
  no_account: 'login.sso.error.no_account',
  domain_not_allowed: 'login.sso.error.domain_not_allowed',
};

/** The message for `?sso_error=` after a failed SSO sign-in, or null. */
function ssoErrorMessage(code: string | null): string | null {
  if (code === null) return null;
  const known = (SSO_LOGIN_ERRORS as readonly string[]).includes(code);
  return t(known ? SSO_ERROR_KEYS[code as SsoLoginError] : 'login.sso.error.failed');
}

export function LoginPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(() => ssoErrorMessage(params.get('sso_error')));
  const [submitting, setSubmitting] = useState(false);
  const [sso, setSso] = useState<OidcLoginInfo | null>(null);
  const ssoQuery = next === '/' ? '' : `?next=${encodeURIComponent(next)}`;
  const ssoStart = `/api/v1/auth/oidc/start${ssoQuery}`;

  useEffect(() => {
    let cancelled = false;
    // Best effort: if either check fails, the form simply stays.
    void (async () => {
      try {
        const setup = await fetch('/api/v1/setup');
        if (setup.ok && ((await setup.json()) as { needed: boolean }).needed) {
          if (!cancelled) navigate('/setup', { replace: true });
          return;
        }
        if ((await fetchSessionUser()) && !cancelled) {
          navigate(next, { replace: true });
          return;
        }
        // Never contacts the provider: the button shows whenever SSO is configured.
        const info = await fetch('/api/v1/auth/oidc');
        if (info.ok && !cancelled) setSso((await info.json()) as OidcLoginInfo);
      } catch {
        // Offline or server down: the submit will report it.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [navigate, next]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      // A sign-out made offline earlier ends that session before a new one starts (B-86).
      await endPendingLogout();
      const res = await fetch('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      if (res.ok) {
        clearPendingLogout();
        navigate(next, { replace: true });
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { error?: { code?: string } };
      setError(errorMessage(body.error?.code));
    } catch {
      setError(t('login.error.generic'));
    } finally {
      setSubmitting(false);
    }
  }

  // A sign-out made offline earlier ends that session before the provider is opened (B-86).
  function startSso(event: MouseEvent<HTMLAnchorElement>) {
    if (!isLogoutPending()) return;
    event.preventDefault();
    void endPendingLogout().finally(() => window.location.assign(ssoStart));
  }

  return (
    <main className="mx-auto max-w-md p-6">
      <div className="mb-4 flex justify-end">
        <DeviceLanguage />
      </div>
      <h1 className="text-2xl font-semibold">{t('login.title')}</h1>
      {sso?.enabled && (
        <div className="mt-4">
          <a
            href={ssoStart}
            onClick={startSso}
            className="inline-flex h-11 w-full items-center justify-center rounded-md border bg-background px-4 text-sm font-medium shadow-xs hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            {t('login.sso.button', { name: sso.display_name })}
          </a>
          <p className="mt-4 text-center text-sm text-muted-foreground">{t('login.sso.or')}</p>
        </div>
      )}
      <form className="mt-4 space-y-4" onSubmit={submit} noValidate>
        <div>
          <label htmlFor="login-email" className="text-sm font-medium">
            {t('login.email')}
          </label>
          <input
            id="login-email"
            name="email"
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={INPUT}
          />
        </div>
        <div>
          <label htmlFor="login-password" className="text-sm font-medium">
            {t('login.password')}
          </label>
          <input
            id="login-password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={INPUT}
          />
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" disabled={submitting}>
          {submitting ? t('login.submitting') : t('login.submit')}
        </Button>
        <p className="text-sm text-muted-foreground">{t('login.forgot')}</p>
      </form>
    </main>
  );
}
