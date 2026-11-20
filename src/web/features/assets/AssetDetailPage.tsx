// /assets/:id: one asset with where it sits, its fields, children and its maintenance history.
// Admins and Managers of the site can edit, change the status, archive and add children.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { FieldDef } from '../../../shared/domain/custom-fields.ts';
import { can } from '../../../shared/domain/permissions.ts';
import { t } from '../../../shared/i18n/index.ts';
import type { Asset, AssetDetail, AssetListItem } from '../../../shared/schemas/assets.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import { saveErrorMessage } from '../../admin/errors.ts';
import { Button } from '../../components/ui/button.tsx';
import { ApiError, api } from '../../lib/api.ts';
import { formatDay, formatInstant, formatNumber } from '../../lib/format.ts';
import { useSession } from '../../session.tsx';
import { AssetPartsPanel } from '../parts/AssetPartsPanel.tsx';
import { AssetPmPanel } from '../pm/AssetPmPanel.tsx';
import { AssetSensorsPanel } from '../sensors/AssetSensorsPanel.tsx';
import { type AssetFormDefaults, AssetFormDialog } from './AssetFormDialog.tsx';
import { AssetHistory } from './AssetHistory.tsx';
import {
  ASSETS_KEY,
  KIND_LABEL,
  StatusBadge,
  useAssetTypes,
  useCriticalities,
  useSites,
} from './common.tsx';
import { PrintLabelsDialog } from './PrintLabelsDialog.tsx';
import { StatusDialog } from './StatusDialog.tsx';

function fieldValue(def: FieldDef, value: unknown): string {
  if (value === undefined || value === null || value === '') return '—';
  if (def.type === 'date' && typeof value === 'string') return formatDay(value);
  if (def.type === 'number' && typeof value === 'number') return formatNumber(value);
  return String(value);
}

function archiveError(err: unknown): string {
  if (err instanceof ApiError && err.code === 'HAS_ACTIVE_CHILDREN') {
    return t('assets.has_active_children', { count: Number(err.details.children ?? 0) });
  }
  if (err instanceof ApiError && err.code === 'PARENT_ARCHIVED') return t('assets.parent_archived');
  return saveErrorMessage(err, t('common.error.generic'));
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1">{children}</dd>
    </div>
  );
}

