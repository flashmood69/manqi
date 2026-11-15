// Admin › Lookups: one tab per category; create, edit label and order, archive and restore
// (Admin and Manager; the server enforces it). Codes are fixed after creation (B-23).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { can } from '../../shared/domain/permissions.ts';
import { type MessageKey, t } from '../../shared/i18n/index.ts';
import { newId } from '../../shared/ids.ts';
import type { ListResponse } from '../../shared/schemas/common.ts';
import {
  LOOKUP_CATEGORIES,
  type Lookup,
  type LookupCategory,
} from '../../shared/schemas/lookups.ts';
import { Button } from '../components/ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog.tsx';
import { Input, Label } from '../components/ui/input.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table.tsx';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs.tsx';
import { ApiError, api } from '../lib/api.ts';
import { useSession } from '../session.tsx';
import { saveErrorMessage } from './errors.ts';
import { ExportButtons } from './ImportExport.tsx';

const LOOKUPS_KEY = ['lookups'] as const;

const CATEGORY_LABEL: Record<LookupCategory, MessageKey> = {
  criticality: 'lookups.category.criticality',
  failure_problem: 'lookups.category.failure_problem',
  failure_cause: 'lookups.category.failure_cause',
  failure_remedy: 'lookups.category.failure_remedy',
  labor_category: 'lookups.category.labor_category',
  unit: 'lookups.category.unit',
  work_category: 'lookups.category.work_category',
};

