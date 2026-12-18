// The alerts of a work order (PRD IOT-05; DECISIONS B-96, B-98): the alert that created a rule
// work order and later firings of the same rule while it was open. Read-only: alerts are
// acknowledged in the alert log. Shows nothing for a work order without alerts.

import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { t } from '../../../shared/i18n/index.ts';
import type { WoAlert } from '../../../shared/schemas/rules.ts';
import { api } from '../../lib/api.ts';
import { formatInstant, formatNumber } from '../../lib/format.ts';
import { alertCondition } from './AlertsPage.tsx';

export function WoAlerts({ woId, timeZone }: { woId: string; timeZone: string }) {
  const alerts = useQuery({
    // Under the work order's key, so its changes and `alert.changed` refresh it.
    queryKey: ['work-orders', woId, 'alerts'],
    queryFn: () => api<WoAlert[]>(`/work-orders/${woId}/alerts`),
  });
  const items = alerts.data ?? [];
  if (items.length === 0) return null;
  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold">{t('wo.alerts')}</h2>
      <ul className="mt-3 grid gap-2">
        {items.map((a) => (
          <li key={a.id} className="text-sm">
            <span className="font-medium">
              {a.is_origin ? t('wo.alerts.origin') : t('wo.alerts.repeat')}
            </span>{' '}
            {t('wo.alerts.line', {
              time: formatInstant(a.fired_at, timeZone),
              rule: a.rule_name,
              sensor: a.sensor_key,
              value: formatNumber(a.value),
              unit: a.unit,
              condition: alertCondition(a),
            })}
            <span className="text-muted-foreground">
              {' · '}
              {a.cleared_at
                ? t('wo.alerts.cleared', { time: formatInstant(a.cleared_at, timeZone) })
                : t('alerts.active')}
              {' · '}
              {a.acknowledged_at ? t('wo.alerts.acknowledged') : t('wo.alerts.unacknowledged')}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-sm">
        <Link to="/alerts?view=all" className="underline underline-offset-4">
          {t('wo.alerts.open_log')}
        </Link>
      </p>
    </section>
  );
}
