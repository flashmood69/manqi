// /a/:code — where a scanned asset label lands for a signed-in user (DECISIONS B-20, B-29).
// Staff of the site go to the asset page; a Requester of the site gets the request form with
// the asset preselected; anyone else is treated as not signed in: the public form when the
// label is valid and its site takes portal reports, otherwise "no access" (B-29). Signed-out
// users get the public form directly (PublicLabelPage, B-28).

import { useQuery } from '@tanstack/react-query';
import { Link, Navigate, useParams, useSearchParams } from 'react-router';
import { t } from '../../../shared/i18n/index.ts';
import type { AssetResolution } from '../../../shared/schemas/assets.ts';
import { Button } from '../../components/ui/button.tsx';
import { api } from '../../lib/api.ts';
import { PublicLabel } from '../portal/PortalPages.tsx';
import { RequestForm } from '../requests/RequestForm.tsx';

export function ScanPage() {
  const { code = '' } = useParams();
  const [params] = useSearchParams();
  const resolution = useQuery({
    queryKey: ['assets', 'resolve', code],
    queryFn: () => api<AssetResolution>(`/assets/resolve?code=${encodeURIComponent(code)}`),
    retry: false,
  });

  if (resolution.isPending) {
    return <p className="p-6 text-muted-foreground">{t('common.loading')}</p>;
  }
  if (resolution.isError) {
    return (
      <p role="alert" className="p-6 text-destructive">
        {t('common.load_error')}
      </p>
    );
  }
  const result = resolution.data;
  if (result.result === 'asset') return <Navigate to={`/assets/${result.asset_id}`} replace />;

  return (
    <section className="mx-auto max-w-xl p-6">
      {result.result === 'request' ? (
        <>
          <h1 className="text-2xl font-semibold">{t('scan.report_title')}</h1>
          <div className="mt-4">
            <RequestForm initialAsset={result.asset} />
          </div>
        </>
      ) : (
        <PublicLabel
          code={code}
          k={params.get('k')}
          noAccess={
            <>
              <h1 className="text-2xl font-semibold">{t('scan.no_access')}</h1>
              <p className="mt-4 text-muted-foreground">{t('scan.no_access_body', { code })}</p>
              <Button asChild variant="outline" className="mt-6">
                <Link to="/">{t('not_found.back')}</Link>
              </Button>
            </>
          }
        />
      )}
    </section>
  );
}
