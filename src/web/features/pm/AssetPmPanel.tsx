// The asset page's Preventive maintenance panel (DECISIONS B-59, B-99): the asset's calendar and
// meter schedules with their next due date or reading, and its condition-based PM (rules with a
// PM template, read-only: they are managed in the Sensors panel). Admins and Managers of the site
// add schedules for it.

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { can } from '../../../shared/domain/permissions.ts';
import { t } from '../../../shared/i18n/index.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { PmSchedule } from '../../../shared/schemas/pm.ts';
import type { Rule } from '../../../shared/schemas/rules.ts';
import { Button } from '../../components/ui/button.tsx';
import { api } from '../../lib/api.ts';
import { useSession } from '../../session.tsx';
import { conditionText, RULES_KEY } from '../sensors/SensorRules.tsx';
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
  // Same query as the Sensors panel, so both share one request.
  const rules = useQuery({
    queryKey: [...RULES_KEY, 'asset', asset.id, false],
    queryFn: () => api<ListResponse<Rule>>(`/assets/${asset.id}/rules`),
    enabled: can(user, 'sensors.view', { site_id: asset.site_id }),
  });
  const conditionPm = (rules.data?.items ?? []).filter(
    (r) => r.action === 'alert_wo' && r.pm_template_name !== null,
  );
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
      {conditionPm.length > 0 && (
        <div className="mt-4">
          <h3 className="text-sm font-semibold">{t('pm.condition')}</h3>
          <p className="text-sm text-muted-foreground">{t('pm.condition_hint')}</p>
          <ul className="mt-2 grid gap-1 text-sm">
            {conditionPm.map((r) => (
              <li key={r.id}>
                {t('pm.condition_line', {
                  rule: r.name,
                  sensor: r.sensor_key,
                  condition: conditionText(r),
                  template: r.pm_template_name ?? '',
                })}
                {!r.is_active && (
                  <span className="text-muted-foreground"> · {t('pm.condition_inactive')}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {adding && (
        <PmScheduleDialog schedule={null} asset={asset} onClose={() => setAdding(false)} />
      )}
    </section>
  );
}
