// First-run setup page (ARCHITECTURE §9 Bootstrap): creates the first admin with the one-time
// token from the server log, then opens ManQI signed in. Outside the app shell: no user yet.

import { type FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { t } from '../shared/i18n/index.ts';
import { newId } from '../shared/ids.ts';
import { PASSWORD_MIN_LENGTH } from '../shared/schemas/auth.ts';
import { DeviceLanguage } from './components/LanguagePicker.tsx';
import { Button } from './components/ui/button.tsx';

type Status = 'loading' | 'needed' | 'done' | 'error';

const INPUT =
  'mt-1 block h-9 w-full rounded-md border border-input bg-transparent px-3 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm';

/** Maps the server's error code to a message for the user. */
function errorMessage(code: unknown): string {
  if (code === 'FORBIDDEN') return t('setup.error.token');
  if (code === 'VALIDATION_FAILED') return t('setup.error.invalid');
  return t('setup.error.generic');
}

export function SetupPage() {
  const navigate = useNavigate();
  const [status, setStatus] = useState<Status>('loading');
  // One id per page visit: a retried submit is the same operation (op_id idempotency).
  const [opId] = useState(newId);
  const [form, setForm] = useState({ token: '', name: '', email: '', password: '', confirm: '' });
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/v1/setup')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((body: { needed: boolean }) => {
        if (!cancelled) setStatus(body.needed ? 'needed' : 'done');
      })
      .catch(() => {
        if (!cancelled) setStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function field(name: keyof typeof form) {
    return {
      id: `setup-${name}`,
      name,
      value: form[name],
      onChange: (e: { target: { value: string } }) => setForm({ ...form, [name]: e.target.value }),
      className: INPUT,
    };
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (form.password.length < PASSWORD_MIN_LENGTH) {
      setError(t('setup.error.password_short', { min: PASSWORD_MIN_LENGTH }));
      return;
    }
    if (form.password !== form.confirm) {
      setError(t('setup.error.password_mismatch'));
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/v1/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          op_id: opId,
          setup_token: form.token,
          name: form.name,
          email: form.email,
          password: form.password,
        }),
      });
      if (res.status === 201) {
        navigate('/', { replace: true });
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { error?: { code?: string } };
      if (body.error?.code === 'SETUP_COMPLETE') {
        setStatus('done');
        return;
      }
      setError(errorMessage(body.error?.code));
    } catch {
      setError(t('setup.error.generic'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="mx-auto max-w-md p-6">
      <div className="mb-4 flex justify-end">
        <DeviceLanguage />
      </div>
      <h1 className="text-2xl font-semibold">{t('setup.title')}</h1>
      {status === 'loading' && <p className="mt-4 text-muted-foreground">{t('setup.loading')}</p>}
      {status === 'error' && (
        <p role="alert" className="mt-4 text-destructive">
          {t('setup.error.generic')}
        </p>
      )}
      {status === 'done' && (
        <>
          <h2 className="mt-4 text-lg font-medium">{t('setup.done_title')}</h2>
          <p className="mt-2 text-muted-foreground">{t('setup.done_body')}</p>
          <Button asChild className="mt-6">
            <Link to="/">{t('setup.go_home')}</Link>
          </Button>
        </>
      )}
      {status === 'needed' && (
        <form className="mt-4 space-y-4" onSubmit={submit} noValidate>
          <p className="text-muted-foreground">{t('setup.intro')}</p>
          <div>
            <label htmlFor="setup-token" className="text-sm font-medium">
              {t('setup.token')}
            </label>
            <input {...field('token')} required autoComplete="off" spellCheck={false} />
          </div>
          <div>
            <label htmlFor="setup-name" className="text-sm font-medium">
              {t('setup.name')}
            </label>
            <input {...field('name')} required autoComplete="name" />
          </div>
          <div>
            <label htmlFor="setup-email" className="text-sm font-medium">
              {t('setup.email')}
            </label>
            <input {...field('email')} type="email" required autoComplete="email" />
          </div>
          <div>
            <label htmlFor="setup-password" className="text-sm font-medium">
              {t('setup.password')}
            </label>
            <input
              {...field('password')}
              type="password"
              required
              autoComplete="new-password"
              aria-describedby="setup-password-hint"
            />
            <p id="setup-password-hint" className="mt-1 text-sm text-muted-foreground">
              {t('setup.password_hint', { min: PASSWORD_MIN_LENGTH })}
            </p>
          </div>
          <div>
            <label htmlFor="setup-confirm" className="text-sm font-medium">
              {t('setup.password_confirm')}
            </label>
            <input {...field('confirm')} type="password" required autoComplete="new-password" />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <Button type="submit" disabled={submitting}>
            {submitting ? t('setup.submitting') : t('setup.submit')}
          </Button>
        </form>
      )}
    </main>
  );
}
