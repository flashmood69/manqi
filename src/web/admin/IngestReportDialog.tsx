// Admin › API keys › Ingest report (docs/contracts/iot.md §5, DECISIONS B-90): what a key's
// devices sent since the server started and why readings were refused. Held in server memory,
// so it starts empty after a restart. Identifiers only, never values.

import { useQuery } from '@tanstack/react-query';
import type { ReadingRejection } from '../../shared/domain/ingest.ts';
import { currentLocale, type MessageKey, t } from '../../shared/i18n/index.ts';
import type { ApiKey } from '../../shared/schemas/api-keys.ts';
import type { IngestReport } from '../../shared/schemas/ingest.ts';
import { Button } from '../components/ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table.tsx';
import { api } from '../lib/api.ts';
import { formatNumber } from '../lib/format.ts';

function formatTime(iso: string): string {
  return new Intl.DateTimeFormat(currentLocale(), {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(iso));
}

const CODE_TEXT: Record<ReadingRejection, MessageKey> = {
  ASSET_UNKNOWN: 'ingest.code.asset_unknown',
  SENSOR_UNKNOWN: 'ingest.code.sensor_unknown',
  VALUE_INVALID: 'ingest.code.value_invalid',
  AT_INVALID: 'ingest.code.at_invalid',
  AT_IN_FUTURE: 'ingest.code.at_in_future',
  AT_TOO_OLD: 'ingest.code.at_too_old',
  TOPIC_INVALID: 'ingest.code.topic_invalid',
  PAYLOAD_INVALID: 'ingest.code.payload_invalid',
  RATE_LIMITED: 'ingest.code.rate_limited',
};

function codeText(code: ReadingRejection): string {
  return t(CODE_TEXT[code]);
}

export function IngestReportDialog({ apiKey, onClose }: { apiKey: ApiKey; onClose: () => void }) {
  const report = useQuery({
    queryKey: ['api-keys', apiKey.id, 'ingest-report'],
    queryFn: () => api<IngestReport>(`/api-keys/${apiKey.id}/ingest-report`),
  });
  const data = report.data;
  const rejected = Object.entries(data?.rejected ?? {}) as [ReadingRejection, number][];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogTitle>{t('ingest.report_title', { name: apiKey.name })}</DialogTitle>
        <DialogDescription>{t('ingest.report_body')}</DialogDescription>
        {report.isError && (
          <p role="alert" className="text-destructive">
            {t('common.load_error')}
          </p>
        )}
        {data && data.since === null && (
          <p className="text-muted-foreground">{t('ingest.report_empty')}</p>
        )}
        {data && data.since !== null && (
          <>
            <p>
              {t('ingest.report_counts', {
                since: formatTime(data.since),
                accepted: formatNumber(data.accepted),
                duplicates: formatNumber(data.duplicates),
                rate_limited: formatNumber(data.rate_limited),
              })}
            </p>
            {rejected.length > 0 && (
              <ul className="grid gap-1 text-sm">
                {rejected.map(([code, count]) => (
                  <li key={code}>
                    {codeText(code)}: {formatNumber(count)}
                  </li>
                ))}
              </ul>
            )}
            {data.recent.length > 0 && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('ingest.when')}</TableHead>
                    <TableHead>{t('ingest.channel')}</TableHead>
                    <TableHead>{t('ingest.problem')}</TableHead>
                    <TableHead>{t('ingest.asset')}</TableHead>
                    <TableHead>{t('ingest.sensor')}</TableHead>
                    <TableHead>{t('ingest.at_or_topic')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.recent.map((entry, i) => (
                    // Entries have no id; the list only changes when it is reloaded.
                    // biome-ignore lint/suspicious/noArrayIndexKey: a static list per load
                    <TableRow key={i}>
                      <TableCell>
                        <time dateTime={entry.occurred_at}>{formatTime(entry.occurred_at)}</time>
                      </TableCell>
                      <TableCell>{entry.channel === 'rest' ? 'REST' : 'MQTT'}</TableCell>
                      <TableCell>{codeText(entry.code)}</TableCell>
                      <TableCell className="font-mono text-xs">{entry.asset ?? '—'}</TableCell>
                      <TableCell className="font-mono text-xs">{entry.sensor ?? '—'}</TableCell>
                      <TableCell className="font-mono text-xs">
                        {entry.topic ?? entry.at ?? '—'}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => void report.refetch()}>
            {t('ingest.refresh')}
          </Button>
          <Button onClick={onClose}>{t('api_keys.done')}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
