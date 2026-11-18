// The outbox warning of ARCHITECTURE §10 (DECISIONS B-85): changes have waited more than 24 hours
// or take more than 200 MB on the device, or some need attention. On My work and the Sync page.

import { Link } from 'react-router';
import { t } from '../../../shared/i18n/index.ts';
import { useOutbox } from '../../offline/useOutbox.ts';

export function OutboxWarning({ withLink = false }: { withLink?: boolean }) {
  const outbox = useOutbox();
  const summary = outbox.data?.summary;
  if (!summary) return null;
  const lines = [
    summary.rejected > 0 ? t('sync.warning.attention') : null,
    summary.too_old ? t('sync.warning.too_old') : null,
    summary.too_large ? t('sync.warning.too_large') : null,
  ].filter((line): line is string => line !== null);
  if (lines.length === 0) return null;
  return (
    <div
      role="status"
      className="mt-4 rounded-md border border-amber-600 bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-50"
    >
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
      {withLink && (
        <Link to="/sync" className="mt-1 inline-flex min-h-11 items-center font-medium underline">
          {t('sync.warning.open')}
        </Link>
      )}
    </div>
  );
}