export function AssetDetailPage() {
  const { id = '' } = useParams();
  const { user } = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const sites = useSites();
  const types = useAssetTypes();
  const criticalities = useCriticalities();
  const [dialog, setDialog] = useState<
    | { kind: 'edit' }
    | { kind: 'status' }
    | { kind: 'label' }
    | { kind: 'child'; defaults: AssetFormDefaults }
    | null
  >(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const detail = useQuery({
    queryKey: [...ASSETS_KEY, 'detail', id],
    queryFn: () => api<AssetDetail>(`/assets/${id}`),
    retry: false,
  });
  const children = useQuery({
    queryKey: [...ASSETS_KEY, 'children', id],
    queryFn: () => api<ListResponse<AssetListItem>>(`/assets?parent_id=${id}&limit=500`),
    enabled: detail.isSuccess,
  });

  const archive = useMutation({
    mutationFn: (archived: boolean) =>
      api<Asset>(`/assets/${id}/${archived ? 'archive' : 'restore'}`, { method: 'POST' }),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ASSETS_KEY });
    },
    onError: (err) => setActionError(archiveError(err)),
  });

  if (detail.isPending) return <p className="p-6 text-muted-foreground">{t('common.loading')}</p>;
  if (detail.isError) {
    const notFound = detail.error instanceof ApiError && detail.error.code === 'NOT_FOUND';
    return (
      <section className="mx-auto max-w-3xl p-6">
        <h1 className="text-2xl font-semibold">
          {notFound ? t('assets.not_found') : t('common.load_error')}
        </h1>
        <Button asChild variant="outline" className="mt-4">
          <Link to="/assets">{t('assets.back_to_list')}</Link>
        </Button>
      </section>
    );
  }

  const asset = detail.data;
  const site = (sites.data?.items ?? []).find((s) => s.id === asset.site_id);
  const type = (types.data?.items ?? []).find((ty) => ty.id === asset.type_id);
  const criticality = (criticalities.data?.items ?? []).find((c) => c.id === asset.criticality_id);
  const mayManage = can(user, 'assets.manage', { site_id: asset.site_id });
  const timeZone = site?.time_zone ?? 'UTC';

  return (
    <section className="mx-auto max-w-4xl p-4 sm:p-6">
      <nav aria-label={t('assets.breadcrumb')} className="text-sm text-muted-foreground">
        <ol className="flex flex-wrap items-center gap-1">
          <li>
            <Link to={`/assets?view=tree&site=${asset.site_id}`} className="hover:underline">
              {site ? site.name : t('assets.site')}
            </Link>
          </li>
          {asset.ancestors.map((a) => (
            <li key={a.id} className="flex items-center gap-1">
              <span aria-hidden="true">/</span>
              <Link to={`/assets/${a.id}`} className="hover:underline">
                {a.code}
              </Link>
            </li>
          ))}
          <li className="flex items-center gap-1">
            <span aria-hidden="true">/</span>
            <span aria-current="page">{asset.code}</span>
          </li>
        </ol>
      </nav>

      <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">{asset.name}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-muted-foreground">
            <span>{asset.code}</span>
            <StatusBadge status={asset.status} />
            {asset.archived_at && (
              <span className="rounded-full border px-2 py-0.5 text-xs">
                {t('common.archived')}
              </span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {/* B-29: staff who scanned a label can report from the asset page. */}
          {!asset.archived_at && can(user, 'requests.submit', { site_id: asset.site_id }) && (
            <Button asChild variant="outline">
              <Link to={`/requests/new?asset=${asset.id}`}>{t('assets.report_problem')}</Link>
            </Button>
          )}
          {mayManage && (
            <>
              <Button variant="outline" onClick={() => setDialog({ kind: 'edit' })}>
                {t('common.edit')}
              </Button>
              {!asset.archived_at && (
                <Button variant="outline" onClick={() => setDialog({ kind: 'status' })}>
                  {t('assets.change_status')}
                </Button>
              )}
              <Button
                variant="outline"
                disabled={archive.isPending}
                onClick={() => archive.mutate(!asset.archived_at)}
              >
                {asset.archived_at ? t('common.restore') : t('common.archive')}
              </Button>
            </>
          )}
        </div>
      </div>
      {actionError && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {actionError}
        </p>
      )}

      <dl className="mt-6 grid gap-4 sm:grid-cols-3">
        <Detail label={t('assets.kind')}>{t(KIND_LABEL[asset.kind])}</Detail>
        <Detail label={t('assets.type')}>{type ? type.name : '—'}</Detail>
        <Detail label={t('assets.criticality')}>{criticality ? criticality.label : '—'}</Detail>
        <Detail label={t('assets.site')}>{site ? `${site.code} · ${site.name}` : ''}</Detail>
        <Detail label={t('assets.created')}>{formatInstant(asset.created_at, timeZone)}</Detail>
        <Detail label={t('assets.updated')}>{formatInstant(asset.updated_at, timeZone)}</Detail>
      </dl>

      {type && type.field_defs.length > 0 && (
        <section className="mt-8">
          <h2 className="text-lg font-semibold">{t('assets.custom_fields')}</h2>
          <dl className="mt-3 grid gap-4 sm:grid-cols-3">
            {type.field_defs.map((def) => (
              <Detail key={def.key} label={def.label}>
                {fieldValue(def, asset.custom_fields[def.key])}
              </Detail>
            ))}
          </dl>
        </section>
      )}

      <section className="mt-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">{t('assets.children')}</h2>
          {mayManage && !asset.archived_at && asset.kind !== 'component' && (
            <Button
              variant="outline"
              onClick={() =>
                setDialog({
                  kind: 'child',
                  defaults: {
                    site_id: asset.site_id,
                    parent: { id: asset.id, code: asset.code, name: asset.name, kind: asset.kind },
                  },
                })
              }
            >
              {t('assets.add_child')}
            </Button>
          )}
        </div>
        {children.data && children.data.items.length === 0 && (
          <p className="mt-2 text-muted-foreground">{t('assets.no_children')}</p>
        )}
        {children.data && children.data.items.length > 0 && (
          <ul className="mt-2 grid gap-1">
            {children.data.items.map((c) => (
              <li key={c.id} className="flex min-h-11 flex-wrap items-center gap-2">
                <Link to={`/assets/${c.id}`} className="underline-offset-4 hover:underline">
                  <span className="font-medium">{c.code}</span> · {c.name}
                </Link>
                <StatusBadge status={c.status} />
              </li>
            ))}
          </ul>
        )}
      </section>

      {mayManage && !asset.archived_at && (
        <section className="mt-8">
          <h2 className="text-lg font-semibold">{t('assets.label')}</h2>
          <div className="mt-3 flex flex-wrap items-center gap-4">
            <img
              src={`/api/v1/assets/${asset.id}/qr.svg?v=${asset.code}`}
              alt={t('assets.label_alt', { code: asset.code })}
              className="size-32 rounded border bg-white"
            />
            <div className="grid gap-2">
              <p className="max-w-sm text-sm text-muted-foreground">{t('assets.label_hint')}</p>
              <div>
                <Button variant="outline" onClick={() => setDialog({ kind: 'label' })}>
                  {t('assets.print_label')}
                </Button>
              </div>
            </div>
          </div>
        </section>
      )}

      {can(user, 'pm.view', { site_id: asset.site_id }) && (
        <AssetPmPanel
          asset={{ id: asset.id, site_id: asset.site_id, code: asset.code, name: asset.name }}
          active={!asset.archived_at && asset.status !== 'decommissioned'}
        />
      )}

      {can(user, 'parts.view', { site_id: asset.site_id }) && (
        <AssetPartsPanel asset={{ id: asset.id, site_id: asset.site_id, code: asset.code }} />
      )}

      {can(user, 'sensors.view', { site_id: asset.site_id }) && (
        <AssetSensorsPanel
          asset={{
            id: asset.id,
            site_id: asset.site_id,
            code: asset.code,
            archived: asset.archived_at !== null,
          }}
          timeZone={site?.time_zone ?? 'UTC'}
        />
      )}

      {can(user, 'assets.view', { site_id: asset.site_id }) && (
        <AssetHistory assetId={asset.id} timeZone={site?.time_zone ?? 'UTC'} />
      )}

      {dialog?.kind === 'edit' && <AssetFormDialog asset={asset} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'child' && (
        <AssetFormDialog
          asset={null}
          defaults={dialog.defaults}
          onClose={() => setDialog(null)}
          onSaved={(saved) => navigate(`/assets/${saved.id}`)}
        />
      )}
      {dialog?.kind === 'status' && <StatusDialog asset={asset} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'label' && (
        <PrintLabelsDialog
          filters={new URLSearchParams({ id: asset.id })}
          count={1}
          onClose={() => setDialog(null)}
        />
      )}
    </section>
  );
}
