// The PM schedule table: managers of the site edit, archive and restore its schedules.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { can } from '../../../shared/domain/permissions.ts';
import { t } from '../../../shared/i18n/index.ts';
import type { PmSchedule } from '../../../shared/schemas/pm.ts';
import { woNumber } from '../../../shared/schemas/work-orders.ts';
import { saveErrorMessage } from '../../admin/errors.ts';
import { Button } from '../../components/ui/button.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.tsx';
import { ApiError, api } from '../../lib/api.ts';
import { formatDay } from '../../lib/format.ts';
import { useSession } from '../../session.tsx';
import { nextDueText, PM_KEY, recurrenceText } from './common.tsx';
import { PmScheduleDialog } from './PmScheduleDialog.tsx';

/** Schedules as a table; managers of the site edit, archive and restore them. */
export function PmScheduleTable({
  schedules,
  showAsset,
}: {
  schedules: PmSchedule[];
  showAsset: boolean;
}) {
  const { user } = useSession();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<PmSchedule | null>(null);
  const [error, setError] = useState<string | null>(null);

  const archive = useMutation({
    mutationFn: ({ schedule, archived }: { schedule: PmSchedule; archived: boolean }) =>
      api<PmSchedule>(`/pm-schedules/${schedule.id}/${archived ? 'archive' : 'restore'}`, {
        method: 'POST',
      }),
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: PM_KEY });
    },
    onError: (err) =>
      setError(
        err instanceof ApiError && err.code === 'TEMPLATE_ARCHIVED'
          ? t('pm.template_archived')
          : saveErrorMessage(err, t('common.error.generic')),
      ),
  });

  const label = (s: PmSchedule) =>
    showAsset ? `${s.asset_code} ${s.template_name}` : s.template_name;

  return (
    <>
      {error && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {error}
        </p>
      )}
      <Table className="mt-4">
        <TableHeader>
          <TableRow>
            {showAsset && <TableHead>{t('pm.asset')}</TableHead>}
            <TableHead>{t('pm.template')}</TableHead>
            <TableHead>{t('pm.recurrence')}</TableHead>
            <TableHead>{t('pm.next_due')}</TableHead>
            <TableHead>{t('pm.assignee')}</TableHead>
            <TableHead>{t('pm.open_wo')}</TableHead>
            <TableHead className="text-right">{t('common.actions')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {schedules.map((s) => {
            const manage = can(user, 'pm.manage', { site_id: s.site_id });
            return (
              <TableRow key={s.id}>
                {showAsset && (
                  <TableCell>
                    <Link to={`/assets/${s.asset_id}`} className="font-medium underline">
                      {s.asset_code}
                    </Link>{' '}
                    · {s.asset_name}
                    {!s.asset_active && (
                      <span className="block text-xs text-muted-foreground">
                        {t('pm.asset_inactive')}
                      </span>
                    )}
                  </TableCell>
                )}
                <TableCell>{s.template_name}</TableCell>
                <TableCell>
                  {recurrenceText(s)}
                  {s.lead_days > 0 && (
                    <span className="block text-xs text-muted-foreground">
                      {t('pm.lead_days_short', { count: s.lead_days })}
                    </span>
                  )}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {s.archived_at ? t('common.archived') : nextDueText(s)}
                </TableCell>
                <TableCell>{s.assignee_name ?? '—'}</TableCell>
                <TableCell>
                  {s.open_wo ? (
                    <Link to={`/work-orders/${s.open_wo.id}`} className="underline">
                      {woNumber(s.open_wo.number)}
                    </Link>
                  ) : (
                    '—'
                  )}
                </TableCell>
                <TableCell className="space-x-2 text-right whitespace-nowrap">
                  {manage && (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setEditing(s)}
                        aria-label={`${t('common.edit')} ${label(s)}`}
                      >
                        {t('common.edit')}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={archive.isPending}
                        onClick={() => archive.mutate({ schedule: s, archived: !s.archived_at })}
                        aria-label={`${s.archived_at ? t('common.restore') : t('common.archive')} ${label(s)}`}
                      >
                        {s.archived_at ? t('common.restore') : t('common.archive')}
                      </Button>
                    </>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {editing && (
        <PmScheduleDialog schedule={editing} asset={null} onClose={() => setEditing(null)} />
      )}
    </>
  );
}
