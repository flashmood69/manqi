// Admin → Technician permissions (DECISIONS B-110): the two matrix rules of PRD §13 that an
// admin may change. The server applies them to every user's next request; the browser and the
// offline package get them with the session.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { can, type PermissionSettings } from '../../shared/domain/permissions.ts';
import { t } from '../../shared/i18n/index.ts';
import { Button } from '../components/ui/button.tsx';
import { api } from '../lib/api.ts';
import { useSession } from '../session.tsx';
import { saveErrorMessage } from './errors.ts';

const KEY = ['settings', 'permissions'];

function PermissionsForm({ saved }: { saved: PermissionSettings }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState(saved);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => setForm(saved), [saved]);

  const save = useMutation({
    mutationFn: (body: PermissionSettings) =>
      api<PermissionSettings>('/settings/permissions', { method: 'PUT', body }),
    onSuccess: (data) => {
      setMessage(t('permissions.saved'));
      queryClient.setQueryData(KEY, data);
    },
    onError: (err) => setMessage(saveErrorMessage(err, t('common.error.generic'))),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setMessage(null);
    save.mutate(form);
  }

  const rules = [
    [
      'technician_create_corrective',
      'permissions.create_corrective',
      'permissions.create_corrective_hint',
    ],
    ['technician_execute_any', 'permissions.execute_any', 'permissions.execute_any_hint'],
  ] as const;
  return (
    <form
      onSubmit={submit}
      className="mt-6 grid max-w-xl gap-5"
      aria-label={t('permissions.title')}
    >
      {rules.map(([field, label, hint]) => (
        <div key={field} className="grid gap-1">
          <label className="flex min-h-11 items-center gap-3">
            <input
              type="checkbox"
              className="size-5"
              checked={form[field]}
              onChange={(e) => setForm({ ...form, [field]: e.target.checked })}
              aria-describedby={`${field}-hint`}
            />
            {t(label)}
          </label>
          <p id={`${field}-hint`} className="text-sm text-muted-foreground">
            {t(hint)}
          </p>
        </div>
      ))}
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

export function PermissionsPage() {
  const { user } = useSession();
  const allowed = can(user, 'settings.manage');
  const settings = useQuery({
    queryKey: KEY,
    queryFn: () => api<PermissionSettings>('/settings/permissions'),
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
      <h1 className="text-2xl font-semibold">{t('permissions.title')}</h1>
      <p className="mt-2 max-w-2xl text-muted-foreground">{t('permissions.intro')}</p>
      {settings.isPending && <p className="mt-4">{t('common.loading')}</p>}
      {settings.isError && <p className="mt-4">{t('common.load_error')}</p>}
      {settings.data && <PermissionsForm saved={settings.data} />}
    </section>
  );
}
