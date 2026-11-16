// The asset page's Preventive maintenance panel (DECISIONS B-59): the asset's schedules with
// their next due date; Admins and Managers of the site add schedules for it.

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { can } from '../../../shared/domain/permissions.ts';
import { t } from '../../../shared/i18n/index.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { PmSchedule } from '../../../shared/schemas/pm.ts';
import { Button } from '../../components/ui/button.tsx';
import { api } from '../../lib/api.ts';
import { useSession } from '../../session.tsx';
import { PM_KEY } from './common.tsx';
import { type PmAssetChoice, PmScheduleDialog } from './PmScheduleDialog.tsx';
import { PmScheduleTable } from './PmScheduleTable.tsx';

export function AssetPmPanel({ asset, active }: { asset: PmAssetChoice; active: boolean }) {
  const { user } = useSession();
  const [adding, setAdding] = useState(false);
  const path = `/pm-schedules?asset_id=${asset.id}`;
  const list = useQuery({
    queryKey: [...PM_KEY, 'schedules', path],
    queryFn: () => api<ListResponse<PmSchedule>>(`${path}&limit=100`),
  });
  const items = list.data?.items ?? [];
  return (
    <section className="mt-8" aria-labelledby="asset-pm-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="asset-pm-title" className="text-lg font-semibold">
          {t('nav.pm')}
        </h2>
        {active && can(user, 'pm.manage', { site_id: asset.site_id }) && (
          <Button variant="outline" onClick={() => setAdding(true)}>
            {t('pm.add')}
          </Button>
        )}
      </div>
      {list.isError && (
        <p role="alert" className="mt-2 text-destructive">
          {t('common.load_error')}
        </p>
      )}
      {list.data && items.length === 0 && (
        <p className="mt-2 text-muted-foreground">{t('pm.asset_empty')}</p>
      )}
      {items.length > 0 && <PmScheduleTable schedules={items} showAsset={false} />}
      {adding && (
        <PmScheduleDialog schedule={null} asset={asset} onClose={() => setAdding(false)} />
      )}
    </section>
  );
}
