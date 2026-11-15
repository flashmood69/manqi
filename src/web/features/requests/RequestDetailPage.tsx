// /requests/:id: one request. Managers and Admins of its site review a new request here:
// change its category, convert it into a work order or reject it with a reason (B-02, B-30).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useState } from 'react';
import { Link, useParams } from 'react-router';
import { can } from '../../../shared/domain/permissions.ts';
import { t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import {
  REQUEST_DESCRIPTION_MAX,
  requestNumber,
  titleFromDescription,
  type WorkRequest,
} from '../../../shared/schemas/requests.ts';
import { WO_PRIORITIES, type WoPriority, woNumber } from '../../../shared/schemas/work-orders.ts';
import { saveErrorMessage } from '../../admin/errors.ts';
import { Button } from '../../components/ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog.tsx';
import { Input, Label } from '../../components/ui/input.tsx';
import { ApiError, api } from '../../lib/api.ts';
import { formatInstant } from '../../lib/format.ts';
import { useSession } from '../../session.tsx';
import { SELECT_CLASS, useSites } from '../assets/common.tsx';
import {
  categoryLabel,
  PRIORITY_LABEL,
  REQUESTS_KEY,
  RequestStatusBadge,
  useWorkCategories,
} from './common.tsx';

/** The message for a failed review action. */
function reviewError(err: unknown): string {
  if (err instanceof ApiError && err.code === 'REQUEST_DECIDED') return t('requests.error.decided');
  return saveErrorMessage(err, t('common.error.generic'));
}

export function RequestDetailPage() {
  const { id = '' } = useParams();
  const { user } = useSession();
  const queryClient = useQueryClient();
  const sites = useSites();
  const categories = useWorkCategories();
  const [dialog, setDialog] = useState<'convert' | 'reject' | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const detail = useQuery({
    queryKey: [...REQUESTS_KEY, id],
    queryFn: () => api<WorkRequest>(`/work-requests/${id}`),
    retry: false,
  });

  const recategorize = useMutation({
    mutationFn: (request: WorkRequest) =>
      api<WorkRequest>(`/work-requests/${request.id}`, {
        method: 'PATCH',
        body: { version: request.version, category_id: categoryId },
      }),
    onSuccess: () => {
      setCategoryId(null);
      void queryClient.invalidateQueries({ queryKey: REQUESTS_KEY });
    },
    onError: (err) => {
      setActionError(reviewError(err));
      void queryClient.invalidateQueries({ queryKey: REQUESTS_KEY });
    },
  });

  if (detail.isPending) return <p className="p-6 text-muted-foreground">{t('common.loading')}</p>;
  if (detail.isError) {
    const notFound = detail.error instanceof ApiError && detail.error.code === 'NOT_FOUND';
    return (
      <section className="mx-auto max-w-3xl p-6">
        <h1 className="text-2xl font-semibold">
          {notFound ? t('requests.not_found') : t('common.load_error')}
        </h1>
        <Button asChild variant="outline" className="mt-4">
          <Link to="/requests">{t('requests.back')}</Link>
        </Button>
      </section>
    );
  }

  const request = detail.data;
  const site = (sites.data?.items ?? []).find((s) => s.id === request.site_id);
  const timeZone = site?.time_zone ?? 'UTC';
  const mayReview = request.status === 'new' && can(user, 'requests.review', request);
  const activeCategories = (categories.data?.items ?? []).filter(
    (c) => c.archived_at === null || c.id === request.category_id,
  );
  const chosenCategory = categoryId ?? request.category_id ?? '';

  return (
    <section className="mx-auto max-w-3xl p-4 sm:p-6">
      <Link to="/requests" className="text-sm text-muted-foreground hover:underline">
        {t('requests.back')}
      </Link>
      <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">{requestNumber(request.number)}</h1>
          <p className="mt-1">
            <RequestStatusBadge status={request.status} />
          </p>
        </div>
        {mayReview && (
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setDialog('convert')}>{t('requests.convert')}</Button>
            <Button variant="outline" onClick={() => setDialog('reject')}>
              {t('requests.reject')}
            </Button>
          </div>
        )}
      </div>
      {actionError && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {actionError}
        </p>
      )}

      <p className="mt-6 whitespace-pre-wrap">{request.description}</p>

      <dl className="mt-6 grid gap-4 sm:grid-cols-2">
        <Detail label={t('requests.site')}>{site ? `${site.code} · ${site.name}` : ''}</Detail>
        <Detail label={t('requests.asset')}>
          {request.asset_code ? `${request.asset_code} · ${request.asset_name}` : '—'}
        </Detail>
        <Detail label={t('requests.requester')}>{request.requester_name}</Detail>
        {request.reporter_contact && (
          <Detail label={t('requests.contact')}>{request.reporter_contact}</Detail>
        )}
        <Detail label={t('requests.created')}>{formatInstant(request.created_at, timeZone)}</Detail>
        {!mayReview && (
          <Detail label={t('requests.category')}>
            {categoryLabel(categories.data?.items, request.category_id)}
          </Detail>
        )}
        {request.decided_at && (
          <Detail label={t('requests.decided')}>
            {formatInstant(request.decided_at, timeZone)}
          </Detail>
        )}
        {request.work_order_number !== null && (
          <Detail label={t('requests.work_order')}>
            {request.work_order_id && can(user, 'work_orders.view', request) ? (
              <Link
                to={`/work-orders/${request.work_order_id}`}
                className="underline-offset-4 hover:underline"
              >
                {woNumber(request.work_order_number)}
              </Link>
            ) : (
              woNumber(request.work_order_number)
            )}
          </Detail>
        )}
        {request.reject_reason && (
          <Detail label={t('requests.reject_reason')}>{request.reject_reason}</Detail>
        )}
      </dl>

      {mayReview && activeCategories.length > 0 && (
        <form
          className="mt-6 flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setActionError(null);
            recategorize.mutate(request);
          }}
        >
          <div className="grid gap-2">
            <Label htmlFor="request-recategorize">{t('requests.category')}</Label>
            <select
              id="request-recategorize"
              className={SELECT_CLASS}
              value={chosenCategory}
              onChange={(e) => setCategoryId(e.target.value)}
            >
              {request.category_id === null && <option value="">—</option>}
              {activeCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <Button
            type="submit"
            variant="outline"
            disabled={
              recategorize.isPending ||
              chosenCategory === '' ||
              chosenCategory === request.category_id
            }
          >
            {t('requests.change_category')}
          </Button>
        </form>
      )}

      {dialog === 'convert' && <ConvertDialog request={request} onClose={() => setDialog(null)} />}
      {dialog === 'reject' && <RejectDialog request={request} onClose={() => setDialog(null)} />}
    </section>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1">{children}</dd>
    </div>
  );
}

