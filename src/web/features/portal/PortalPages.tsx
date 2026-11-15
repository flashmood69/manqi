// The public pages of the request portal (DECISIONS B-05, B-27, B-28, B-29, B-45), outside the
// app shell and without a session: /request, /a/:code when signed out, and /r/:token.

import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { t } from '../../../shared/i18n/index.ts';
import type { LabelResolution, PortalRequestStatus } from '../../../shared/schemas/portal.ts';
import { requestNumber } from '../../../shared/schemas/requests.ts';
import { ApiError, api } from '../../lib/api.ts';
import { formatInstant } from '../../lib/format.ts';
import { PortalLayout, PortalReportForm } from './PortalForm.tsx';

/** /request: a report without a scanned label (only for sites that allow it, B-28). */
export function PublicRequestPage() {
  return (
    <PortalLayout>
      <h1 className="text-2xl font-semibold">{t('portal.title')}</h1>
      <p className="mt-2 text-muted-foreground">{t('portal.intro')}</p>
      <div className="mt-6">
        <PortalReportForm />
      </div>
    </PortalLayout>
  );
}

/**
 * What a scanned label shows without access to the asset: the form with the asset for a valid
 * label, the form without a label otherwise, or that the site takes no reports here.
 * `noAccess` replaces the "closed" text for a signed-in user without the site (B-29).
 */
export function PublicLabel({
  code,
  k,
  noAccess,
}: {
  code: string;
  k: string | null;
  noAccess?: ReactNode;
}) {
  const resolution = useQuery({
    queryKey: ['public', 'label', code, k],
    queryFn: () =>
      api<LabelResolution>(
        `/public/labels/${encodeURIComponent(code)}${k ? `?k=${encodeURIComponent(k)}` : ''}`,
      ),
    retry: false,
  });
  if (resolution.isPending) return <p className="text-muted-foreground">{t('common.loading')}</p>;
  if (resolution.isError) {
    return (
      <p role="alert" className="text-destructive">
        {t('common.load_error')}
      </p>
    );
  }
  const result = resolution.data;
  const staffLink = (
    <p className="mt-8 text-sm">
      <a href={result.staff_url} className="underline underline-offset-4">
        {t('portal.staff_link')}
      </a>
    </p>
  );
  if (result.result === 'closed' || (noAccess && result.result === 'unsigned')) {
    return (
      <>
        {noAccess ?? <p>{t('portal.closed')}</p>}
        {!noAccess && staffLink}
      </>
    );
  }
  return (
    <>
      <h1 className="text-2xl font-semibold">{t('portal.title')}</h1>
      <p className="mt-2 text-muted-foreground">{t('portal.intro')}</p>
      {result.result === 'unsigned' && (
        <p className="mt-2 text-sm text-muted-foreground">{t('portal.unsigned_note')}</p>
      )}
      <div className="mt-6">
        {result.result === 'form' ? (
          <PortalReportForm
            labelled={{
              site: result.site,
              asset: result.asset,
              k: k ?? '',
              categories: result.categories,
            }}
          />
        ) : (
          <PortalReportForm />
        )}
      </div>
      {!noAccess && staffLink}
    </>
  );
}

/** /a/:code for someone without a session (B-27, B-28). */
export function PublicLabelPage() {
  const { code = '' } = useParams();
  const [params] = useSearchParams();
  return (
    <PortalLayout>
      <PublicLabel code={code} k={params.get('k')} />
    </PortalLayout>
  );
}

/** /r/:token: what happened to a report, without any internal detail (B-05). */
export function PublicStatusPage() {
  const { token = '' } = useParams();
  const status = useQuery({
    queryKey: ['public', 'status', token],
    queryFn: () => api<PortalRequestStatus>(`/public/requests/${encodeURIComponent(token)}`),
    retry: false,
  });
  return (
    <PortalLayout>
      {status.isPending ? (
        <p className="text-muted-foreground">{t('common.loading')}</p>
      ) : status.isError ? (
        status.error instanceof ApiError &&
        (status.error.code === 'NOT_FOUND' || status.error.code === 'VALIDATION_FAILED') ? (
          <p>{t('portal.status_not_found')}</p>
        ) : (
          <p role="alert" className="text-destructive">
            {t('common.load_error')}
          </p>
        )
      ) : (
        <>
          <h1 className="text-2xl font-semibold">
            {t('portal.status_title', { number: requestNumber(status.data.number) })}
          </h1>
          <p className="mt-4 text-lg">{t(`portal.status.${status.data.status}`)}</p>
          <dl className="mt-6 grid gap-4 sm:grid-cols-2">
            <div>
              <dt className="text-sm text-muted-foreground">{t('portal.status_site')}</dt>
              <dd className="mt-1">{status.data.site_name}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">{t('portal.status_sent')}</dt>
              <dd className="mt-1">
                {formatInstant(status.data.created_at, status.data.time_zone)}
              </dd>
            </div>
          </dl>
        </>
      )}
    </PortalLayout>
  );
}
