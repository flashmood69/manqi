// The public report form (PRD WO-06, WO-12, DECISIONS B-05, B-28, B-45): for people without an
// account. With a scanned label the site and asset are known; without one the reporter picks a
// site that takes such reports, types its PIN when set, and may search its assets.

import { useMutation, useQuery } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useState } from 'react';
import { t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import type {
  PortalAsset,
  PortalForm as PortalFormData,
  PortalRequestCreated,
  PublicCategory,
} from '../../../shared/schemas/portal.ts';
import { REQUEST_DESCRIPTION_MAX, requestNumber } from '../../../shared/schemas/requests.ts';
import logoUrl from '../../assets/brand/manqi.svg';
import { DeviceLanguage } from '../../components/LanguagePicker.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Input, Label } from '../../components/ui/input.tsx';
import { ApiError, api } from '../../lib/api.ts';
import { SELECT_CLASS } from '../assets/common.tsx';

/** The frame of the public pages: no navigation, just the brand. */
export function PortalLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-background">
      <header className="flex items-center justify-between gap-2 border-b px-4 py-2">
        <img src={logoUrl} alt="ManQI" className="h-7 w-auto" />
        <DeviceLanguage />
      </header>
      <main className="mx-auto max-w-xl p-4 sm:p-6">{children}</main>
    </div>
  );
}

/** The message for a refused report. */
function portalError(err: unknown): string {
  if (!(err instanceof ApiError)) return t('common.error.generic');
  switch (err.code) {
    case 'PORTAL_PIN_WRONG':
      return t('portal.error.pin');
    case 'RATE_LIMITED':
      return t('portal.error.rate');
    case 'NOT_FOUND':
      return t('portal.error.closed');
    case 'VALIDATION_FAILED':
      return t('common.error.invalid');
    case 'NETWORK':
      return t('common.error.network');
    default:
      return t('common.error.generic');
  }
}

type Labelled = {
  site: { id: string; name: string };
  asset: { id: string; code: string; name: string };
  k: string;
  categories: PublicCategory[];
};

/**
 * The report form. `labelled`: from a valid label (site and asset fixed, no PIN); otherwise the
 * form without a label, which loads the sites that take such reports.
 */
export function PortalReportForm({ labelled }: { labelled?: Labelled }) {
  const [sent, setSent] = useState<PortalRequestCreated | null>(null);
  if (sent) {
    return (
      <div role="status" className="rounded-lg border p-4">
        <h2 className="text-lg font-semibold">{t('portal.sent_title')}</h2>
        <p className="mt-2">{t('portal.sent_body', { number: requestNumber(sent.number) })}</p>
        <p className="mt-4 text-sm">{t('portal.sent_link')}</p>
        <p className="mt-1 break-all">
          <a href={sent.status_url} className="font-medium underline underline-offset-4">
            {sent.status_url}
          </a>
        </p>
      </div>
    );
  }
  return labelled ? (
    <ReportFields labelled={labelled} categories={labelled.categories} onSent={setSent} />
  ) : (
    <UnlabelledReport onSent={setSent} />
  );
}

function UnlabelledReport({ onSent }: { onSent: (created: PortalRequestCreated) => void }) {
  const form = useQuery({
    queryKey: ['public', 'form'],
    queryFn: () => api<PortalFormData>('/public/form'),
  });
  if (form.isPending) return <p className="text-muted-foreground">{t('common.loading')}</p>;
  if (form.isError) {
    return (
      <p role="alert" className="text-destructive">
        {t('common.load_error')}
      </p>
    );
  }
  if (form.data.sites.length === 0) return <p>{t('portal.unavailable')}</p>;
  return <ReportFields form={form.data} categories={form.data.categories} onSent={onSent} />;
}

