// /a/:code — where a scanned asset label lands for a signed-in user (DECISIONS B-20, B-29).
// Staff of the site go to the asset page; a Requester of the site will get the request form
// with the asset preselected (M4); anyone else is told they have no access. Signed-out users
// reach this page after signing in (the public form for them comes with M4). The label's
// `?k=` token is ignored here (B-28).

import { useQuery } from '@tanstack/react-query';
import { Link, Navigate, useParams } from 'react-router';
import { t } from '../../../shared/i18n/index.ts';
import type { AssetResolution } from '../../../shared/schemas/assets.ts';
import { Button } from '../../components/ui/button.tsx';
import { api } from '../../lib/api.ts';

export function ScanPage() {
  const { code = '' } = useParams();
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
          <p className="mt-4 text-lg">
            <span className="font-medium">{result.asset.code}</span> · {result.asset.name}
          </p>
          <p className="mt-4 text-muted-foreground">{t('scan.report_later')}</p>
        </>
      ) : (
        <>
          <h1 className="text-2xl font-semibold">{t('scan.no_access')}</h1>
          <p className="mt-4 text-muted-foreground">{t('scan.no_access_body', { code })}</p>
        </>
      )}
      <Button asChild variant="outline" className="mt-6">
        <Link to="/">{t('not_found.back')}</Link>
      </Button>
    </section>
  );
}
