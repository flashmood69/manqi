// /admin/routing: who reviews the requests of each site and work category (PRD WO-11,
// DECISIONS B-30, B-44). Admins and Managers of the site; each category is saved on its own.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { can, type UserRole } from '../../shared/domain/permissions.ts';
import { type MessageKey, t } from '../../shared/i18n/index.ts';
import type { Lookup } from '../../shared/schemas/lookups.ts';
import type { SiteRouting } from '../../shared/schemas/requests.ts';
import { Button } from '../components/ui/button.tsx';
import { Label } from '../components/ui/input.tsx';
import { SELECT_CLASS, useSites } from '../features/assets/common.tsx';
import { useWorkCategories } from '../features/requests/common.tsx';
import { api } from '../lib/api.ts';
import { useSession } from '../session.tsx';
import { saveErrorMessage } from './errors.ts';

const ROLE_LABEL: Record<UserRole, MessageKey> = {
  admin: 'users.role.admin',
  manager: 'users.role.manager',
  technician: 'users.role.technician',
  requester: 'users.role.requester',
};

export function RoutingPage() {
  const { user } = useSession();
  const sites = useSites();
  const categories = useWorkCategories();
  const routableSites = (sites.data?.items ?? []).filter(
    (s) => s.archived_at === null && can(user, 'requests.routing', { site_id: s.id }),
  );
  const [chosenSite, setChosenSite] = useState('');
  const siteId = chosenSite || routableSites[0]?.id || '';
  const routing = useQuery({
    queryKey: ['request-routes', siteId],
    queryFn: () => api<SiteRouting>(`/sites/${siteId}/request-routes`),
    enabled: siteId !== '',
  });
  const activeCategories = (categories.data?.items ?? []).filter((c) => c.archived_at === null);

  return (
    <section className="mx-auto max-w-3xl p-4 sm:p-6">
      <h1 className="text-2xl font-semibold">{t('routing.title')}</h1>
      <p className="mt-2 text-muted-foreground">{t('routing.intro')}</p>

      {routableSites.length > 1 && (
        <div className="mt-4 grid max-w-sm gap-2">
          <Label htmlFor="routing-site">{t('routing.site')}</Label>
          <select
            id="routing-site"
            className={SELECT_CLASS}
            value={siteId}
            onChange={(e) => setChosenSite(e.target.value)}
          >
            {routableSites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.code} · {s.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {categories.isSuccess && activeCategories.length === 0 ? (
        <p className="mt-6">{t('routing.no_categories')}</p>
      ) : routing.isPending ? (
        <p className="mt-6 text-muted-foreground">{t('common.loading')}</p>
      ) : routing.isError ? (
        <p role="alert" className="mt-6 text-destructive">
          {t('common.load_error')}
        </p>
      ) : (
        <div className="mt-6 grid gap-4">
          {activeCategories.map((category) => (
            <CategoryRouting
              // A new form per site; after a save the form already holds the saved list.
              key={`${siteId}:${category.id}`}
              siteId={siteId}
              category={category}
              routing={routing.data}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function CategoryRouting({
  siteId,
  category,
  routing,
}: {
  siteId: string;
  category: Lookup;
  routing: SiteRouting;
}) {
  const queryClient = useQueryClient();
  const saved = routing.routes.find((r) => r.category_id === category.id)?.user_ids ?? [];
  const [chosen, setChosen] = useState<string[]>(saved);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const save = useMutation({
    mutationFn: () =>
      api<SiteRouting>(`/sites/${siteId}/request-routes/${category.id}`, {
        method: 'PUT',
        body: { user_ids: chosen },
      }),
    onSuccess: (next) => {
      queryClient.setQueryData(['request-routes', siteId], next);
      setMessage({ error: false, text: t('routing.saved') });
    },
    onError: (err) =>
      setMessage({ error: true, text: saveErrorMessage(err, t('common.error.generic')) }),
  });
  const changed = chosen.length !== saved.length || chosen.some((id) => !saved.includes(id));
  // Routable users, plus routed ones who no longer are (so they can be removed).
  const shown = routing.candidates.filter((c) => c.routable || saved.includes(c.id));

  return (
    <fieldset className="rounded-lg border p-4">
      <legend className="px-1 font-medium">{category.label}</legend>
      <p className="sr-only">{t('routing.users_of', { category: category.label })}</p>
      <div className="grid gap-1 sm:grid-cols-2">
        {shown.map((c) => (
          <label key={c.id} className="flex min-h-11 items-center gap-3 text-sm">
            <input
              type="checkbox"
              className="size-4"
              checked={chosen.includes(c.id)}
              disabled={!c.routable && !chosen.includes(c.id)}
              onChange={(e) => {
                setMessage(null);
                setChosen((ids) =>
                  e.target.checked ? [...ids, c.id] : ids.filter((id) => id !== c.id),
                );
              }}
            />
            <span>
              {c.routable ? c.name : t('routing.not_routable', { name: c.name })}
              <span className="text-muted-foreground">
                {' · '}
                {t(ROLE_LABEL[c.role])}
              </span>
            </span>
          </label>
        ))}
      </div>
      {chosen.length === 0 && (
        <p className="mt-2 text-sm text-muted-foreground">{t('routing.nobody')}</p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button
          variant="outline"
          disabled={!changed || save.isPending}
          onClick={() => save.mutate()}
        >
          {save.isPending ? t('common.saving') : t('common.save')}
        </Button>
        {message && (
          <p
            role={message.error ? 'alert' : 'status'}
            className={message.error ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}
          >
            {message.text}
          </p>
        )}
      </div>
    </fieldset>
  );
}
