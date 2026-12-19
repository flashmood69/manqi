// Admin › Single sign-on (M15; PRD IAM-05, DECISIONS A-12, B-103): the one OpenID Connect
// provider, its client, and what happens to people without a ManQI account. The client secret
// is write-only: the page only knows whether one is stored. Admins only; the server enforces it.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { can } from '../../shared/domain/permissions.ts';
import { t } from '../../shared/i18n/index.ts';
import {
  type OidcDiscoveryResult,
  type OidcSettingsResponse,
  PROVISION_ROLES,
  type UpdateOidcSettings,
} from '../../shared/schemas/sso.ts';
import { Button } from '../components/ui/button.tsx';
import { Input, Label } from '../components/ui/input.tsx';
import { api } from '../lib/api.ts';
import { useSession } from '../session.tsx';
import { saveErrorMessage } from './errors.ts';

const SSO_KEY = ['sso-settings'] as const;

const ROLE_LABEL = {
  technician: 'users.role.technician',
  requester: 'users.role.requester',
} as const;

const SELECT =
  'h-9 rounded-md border border-input bg-transparent px-3 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm';

type Form = OidcSettingsResponse['settings'] & {
  /** Typed secret; empty keeps the stored one. */
  client_secret: string;
  remove_secret: boolean;
  /** One domain per line. */
  domains_text: string;
};

function toForm(saved: OidcSettingsResponse): Form {
  return {
    ...saved.settings,
    client_secret: '',
    remove_secret: false,
    domains_text: saved.settings.allowed_domains.join('\n'),
  };
}

function toBody(form: Form): UpdateOidcSettings {
  const { client_secret, remove_secret, domains_text, ...rest } = form;
  return {
    ...rest,
    allowed_domains: domains_text
      .split(/[\s,;]+/)
      .map((d) => d.trim())
      .filter((d) => d !== ''),
    ...(remove_secret ? { client_secret: null } : client_secret !== '' ? { client_secret } : {}),
  };
}

