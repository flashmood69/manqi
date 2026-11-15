// Change your own password (DECISIONS B-21). Users with a temporary password are sent here and
// cannot use anything else until they choose their own; others reach it from the account area.

import { type FormEvent, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { t } from '../shared/i18n/index.ts';
import { PASSWORD_MIN_LENGTH, type SessionUser } from '../shared/schemas/auth.ts';
import { Button } from './components/ui/button.tsx';
import { Input, Label } from './components/ui/input.tsx';
import { ApiError, api } from './lib/api.ts';
import { fetchSessionUser } from './session.tsx';

export function ChangePasswordPage() {
  const navigate = useNavigate();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [form, setForm] = useState({ current: '', next: '', confirm: '' });
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchSessionUser().then(
      (found) => {
        if (cancelled) return;
        if (!found) navigate('/login?next=%2Fchange-password', { replace: true });
        else setUser(found);
      },
      () => {
        if (!cancelled) setError(t('login.error.generic'));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [navigate]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (form.next.length < PASSWORD_MIN_LENGTH) {
      setError(t('setup.error.password_short', { min: PASSWORD_MIN_LENGTH }));
      return;
    }
    if (form.next !== form.confirm) {
      setError(t('setup.error.password_mismatch'));
      return;
    }
    if (form.next === form.current) {
      setError(t('password.error.same'));
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await api('/auth/password', {
        method: 'POST',
        body: { current_password: form.current, new_password: form.next },
      });
      navigate('/', { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'WRONG_PASSWORD') {
        setError(t('password.error.wrong'));
      } else if (err instanceof ApiError && err.code === 'NETWORK') {
        setError(t('common.error.network'));
      } else {
        setError(t('common.error.generic'));
      }
    } finally {
      setSubmitting(false);
    }
  }

  function field(name: keyof typeof form, label: string, autoComplete: string) {
    const id = `password-${name}`;
    return (
      <div className="grid gap-2">
        <Label htmlFor={id}>{label}</Label>
        <Input
          id={id}
          type="password"
          autoComplete={autoComplete}
          value={form[name]}
          onChange={(e) => setForm({ ...form, [name]: e.target.value })}
          required
        />
      </div>
    );
  }

  return (
    <main className="mx-auto max-w-md p-6">
      <h1 className="text-2xl font-semibold">{t('password.title')}</h1>
      {user?.is_password_temporary && (
        <p className="mt-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
          {t('password.forced')}
        </p>
      )}
      <form className="mt-4 grid gap-4" onSubmit={submit} noValidate>
        {/* For password managers: which account this is. */}
        <input type="hidden" name="username" autoComplete="username" value={user?.email ?? ''} />
        {field('current', t('password.current'), 'current-password')}
        {field('next', t('password.new'), 'new-password')}
        <p className="-mt-2 text-sm text-muted-foreground">
          {t('password.hint', { min: PASSWORD_MIN_LENGTH })}
        </p>
        {field('confirm', t('password.confirm'), 'new-password')}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" disabled={submitting || !user}>
          {submitting ? t('password.submitting') : t('password.submit')}
        </Button>
      </form>
    </main>
  );
}
