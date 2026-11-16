// Pieces shared by the parts pages (PRD INV-01, INV-02; DECISIONS B-61, B-62).

import { useQuery } from '@tanstack/react-query';
import { t } from '../../../shared/i18n/index.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import type { PartStock } from '../../../shared/schemas/inventory.ts';
import type { Lookup } from '../../../shared/schemas/lookups.ts';
import { saveErrorMessage } from '../../admin/errors.ts';
import { ApiError, api } from '../../lib/api.ts';
import { formatNumber } from '../../lib/format.ts';

/** Every parts query starts with this key, so one invalidation refreshes them all. */
export const PARTS_KEY = ['parts'] as const;

/** All unit lookups, archived included (labels), in their sort order. */
export function useUnits() {
  return useQuery({
    queryKey: ['lookups', { category: 'unit', showArchived: true }],
    queryFn: () =>
      api<ListResponse<Lookup>>('/lookups?category=unit&include_archived=true&limit=1000'),
  });
}

/** A quantity with its unit code, e.g. "12.5 PCS". */
export function formatQuantity(value: number, unitCode: string): string {
  return `${formatNumber(value)} ${unitCode}`;
}

/** "Low" in a red outline (text, not only colour), "OK", or "Not stocked". */
export function StockState({ stock }: { stock: PartStock | null }) {
  if (!stock) return <span className="text-muted-foreground">{t('parts.not_stocked')}</span>;
  if (!stock.is_low) return <span>{t('parts.ok')}</span>;
  return (
    <span className="inline-flex items-center rounded-full border border-red-600 bg-red-50 px-2 py-0.5 text-xs font-medium text-red-800 dark:bg-transparent dark:text-red-300">
      {t('parts.low')}
    </span>
  );
}

export function partsError(err: unknown): string {
  if (err instanceof ApiError && err.code === 'PART_ARCHIVED') return t('parts.archived_error');
  if (err instanceof ApiError && err.code === 'UNIT_IN_USE') return t('parts.unit_in_use');
  return saveErrorMessage(err, t('parts.code_taken'));
}