function ReportFields({
  labelled,
  form,
  categories,
  onSent,
}: {
  labelled?: Labelled;
  form?: PortalFormData;
  categories: PublicCategory[];
  onSent: (created: PortalRequestCreated) => void;
}) {
  const sites = form?.sites ?? [];
  const [opId] = useState(newId);
  const [siteId, setSiteId] = useState(sites.length === 1 ? (sites[0]?.id ?? '') : '');
  const [pin, setPin] = useState('');
  const [search, setSearch] = useState('');
  const [asset, setAsset] = useState<PortalAsset | null>(null);
  const [categoryId, setCategoryId] = useState('');
  const [description, setDescription] = useState('');
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [website, setWebsite] = useState('');
  const [error, setError] = useState<string | null>(null);

  const site = sites.find((s) => s.id === siteId);
  const pinReady = !site?.needs_pin || pin.trim().length >= 4;
  const found = useQuery({
    queryKey: ['public', 'assets', siteId, pin, search],
    queryFn: () =>
      api<PortalAsset[]>('/public/assets/search', {
        method: 'POST',
        body: { site_id: siteId, q: search, ...(pin ? { pin } : {}) },
      }),
    enabled: !labelled && siteId !== '' && pinReady && search.trim().length >= 2 && !asset,
    retry: false,
  });

  const send = useMutation({
    mutationFn: () =>
      api<PortalRequestCreated>('/public/requests', {
        method: 'POST',
        body: {
          op_id: opId,
          ...(labelled
            ? { label: { asset_id: labelled.asset.id, k: labelled.k } }
            : { site_id: siteId, asset_id: asset?.id ?? null, ...(pin ? { pin } : {}) }),
          category_id: categoryId || null,
          reporter_name: name,
          reporter_contact: contact,
          description,
          website,
        },
      }),
    onSuccess: onSent,
    onError: (err) => setError(portalError(err)),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    send.mutate();
  }

  const ready =
    (labelled !== undefined || (siteId !== '' && pinReady)) &&
    name.trim() !== '' &&
    description.trim() !== '' &&
    (categories.length === 0 || categoryId !== '') &&
    !send.isPending;

  return (
    <form className="grid gap-5" onSubmit={submit} noValidate>
      {labelled ? (
        <p className="text-lg">
          <span className="font-medium">{labelled.asset.code}</span> · {labelled.asset.name}
          <span className="block text-sm text-muted-foreground">{labelled.site.name}</span>
        </p>
      ) : (
        <>
          {sites.length > 1 && (
            <div className="grid gap-2">
              <Label htmlFor="portal-site">{t('portal.site')}</Label>
              <select
                id="portal-site"
                className={SELECT_CLASS}
                value={siteId}
                onChange={(e) => {
                  setSiteId(e.target.value);
                  setPin('');
                  setAsset(null);
                  setSearch('');
                }}
              >
                <option value="">{t('portal.site_choose')}</option>
                {sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {site?.needs_pin && (
            <div className="grid gap-2">
              <Label htmlFor="portal-pin">{t('portal.pin')}</Label>
              <Input
                id="portal-pin"
                inputMode="numeric"
                autoComplete="off"
                maxLength={8}
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                aria-describedby="portal-pin-hint"
              />
              <p id="portal-pin-hint" className="text-sm text-muted-foreground">
                {t('portal.pin_hint')}
              </p>
            </div>
          )}
          {siteId !== '' && pinReady && (
            <div className="grid gap-2">
              {asset ? (
                <>
                  <p className="text-sm font-medium">{t('portal.asset')}</p>
                  <div className="flex flex-wrap items-center gap-3">
                    <span>
                      <span className="font-medium">{asset.code}</span> · {asset.name}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setAsset(null)}
                    >
                      {t('portal.asset_clear')}
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <Label htmlFor="portal-asset-search">{t('portal.asset')}</Label>
                  <p className="text-sm text-muted-foreground">{t('portal.asset_hint')}</p>
                  <Input
                    id="portal-asset-search"
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    aria-label={t('portal.asset_search')}
                  />
                  {found.isError && (
                    <p role="alert" className="text-sm text-destructive">
                      {portalError(found.error)}
                    </p>
                  )}
                  {found.data &&
                    (found.data.length === 0 ? (
                      <p className="text-sm text-muted-foreground">{t('portal.asset_none')}</p>
                    ) : (
                      <ul className="grid gap-1">
                        {found.data.map((a) => (
                          <li key={a.id}>
                            <Button
                              type="button"
                              variant="ghost"
                              className="h-auto min-h-11 w-full justify-start text-left"
                              aria-label={t('portal.asset_pick', { code: a.code, name: a.name })}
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
          )}
        </>
      )}

      {categories.length > 0 && (
        <div className="grid gap-2">
          <Label htmlFor="portal-category">{t('portal.category')}</Label>
          <select
            id="portal-category"
            className={SELECT_CLASS}
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
          >
            <option value="">{t('portal.category_choose')}</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="grid gap-2">
        <Label htmlFor="portal-description">{t('portal.description')}</Label>
        <textarea
          id="portal-description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={REQUEST_DESCRIPTION_MAX}
          rows={5}
          className="rounded-md border bg-background px-3 py-2 text-base md:text-sm"
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="portal-name">{t('portal.name')}</Label>
        <Input
          id="portal-name"
          autoComplete="name"
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="portal-contact">{t('portal.contact')}</Label>
        <Input
          id="portal-contact"
          maxLength={200}
          value={contact}
          onChange={(e) => setContact(e.target.value)}
          aria-describedby="portal-contact-hint"
        />
        <p id="portal-contact-hint" className="text-sm text-muted-foreground">
          {t('portal.contact_hint')}
        </p>
      </div>
      {/* Honeypot (B-05): hidden from people and screen readers; bots fill it in. */}
      <div aria-hidden="true" className="absolute -left-[10000px] h-px w-px overflow-hidden">
        <label htmlFor="portal-website">{t('portal.honeypot')}</label>
        <input
          id="portal-website"
          name="website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
        />
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div>
        <Button type="submit" disabled={!ready}>
          {send.isPending ? t('portal.sending') : t('portal.submit')}
        </Button>
      </div>
    </form>
  );
}
