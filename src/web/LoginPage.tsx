// Sign-in page (ARCHITECTURE §9). Outside the app shell. On a brand-new install (no user yet)
// it forwards to /setup; a user who is already signed in goes straight on.

import { type FormEvent, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { t } from '../shared/i18n/index.ts';
import { Button } from './components/ui/button.tsx';
import { clearPendingLogout, endPendingLogout } from './lib/pending-logout.ts';
import { safeNext } from './lib/redirect.ts';
import { fetchSessionUser } from './session.tsx';

const INPUT =
  'mt-1 block h-9 w-full rounded-md border border-input bg-transparent px-3 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm';

function errorMessage(code: unknown): string {
  if (code === 'INVALID_CREDENTIALS') return t('login.error.credentials');
  if (code === 'RATE_LIMITED') return t('login.error.rate_limited');
  return t('login.error.generic');
}

export function LoginPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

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
        if ((await fetchSessionUser()) && !cancelled) navigate(next, { replace: true });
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

  return (
    <main className="mx-auto max-w-md p-6">
      <h1 className="text-2xl font-semibold">{t('login.title')}</h1>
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