function LookupDialog({
  category,
  lookup,
  nextSortOrder,
  onClose,
}: {
  category: LookupCategory;
  lookup: Lookup | null;
  nextSortOrder: number;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [opId] = useState(newId);
  const [form, setForm] = useState({
    code: lookup?.code ?? '',
    label: lookup?.label ?? '',
    sort_order: String(lookup?.sort_order ?? nextSortOrder),
  });
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const sortOrder = Number(form.sort_order);
      return lookup
        ? api<Lookup>(`/lookups/${lookup.id}`, {
            method: 'PATCH',
            body: { version: lookup.version, label: form.label, sort_order: sortOrder },
          })
        : api<Lookup>('/lookups', {
            method: 'POST',
            body: {
              op_id: opId,
              category,
              code: form.code,
              label: form.label,
              sort_order: sortOrder,
            },
          });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: LOOKUPS_KEY });
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        void queryClient.invalidateQueries({ queryKey: LOOKUPS_KEY });
      }
      setError(saveErrorMessage(err, t('lookups.code_taken')));
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    save.mutate();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>
          {lookup
            ? t('lookups.edit_title', { code: lookup.code })
            : t('lookups.new_title', { category: t(CATEGORY_LABEL[category]) })}
        </DialogTitle>
        <DialogDescription className="sr-only">{t('admin.lookups_body')}</DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-2">
            <Label htmlFor="lookup-code">{t('lookups.code')}</Label>
            <Input
              id="lookup-code"
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
              readOnly={lookup !== null}
              autoComplete="off"
              className="uppercase read-only:bg-muted"
              aria-describedby="lookup-code-hint"
              required
            />
            <p id="lookup-code-hint" className="text-sm text-muted-foreground">
              {lookup ? t('lookups.code_fixed') : t('lookups.code_hint')}
            </p>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="lookup-label">{t('lookups.label')}</Label>
            <Input
              id="lookup-label"
              value={form.label}
              onChange={(e) => setForm({ ...form, label: e.target.value })}
              required
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="lookup-sort">{t('lookups.sort_order')}</Label>
            <Input
              id="lookup-sort"
              type="number"
              min={0}
              step={1}
              inputMode="numeric"
              value={form.sort_order}
              onChange={(e) => setForm({ ...form, sort_order: e.target.value })}
              aria-describedby="lookup-sort-hint"
            />
            <p id="lookup-sort-hint" className="text-sm text-muted-foreground">
              {t('lookups.sort_order_hint')}
            </p>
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
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? t('common.saving') : t('common.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function CategoryList({
  category,
  showArchived,
}: {
  category: LookupCategory;
  showArchived: boolean;
}) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<Lookup | null | undefined>(undefined);
  const [actionError, setActionError] = useState<string | null>(null);

  const lookups = useQuery({
    queryKey: [...LOOKUPS_KEY, { category, showArchived }],
    queryFn: () =>
      api<ListResponse<Lookup>>(
        `/lookups?category=${category}&include_archived=${showArchived}&limit=1000`,
      ),
  });

  const archive = useMutation({
    mutationFn: ({ lookup, archived }: { lookup: Lookup; archived: boolean }) =>
      api<Lookup>(`/lookups/${lookup.id}/${archived ? 'archive' : 'restore'}`, { method: 'POST' }),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: LOOKUPS_KEY });
    },
    onError: (err) => setActionError(saveErrorMessage(err, t('common.error.generic'))),
  });

  const items = lookups.data?.items ?? [];
  const nextSortOrder = items.reduce((max, l) => Math.max(max, l.sort_order + 1), 0);

  return (
    <div className="mt-4">
      <Button onClick={() => setEditing(null)}>{t('lookups.add')}</Button>
      {actionError && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {actionError}
        </p>
      )}
      {lookups.isPending && <p className="mt-4 text-muted-foreground">{t('common.loading')}</p>}
      {lookups.isError && (
        <p role="alert" className="mt-4 text-destructive">
          {t('common.load_error')}
        </p>
      )}
      {lookups.data && items.length === 0 && (
        <p className="mt-4 text-muted-foreground">{t('lookups.empty')}</p>
      )}
      {items.length > 0 && (
        <Table className="mt-4">
          <TableHeader>
            <TableRow>
              <TableHead>{t('lookups.code')}</TableHead>
              <TableHead>{t('lookups.label')}</TableHead>
              <TableHead>{t('lookups.sort_order')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((lookup) => (
              <TableRow key={lookup.id}>
                <TableCell className="font-medium">{lookup.code}</TableCell>
                <TableCell>{lookup.label}</TableCell>
                <TableCell>{lookup.sort_order}</TableCell>
                <TableCell>
                  {lookup.archived_at ? t('common.archived') : t('common.active')}
                </TableCell>
                <TableCell className="space-x-2 text-right whitespace-nowrap">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setEditing(lookup)}
                    aria-label={`${t('common.edit')} ${lookup.code}`}
                  >
                    {t('common.edit')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={archive.isPending}
                    onClick={() => archive.mutate({ lookup, archived: !lookup.archived_at })}
                    aria-label={`${lookup.archived_at ? t('common.restore') : t('common.archive')} ${lookup.code}`}
                  >
                    {lookup.archived_at ? t('common.restore') : t('common.archive')}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {editing !== undefined && (
        <LookupDialog
          category={category}
          lookup={editing}
          nextSortOrder={nextSortOrder}
          onClose={() => setEditing(undefined)}
        />
      )}
    </div>
  );
}

export function LookupsPage() {
  const { user } = useSession();
  const [category, setCategory] = useState<LookupCategory>('criticality');
  const [showArchived, setShowArchived] = useState(false);

  if (!can(user, 'lookups.manage')) {
    return <p className="p-6">{t('admin.not_allowed')}</p>;
  }

  return (
    <section className="mx-auto max-w-4xl p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">{t('lookups.title')}</h1>
        <ExportButtons path={`/lookups?category=${category}&include_archived=${showArchived}`} />
      </div>
      <label className="mt-4 flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={showArchived}
          onChange={(e) => setShowArchived(e.target.checked)}
          className="size-4"
        />
        {t('common.show_archived')}
      </label>
      <Tabs
        value={category}
        onValueChange={(value) => setCategory(value as LookupCategory)}
        className="mt-4"
      >
        <TabsList>
          {LOOKUP_CATEGORIES.map((c) => (
            <TabsTrigger key={c} value={c}>
              {t(CATEGORY_LABEL[c])}
            </TabsTrigger>
          ))}
        </TabsList>
        {LOOKUP_CATEGORIES.map((c) => (
          <TabsContent key={c} value={c}>
            {c === category && <CategoryList category={c} showArchived={showArchived} />}
          </TabsContent>
        ))}
      </Tabs>
    </section>
  );
}
