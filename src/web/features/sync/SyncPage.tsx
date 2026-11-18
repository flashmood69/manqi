// /sync (ARCHITECTURE §10, PRD MOB-03, DECISIONS B-85): the state of offline sync for users who
// may work offline — online or not, changes waiting, the last successful sync, "Sync now", the
// outbox warnings, and "Needs attention": the changes the server refused, each with what it was,
// why it was refused and the work order as the server has it now. Copy (or Save photo) keeps
// what the technician needs; Discard removes it from the device after a confirmation.

import { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router';
import { can } from '../../../shared/domain/permissions.ts';
import { t } from '../../../shared/i18n/index.ts';
import { woNumber } from '../../../shared/schemas/work-orders.ts';
import { Button } from '../../components/ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog.tsx';
import { formatInstant } from '../../lib/format.ts';
import type { OutboxEntry } from '../../offline/db.ts';
import { syncNow } from '../../offline/engine.ts';
import { opSummary, rejectionReason, type SummaryNames } from '../../offline/op-summary.ts';
import { getPhoto } from '../../offline/outbox.ts';
import { discardOp, useOutbox } from '../../offline/useOutbox.ts';
import { useSyncStatus, useWorkPackage } from '../../offline/useWorkPackage.ts';
import { useSession } from '../../session.tsx';
import { statusLabel } from '../workorders/common.tsx';
import { OutboxWarning } from './OutboxWarning.tsx';

/** The browser's own zone, for times without a site. */
function localZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function SyncPage() {
  const { user } = useSession();
  const status = useSyncStatus();
  const outbox = useOutbox();
  const work = useWorkPackage();
  // Only those who work offline have an outbox (B-81 `sync.use`).
  if (!can(user, 'sync.use')) return <Navigate to="/" replace />;

  const pkg = work.data?.pkg ?? null;
  const names: SummaryNames = {
    parts: pkg?.parts ?? [],
    lookups: pkg?.lookups ?? [],
    steps: pkg?.checklist_items ?? [],
  };
  const zone = localZone();
  const summary = outbox.data?.summary;

  return (
    <section className="mx-auto max-w-3xl p-4 sm:p-6">
      <h1 className="text-2xl font-semibold">{t('sync.title')}</h1>
      <div className="mt-4 grid gap-1" role="status">
        <p className="font-medium">
          {status.signed_out
            ? t('sync.status.signed_out')
            : !status.online
              ? t('sync.status.offline')
              : status.syncing
                ? t('sync.status.syncing')
                : t('sync.status.online')}
        </p>
        {summary && (
          <p>
            {summary.count === 0
              ? t('sync.all_saved')
              : t('sync.waiting', { count: summary.count })}
          </p>
        )}
        {status.retry_at !== null && status.online && (
          <p className="text-sm text-muted-foreground">
            {t('sync.status.retry', {
              time: formatInstant(new Date(status.retry_at).toISOString(), zone),
            })}
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          {status.last_synced_at
            ? t('sync.last_synced', { time: formatInstant(status.last_synced_at, zone) })
            : t('sync.never_synced')}
        </p>
      </div>
      <Button
        className="mt-3 h-12"
        disabled={!status.online || status.syncing || status.signed_out}
        onClick={() => syncNow()}
      >
        {t('sync.now')}
      </Button>
      <OutboxWarning />

      <h2 id="sync-attention" className="mt-8 text-lg font-semibold">
        {t('sync.attention.title')}
      </h2>
      {(outbox.data?.rejected ?? []).length === 0 ? (
        <p className="mt-2 text-muted-foreground">{t('sync.attention.empty')}</p>
      ) : (
        <>
          <p className="mt-1 text-sm text-muted-foreground">{t('sync.attention.intro')}</p>
          <ul aria-labelledby="sync-attention" className="mt-3 grid gap-3">
            {(outbox.data?.rejected ?? []).map((entry) => (
              <AttentionItem
                key={entry.op.op_id}
                entry={entry}
                names={names}
                fallbackTitle={pkg?.work_orders.find((w) => w.id === entry.op.wo_id) ?? null}
                timeZone={
                  pkg?.sites.find(
                    (s) =>
                      s.id ===
                      (entry.rejected?.work_order?.site_id ??
                        pkg.work_orders.find((w) => w.id === entry.op.wo_id)?.site_id),
                  )?.time_zone ?? zone
                }
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function AttentionItem({
  entry,
  names,
  fallbackTitle,
  timeZone,
}: {
  entry: OutboxEntry;
  names: SummaryNames;
  /** The work order from the device, when the server sent none. */
  fallbackTitle: { number: number; title: string } | null;
  timeZone: string;
}) {
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const rejection = entry.rejected;
  const wo = rejection?.work_order ?? null;
  const known = wo ?? fallbackTitle;
  const number = known ? woNumber(known.number) : null;
  const what = opSummary(entry.op, names);
  const reason = rejection
    ? (rejectionReason(rejection.error.code) ?? rejection.error.message)
    : '';
  const made = formatInstant(entry.op.created_at, timeZone);
  const isPhoto = entry.photo_file_id !== null;

  async function copy() {
    const lines = [number && known ? `${number} ${known.title}` : null, what, made];
    try {
      await navigator.clipboard.writeText(lines.filter((l) => l !== null).join('\n'));
      setCopied('yes');
    } catch {
      setCopied('failed');
    }
  }

  async function discard() {
    setDiscarding(true);
    await discardOp(entry.op.op_id);
  }

  return (
    <li className="rounded-lg border p-3">
      {known && number && (
        <p className="text-sm text-muted-foreground">
          {number} · {known.title}
        </p>
      )}
      <p className="font-medium whitespace-pre-wrap select-text">{what}</p>
      {isPhoto && entry.photo_file_id && <LocalPhoto fileId={entry.photo_file_id} label={what} />}
      <p className="text-sm text-muted-foreground">{t('sync.attention.made', { time: made })}</p>
      <p className="mt-1 text-sm text-destructive">{t('sync.attention.reason', { reason })}</p>
      {wo && (
        <p className="text-sm">
          {t('sync.attention.status_now', { status: statusLabel(wo.status, wo.hold_reason) })}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {isPhoto && entry.photo_file_id ? (
          <SavePhoto fileId={entry.photo_file_id} number={number ?? ''} />
        ) : (
          <Button
            variant="outline"
            className="h-11"
            aria-label={t('sync.attention.copy_for', { what })}
            onClick={() => void copy()}
          >
            {t('sync.attention.copy')}
          </Button>
        )}
        <Button
          variant="outline"
          className="h-11"
          aria-label={t('sync.attention.discard_for', { what })}
          onClick={() => setConfirming(true)}
        >
          {t('sync.attention.discard')}
        </Button>
        {wo && number && (
          <Link
            to={`/work-orders/${wo.id}`}
            className="inline-flex min-h-11 items-center px-2 underline underline-offset-4"
          >
            {t('sync.attention.open_wo', { number })}
          </Link>
        )}
      </div>
      {copied && (
        <p role="status" className="mt-2 text-sm">
          {copied === 'yes' ? t('sync.attention.copied') : t('sync.attention.copy_failed')}
        </p>
      )}
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent>
          <DialogTitle>{t('sync.attention.discard_title')}</DialogTitle>
          <DialogDescription>{t('sync.attention.discard_text', { what })}</DialogDescription>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirming(false)}>
              {t('common.cancel')}
            </Button>
            <Button variant="destructive" disabled={discarding} onClick={() => void discard()}>
              {t('sync.attention.discard')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </li>
  );
}

/** An object URL of a photo kept on the device, released when no longer shown. */
function usePhotoUrl(fileId: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    let cancelled = false;
    void getPhoto(fileId).then((blob) => {
      if (cancelled || !blob) return;
      made = URL.createObjectURL(blob);
      setUrl(made);
    });
    return () => {
      cancelled = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [fileId]);
  return url;
}

function LocalPhoto({ fileId, label }: { fileId: string; label: string }) {
  const url = usePhotoUrl(fileId);
  if (!url) return null;
  return <img src={url} alt={label} className="mt-2 size-32 rounded-md border object-cover" />;
}

function SavePhoto({ fileId, number }: { fileId: string; number: string }) {
  const url = usePhotoUrl(fileId);
  if (!url) return null;
  return (
    <a
      href={url}
      download={`${number || 'photo'}-${fileId.slice(-8)}.jpg`}
      aria-label={t('sync.attention.save_photo_for', { number })}
      className="inline-flex h-11 items-center rounded-md border bg-background px-4 text-sm font-medium shadow-xs hover:bg-accent"
    >
      {t('sync.attention.save_photo')}
    </a>
  );
}