function Check({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div>
      <label className="flex min-h-11 items-center gap-3">
        <input
          type="checkbox"
          className="size-5"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />
        {label}
      </label>
      {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
    </div>
  );
}

function SsoForm({ saved }: { saved: OidcSettingsResponse }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState(() => toForm(saved));
  const [message, setMessage] = useState<string | null>(null);
  const [test, setTest] = useState<string | null>(null);
  useEffect(() => setForm(toForm(saved)), [saved]);

  const save = useMutation({
    mutationFn: (body: UpdateOidcSettings) =>
      api<OidcSettingsResponse>('/sso/settings', { method: 'PUT', body }),
    onSuccess: (data) => {
      setMessage(t('sso.saved'));
      queryClient.setQueryData(SSO_KEY, data);
    },
    onError: (err) => setMessage(saveErrorMessage(err, t('common.error.generic'))),
  });

  const discover = useMutation({
    mutationFn: (issuer: string) =>
      api<OidcDiscoveryResult>('/sso/test', { method: 'POST', body: { issuer } }),
    onSuccess: (r) => {
      if (!r.ok) return setTest(t('sso.test_failed', { message: r.message }));
      setTest(
        r.pkce_s256
          ? t('sso.test_ok', { issuer: r.issuer })
          : `${t('sso.test_ok', { issuer: r.issuer })} ${t('sso.test_no_pkce')}`,
      );
    },
    onError: (err) => setTest(saveErrorMessage(err, t('common.error.generic'))),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setMessage(null);
    save.mutate(toBody(form));
  }

  return (
    <form onSubmit={submit} className="mt-6 grid max-w-xl gap-4" aria-label={t('sso.title')}>
      <div className="grid gap-1">
        <span className="text-sm font-medium">{t('sso.redirect_uri')}</span>
        <code className="rounded-md border bg-muted px-3 py-2 text-sm break-all">
          {saved.redirect_uri}
        </code>
      </div>
      <Check
        label={t('sso.enabled')}
        checked={form.enabled}
        onChange={(enabled) => setForm({ ...form, enabled })}
      />
      <div className="grid gap-1">
        <Label htmlFor="sso-display-name">{t('sso.display_name')}</Label>
        <Input
          id="sso-display-name"
          maxLength={60}
          value={form.display_name}
          onChange={(e) => setForm({ ...form, display_name: e.target.value })}
        />
        <p className="text-sm text-muted-foreground">{t('sso.display_name_hint')}</p>
      </div>
      <div className="grid gap-1">
        <Label htmlFor="sso-issuer">{t('sso.issuer')}</Label>
        <div className="flex flex-wrap gap-2">
          <Input
            id="sso-issuer"
            type="url"
            className="min-w-64 flex-1"
            value={form.issuer}
            onChange={(e) => setForm({ ...form, issuer: e.target.value })}
          />
          <Button
            type="button"
            variant="outline"
            disabled={discover.isPending || form.issuer.trim() === ''}
            onClick={() => {
              setTest(null);
              discover.mutate(form.issuer);
            }}
          >
            {discover.isPending ? t('sso.testing') : t('sso.test')}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">{t('sso.issuer_hint')}</p>
        {test && (
          <p role="status" className="text-sm">
            {test}
          </p>
        )}
      </div>
      <div className="grid gap-1">
        <Label htmlFor="sso-client-id">{t('sso.client_id')}</Label>
        <Input
          id="sso-client-id"
          value={form.client_id}
          onChange={(e) => setForm({ ...form, client_id: e.target.value })}
        />
      </div>
      <div className="grid gap-1">
        <Label htmlFor="sso-client-secret">{t('sso.client_secret')}</Label>
        <Input
          id="sso-client-secret"
          type="password"
          autoComplete="off"
          disabled={form.remove_secret}
          value={form.client_secret}
          onChange={(e) => setForm({ ...form, client_secret: e.target.value })}
        />
        <p className="text-sm text-muted-foreground">
          {saved.has_client_secret ? t('sso.client_secret_set') : t('sso.client_secret_none')}
        </p>
        {saved.has_client_secret && (
          <Check
            label={t('sso.client_secret_remove')}
            checked={form.remove_secret}
            onChange={(remove_secret) => setForm({ ...form, remove_secret, client_secret: '' })}
          />
        )}
      </div>
      <Check
        label={t('sso.trust_unverified')}
        hint={t('sso.trust_unverified_hint')}
        checked={form.trust_unverified_email}
        onChange={(trust_unverified_email) => setForm({ ...form, trust_unverified_email })}
      />
      <Check
        label={t('sso.prompt_login')}
        hint={t('sso.prompt_login_hint')}
        checked={form.prompt_login}
        onChange={(prompt_login) => setForm({ ...form, prompt_login })}
      />
      <Check
        label={t('sso.auto_provision')}
        hint={t('sso.auto_provision_hint')}
        checked={form.auto_provision}
        onChange={(auto_provision) => setForm({ ...form, auto_provision })}
      />
      <div className="grid gap-1">
        <Label htmlFor="sso-default-role">{t('sso.default_role')}</Label>
        <select
          id="sso-default-role"
          className={SELECT}
          value={form.default_role}
          onChange={(e) =>
            setForm({ ...form, default_role: e.target.value as Form['default_role'] })
          }
        >
          {PROVISION_ROLES.map((role) => (
            <option key={role} value={role}>
              {t(ROLE_LABEL[role])}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-1">
        <Label htmlFor="sso-domains">{t('sso.allowed_domains')}</Label>
        <textarea
          id="sso-domains"
          rows={3}
          className="rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm"
          value={form.domains_text}
          onChange={(e) => setForm({ ...form, domains_text: e.target.value })}
        />
        <p className="text-sm text-muted-foreground">{t('sso.allowed_domains_hint')}</p>
      </div>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? t('common.saving') : t('common.save')}
        </Button>
        {message && (
          <p role="status" className="text-sm">
            {message}
          </p>
        )}
      </div>
    </form>
  );
}

export function SsoPage() {
  const { user } = useSession();
  const allowed = can(user, 'settings.manage');
  const settings = useQuery({
    queryKey: SSO_KEY,
    queryFn: () => api<OidcSettingsResponse>('/sso/settings'),
    enabled: allowed,
  });
  if (!allowed) {
    return (
      <section className="mx-auto max-w-4xl p-6">
        <p>{t('admin.not_allowed')}</p>
      </section>
    );
  }
  return (
    <section className="mx-auto max-w-4xl p-6">
      <h1 className="text-2xl font-semibold">{t('sso.title')}</h1>
      <p className="mt-2 max-w-2xl text-muted-foreground">{t('sso.intro')}</p>
      {settings.isPending && <p className="mt-4">{t('common.loading')}</p>}
      {settings.isError && <p className="mt-4">{t('common.load_error')}</p>}
      {settings.data && <SsoForm saved={settings.data} />}
    </section>
  );
}