function ConvertDialog({ request, onClose }: { request: WorkRequest; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [opId] = useState(newId);
  const [title, setTitle] = useState(() => titleFromDescription(request.description));
  const [priority, setPriority] = useState<WoPriority>('medium');
  const [error, setError] = useState<string | null>(null);
  const convert = useMutation({
    mutationFn: () =>
      api(`/work-requests/${request.id}/convert`, {
        method: 'POST',
        body: { op_id: opId, title, priority },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: REQUESTS_KEY });
      onClose();
    },
    onError: (err) => {
      setError(reviewError(err));
      void queryClient.invalidateQueries({ queryKey: REQUESTS_KEY });
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    convert.mutate();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>
          {t('requests.convert_title', { number: requestNumber(request.number) })}
        </DialogTitle>
        <DialogDescription>{t('requests.convert_description')}</DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-2">
            <Label htmlFor="convert-title">{t('requests.wo_title')}</Label>
            <Input
              id="convert-title"
              value={title}
              maxLength={200}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="convert-priority">{t('requests.priority')}</Label>
            <select
              id="convert-priority"
              className={SELECT_CLASS}
              value={priority}
              onChange={(e) => setPriority(e.target.value as WoPriority)}
            >
              {WO_PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {t(PRIORITY_LABEL[p])}
                </option>
              ))}
            </select>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={convert.isPending || title.trim() === ''}>
              {convert.isPending ? t('common.saving') : t('requests.convert')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RejectDialog({ request, onClose }: { request: WorkRequest; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const reject = useMutation({
    mutationFn: () =>
      api(`/work-requests/${request.id}/reject`, { method: 'POST', body: { reason } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: REQUESTS_KEY });
      onClose();
    },
    onError: (err) => {
      setError(reviewError(err));
      void queryClient.invalidateQueries({ queryKey: REQUESTS_KEY });
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    reject.mutate();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>
          {t('requests.reject_title', { number: requestNumber(request.number) })}
        </DialogTitle>
        <DialogDescription>{t('requests.reject_description')}</DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-2">
            <Label htmlFor="reject-reason">{t('requests.reason')}</Label>
            <textarea
              id="reject-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={REQUEST_DESCRIPTION_MAX}
              rows={3}
              className="rounded-md border bg-background px-3 py-2 text-base md:text-sm"
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={reject.isPending || reason.trim() === ''}
            >
              {reject.isPending ? t('common.saving') : t('requests.reject')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
