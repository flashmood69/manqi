// The in-app problem report (PRD WO-06, DECISIONS B-29, B-30, B-43): site, optional asset,
// category (required while categories exist, preselected from the asset's type) and a
// description. Used on /requests/new and on a scanned label for Requesters (/a/:code).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import type { AssetBasic } from '../../../shared/schemas/assets.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import {
  REQUEST_DESCRIPTION_MAX,
  type RequestDefaults,
  requestNumber,
  type WorkRequest,
} from '../../../shared/schemas/requests.ts';
import { saveErrorMessage } from '../../admin/errors.ts';
import { Button } from '../../components/ui/button.tsx';
import { Input, Label } from '../../components/ui/input.tsx';
import { api } from '../../lib/api.ts';
import { SELECT_CLASS, useSites } from '../assets/common.tsx';
import { REQUESTS_KEY, useWorkCategories } from './common.tsx';

type AssetChoice = Pick<AssetBasic, 'id' | 'site_id' | 'code' | 'name'>;

export function RequestForm({ initialAsset = null }: { initialAsset?: AssetChoice | null }) {
  const [sent, setSent] = useState<WorkRequest | null>(null);
  // A new form (new op_id) after each sent report.
  const [formKey, setFormKey] = useState(0);

  if (sent) {
    return (
      <div role="status" className="rounded-lg border p-4">
        <h2 className="text-lg font-semibold">{t('requests.sent_title')}</h2>
        <p className="mt-2">{t('requests.sent_body', { number: requestNumber(sent.number) })}</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button asChild>
            <Link to="/requests">{t('requests.see_mine')}</Link>
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              setSent(null);
              setFormKey((k) => k + 1);
            }}
          >
            {t('requests.report_another')}
          </Button>
        </div>
      </div>
    );
  }
  return <ReportFields key={formKey} initialAsset={initialAsset} onSent={setSent} />;
}

function ReportFields({
  initialAsset,
  onSent,
}: {
  initialAsset: AssetChoice | null;
  onSent: (request: WorkRequest) => void;
}) {
  const queryClient = useQueryClient();
  const sites = useSites();
  const categories = useWorkCategories();
  const [opId] = useState(newId);
  const [siteId, setSiteId] = useState(initialAsset?.site_id ?? '');
  const [asset, setAsset] = useState<AssetChoice | null>(initialAsset);
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [categoryTouched, setCategoryTouched] = useState(false);
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);

  const activeSites = (sites.data?.items ?? []).filter((s) => s.archived_at === null);
  const activeCategories = (categories.data?.items ?? []).filter((c) => c.archived_at === null);
  // One site: nothing to choose.
  const onlySite = activeSites.length === 1 ? activeSites[0] : undefined;
  const effectiveSiteId = siteId || onlySite?.id || '';

  const found = useQuery({
    queryKey: ['assets', 'request-search', effectiveSiteId, search],
    queryFn: () =>
      api<ListResponse<AssetChoice>>(
        `/assets?site_id=${effectiveSiteId}&q=${encodeURIComponent(search)}&limit=10`,
      ),
    enabled: effectiveSiteId !== '' && search.trim().length >= 2 && asset === null,
  });

  // Preselect the category of the asset's type until the user picks one (B-30).
  const defaults = useQuery({
    queryKey: ['work-requests', 'defaults', asset?.id],
    queryFn: () => api<RequestDefaults>(`/work-requests/defaults?asset_id=${asset?.id}`),
    enabled: asset !== null,
  });
  useEffect(() => {
    const preselected = defaults.data?.category_id;
    if (!categoryTouched && preselected) setCategoryId(preselected);
  }, [defaults.data, categoryTouched]);

  const send = useMutation({
    mutationFn: () =>
      api<WorkRequest>('/work-requests', {
        method: 'POST',
        body: {
          op_id: opId,
          site_id: effectiveSiteId,
          asset_id: asset?.id ?? null,
          category_id: categoryId || null,
          description,
        },
      }),
    onSuccess: (request) => {
      void queryClient.invalidateQueries({ queryKey: REQUESTS_KEY });
      onSent(request);
    },
    onError: (err) => setError(saveErrorMessage(err, t('common.error.generic'))),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    send.mutate();
  }

  const needsCategory = activeCategories.length > 0;
  const ready =
    effectiveSiteId !== '' &&
    description.trim() !== '' &&
    (!needsCategory || categoryId !== '') &&
    !send.isPending;

  return (
    <form className="grid gap-5" onSubmit={submit} noValidate>
      <p className="text-muted-foreground">{t('requests.form_intro')}</p>

      {sites.isPending || onlySite || asset ? null : (
        <div className="grid gap-2">
          <Label htmlFor="request-site">{t('requests.site')}</Label>
          <select
            id="request-site"
            className={SELECT_CLASS}
            value={siteId}
            onChange={(e) => {
              setSiteId(e.target.value);
              setSearch('');
            }}
          >
            <option value="">—</option>
            {activeSites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.code} · {s.name}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="grid gap-2">
        {asset ? (
          <>
            <p className="text-sm font-medium">{t('requests.asset')}</p>
            <div className="flex flex-wrap items-center gap-3">
              <span>
                <span className="font-medium">{asset.code}</span> · {asset.name}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setAsset(null);
                  if (!categoryTouched) setCategoryId('');
                }}
              >
                {t('requests.asset_clear')}
              </Button>
            </div>
          </>
        ) : (
          <>
            <Label htmlFor="request-asset-search">{t('requests.asset')}</Label>
            <p className="text-sm text-muted-foreground">{t('requests.asset_hint')}</p>
            <Input
              id="request-asset-search"
              type="search"
              value={search}
              disabled={effectiveSiteId === ''}
              onChange={(e) => setSearch(e.target.value)}
              aria-label={t('requests.asset_search')}
            />
            {found.data &&
              (found.data.items.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('requests.asset_none')}</p>
              ) : (
                <ul className="grid gap-1">
                  {found.data.items.map((a) => (
                    <li key={a.id}>
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-auto min-h-11 w-full justify-start text-left"
                        aria-label={t('requests.asset_pick', { code: a.code, name: a.name })}
                        onClick={() => {
                          setAsset(a);
                          setSearch('');
                        }}
                      >
                        <span className="font-medium">{a.code}</span>&nbsp;· {a.name}
                      </Button>
                    </li>
                  ))}
                </ul>
              ))}
          </>
        )}
      </div>

      {needsCategory && (
        <div className="grid gap-2">
          <Label htmlFor="request-category">{t('requests.category')}</Label>
          <select
            id="request-category"
            className={SELECT_CLASS}
            value={categoryId}
            required
            onChange={(e) => {
              setCategoryId(e.target.value);
              setCategoryTouched(true);
            }}
          >
            <option value="">{t('requests.category_choose')}</option>
            {activeCategories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="grid gap-2">
        <Label htmlFor="request-description">{t('requests.description')}</Label>
        <textarea
          id="request-description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={REQUEST_DESCRIPTION_MAX}
          rows={5}
          required
          className="rounded-md border bg-background px-3 py-2 text-base md:text-sm"
        />
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div>
        <Button type="submit" disabled={!ready}>
          {send.isPending ? t('requests.sending') : t('requests.submit')}
        </Button>
      </div>
    </form>
  );
}
