// Admin › Asset types: create, edit (name, custom fields, default work category), archive and
// restore (Admin and Manager; the server enforces it). The code, and the key and type of a
// saved field, are fixed (DECISIONS B-31, B-32).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { FIELD_TYPES, type FieldDef, type FieldType } from '../../shared/domain/custom-fields.ts';
import { can } from '../../shared/domain/permissions.ts';
import { type MessageKey, t } from '../../shared/i18n/index.ts';
import { newId } from '../../shared/ids.ts';
import type { AssetType } from '../../shared/schemas/asset-types.ts';
import type { ListResponse } from '../../shared/schemas/common.ts';
import type { Lookup } from '../../shared/schemas/lookups.ts';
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
import { ApiError, api } from '../lib/api.ts';
import { useSession } from '../session.tsx';
import { saveErrorMessage } from './errors.ts';
import { ExportButtons } from './ImportExport.tsx';

const ASSET_TYPES_KEY = ['asset-types'] as const;

const TYPE_LABEL: Record<FieldType, MessageKey> = {
  text: 'asset_types.field_type.text',
  number: 'asset_types.field_type.number',
  date: 'asset_types.field_type.date',
  select: 'asset_types.field_type.select',
};

const SELECT_CLASS =
  'h-11 w-full rounded-md border bg-background px-3 text-base disabled:bg-muted md:text-sm';

/** One field being edited; `saved` fields keep their key and type (B-32). */
type FieldRow = {
  uid: string;
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  options: string;
  saved: boolean;
};

function toRow(def: FieldDef): FieldRow {
  return {
    uid: newId(),
    key: def.key,
    label: def.label,
    type: def.type,
    required: def.required,
    options: (def.options ?? []).join('\n'),
    saved: true,
  };
}

function toDef(row: FieldRow): FieldDef {
  const def: FieldDef = {
    key: row.key.trim(),
    label: row.label,
    type: row.type,
    required: row.required,
  };
  if (row.type === 'select') {
    def.options = row.options
      .split('\n')
      .map((o) => o.trim())
      .filter((o) => o !== '');
  }
  return def;
}

/** Work categories: all of them for labels, active ones (plus the current) for choosing. */
function useWorkCategories() {
  return useQuery({
    queryKey: ['lookups', { category: 'work_category', showArchived: true }],
    queryFn: () =>
      api<ListResponse<Lookup>>('/lookups?category=work_category&include_archived=true&limit=1000'),
  });
}

function saveError(err: unknown): string {
  if (err instanceof ApiError && err.code === 'FIELD_IN_USE') {
    const fields = (err.details.fields as string[] | undefined) ?? [];
    const options = (err.details.options as { key: string; option: string }[] | undefined) ?? [];
    const items = [...fields, ...options.map((o) => `${o.key}: ${o.option}`)].join(', ');
    return t('asset_types.field_in_use', { items });
  }
  return saveErrorMessage(err, t('asset_types.code_taken'));
}

function FieldEditor({
  row,
  index,
  count,
  onChange,
  onMove,
  onRemove,
}: {
  row: FieldRow;
  index: number;
  count: number;
  onChange: (row: FieldRow) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
}) {
  const id = `field-${row.uid}`;
  return (
    <fieldset className="grid gap-3 rounded-md border p-3 sm:grid-cols-2">
      <legend className="px-1 text-sm font-medium">
        {t('asset_types.field_n', { n: index + 1 })}
      </legend>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-key`}>{t('asset_types.field_key')}</Label>
        <Input
          id={`${id}-key`}
          value={row.key}
          onChange={(e) => onChange({ ...row, key: e.target.value })}
          readOnly={row.saved}
          autoComplete="off"
          className="read-only:bg-muted"
          required
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-label`}>{t('asset_types.field_label')}</Label>
        <Input
          id={`${id}-label`}
          value={row.label}
          onChange={(e) => onChange({ ...row, label: e.target.value })}
          required
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-type`}>{t('asset_types.field_type')}</Label>
        <select
          id={`${id}-type`}
          value={row.type}
          onChange={(e) => onChange({ ...row, type: e.target.value as FieldType })}
          disabled={row.saved}
          className={SELECT_CLASS}
        >
          {FIELD_TYPES.map((type) => (
            <option key={type} value={type}>
              {t(TYPE_LABEL[type])}
            </option>
          ))}
        </select>
      </div>
      <label className="flex min-h-11 items-center gap-2 self-end text-sm">
        <input
          type="checkbox"
          checked={row.required}
          onChange={(e) => onChange({ ...row, required: e.target.checked })}
          className="size-4"
        />
        {t('asset_types.field_required')}
      </label>
      {row.type === 'select' && (
        <div className="grid gap-2 sm:col-span-2">
          <Label htmlFor={`${id}-options`}>{t('asset_types.field_options')}</Label>
          <textarea
            id={`${id}-options`}
            value={row.options}
            onChange={(e) => onChange({ ...row, options: e.target.value })}
            rows={4}
            className="rounded-md border bg-background px-3 py-2 text-base md:text-sm"
          />
        </div>
      )}
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={index === 0}
          onClick={() => onMove(index - 1)}
        >
          {t('asset_types.move_up')}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={index === count - 1}
          onClick={() => onMove(index + 1)}
        >
          {t('asset_types.move_down')}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={onRemove}>
          {t('asset_types.remove_field')}
        </Button>
      </div>
    </fieldset>
  );
}

function AssetTypeDialog({
  assetType,
  categories,
  onClose,
}: {
  assetType: AssetType | null;
  categories: Lookup[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [opId] = useState(newId);
  const [form, setForm] = useState({
    code: assetType?.code ?? '',
    name: assetType?.name ?? '',
    default_work_category_id: assetType?.default_work_category_id ?? '',
  });
  const [rows, setRows] = useState<FieldRow[]>(() => (assetType?.field_defs ?? []).map(toRow));
  const [error, setError] = useState<string | null>(null);

  const choices = categories.filter(
    (c) => c.archived_at === null || c.id === assetType?.default_work_category_id,
  );

  const save = useMutation({
    mutationFn: () => {
      const fields = {
        name: form.name,
        field_defs: rows.map(toDef),
        default_work_category_id: form.default_work_category_id || null,
      };
      return assetType
        ? api<AssetType>(`/asset-types/${assetType.id}`, {
            method: 'PATCH',
            body: { version: assetType.version, ...fields },
          })
        : api<AssetType>('/asset-types', {
            method: 'POST',
            body: { op_id: opId, code: form.code, ...fields },
          });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ASSET_TYPES_KEY });
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        void queryClient.invalidateQueries({ queryKey: ASSET_TYPES_KEY });
      }
      setError(saveError(err));
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    save.mutate();
  }

  function move(from: number, to: number) {
    const next = [...rows];
    const [row] = next.splice(from, 1);
    if (row) next.splice(to, 0, row);
    setRows(next);
  }

  function addField() {
    setRows([
      ...rows,
      {
        uid: newId(),
        key: '',
        label: '',
        type: 'text',
        required: false,
        options: '',
        saved: false,
      },
    ]);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogTitle>
          {assetType
            ? t('asset_types.edit_title', { code: assetType.code })
            : t('asset_types.new_title')}
        </DialogTitle>
        <DialogDescription className="sr-only">{t('admin.asset_types_body')}</DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-2">
            <Label htmlFor="asset-type-code">{t('asset_types.code')}</Label>
            <Input
              id="asset-type-code"
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
              readOnly={assetType !== null}
              autoComplete="off"
              className="uppercase read-only:bg-muted"
              aria-describedby="asset-type-code-hint"
              required
            />
            <p id="asset-type-code-hint" className="text-sm text-muted-foreground">
              {assetType ? t('asset_types.code_fixed') : t('lookups.code_hint')}
            </p>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="asset-type-name">{t('asset_types.name')}</Label>
            <Input
              id="asset-type-name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="asset-type-category">{t('asset_types.default_work_category')}</Label>
            <select
              id="asset-type-category"
              value={form.default_work_category_id}
              onChange={(e) => setForm({ ...form, default_work_category_id: e.target.value })}
              aria-describedby="asset-type-category-hint"
              className={SELECT_CLASS}
            >
              <option value="">{t('asset_types.no_category')}</option>
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.archived_at ? t('asset_types.archived_choice', { label: c.label }) : c.label}
                </option>
              ))}
            </select>
            <p id="asset-type-category-hint" className="text-sm text-muted-foreground">
              {t('asset_types.default_work_category_hint')}
            </p>
          </div>
          <div className="grid gap-3">
            <h2 className="text-base font-semibold">{t('asset_types.fields')}</h2>
            <p className="text-sm text-muted-foreground">{t('asset_types.fields_hint')}</p>
            {rows.map((row, index) => (
              <FieldEditor
                key={row.uid}
                row={row}
                index={index}
                count={rows.length}
                onChange={(next) => setRows(rows.map((r) => (r.uid === row.uid ? next : r)))}
                onMove={(to) => move(index, to)}
                onRemove={() => setRows(rows.filter((r) => r.uid !== row.uid))}
              />
            ))}
            <div>
              <Button type="button" variant="outline" onClick={addField}>
                {t('asset_types.add_field')}
              </Button>
            </div>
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

function AssetTypeList({ showArchived }: { showArchived: boolean }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<AssetType | null | undefined>(undefined);
  const [actionError, setActionError] = useState<string | null>(null);

  const types = useQuery({
    queryKey: [...ASSET_TYPES_KEY, { showArchived }],
    queryFn: () =>
      api<ListResponse<AssetType>>(`/asset-types?include_archived=${showArchived}&limit=1000`),
  });
  const categories = useWorkCategories();
  const categoryLabel = new Map((categories.data?.items ?? []).map((c) => [c.id, c.label]));

  const archive = useMutation({
    mutationFn: ({ type, archived }: { type: AssetType; archived: boolean }) =>
      api<AssetType>(`/asset-types/${type.id}/${archived ? 'archive' : 'restore'}`, {
        method: 'POST',
      }),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ASSET_TYPES_KEY });
    },
    onError: (err) => setActionError(saveErrorMessage(err, t('common.error.generic'))),
  });

  const items = types.data?.items ?? [];

  return (
    <div className="mt-4">
      <Button onClick={() => setEditing(null)}>{t('asset_types.add')}</Button>
      {actionError && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {actionError}
        </p>
      )}
      {types.isPending && <p className="mt-4 text-muted-foreground">{t('common.loading')}</p>}
      {types.isError && (
        <p role="alert" className="mt-4 text-destructive">
          {t('common.load_error')}
        </p>
      )}
      {types.data && items.length === 0 && (
        <p className="mt-4 text-muted-foreground">{t('asset_types.empty')}</p>
      )}
      {items.length > 0 && (
        <Table className="mt-4">
          <TableHeader>
            <TableRow>
              <TableHead>{t('asset_types.code')}</TableHead>
              <TableHead>{t('asset_types.name')}</TableHead>
              <TableHead>{t('asset_types.fields')}</TableHead>
              <TableHead>{t('asset_types.default_work_category')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((type) => (
              <TableRow key={type.id}>
                <TableCell className="font-medium">{type.code}</TableCell>
                <TableCell>{type.name}</TableCell>
                <TableCell>{type.field_defs.length}</TableCell>
                <TableCell>
                  {type.default_work_category_id
                    ? (categoryLabel.get(type.default_work_category_id) ?? '')
                    : '—'}
                </TableCell>
                <TableCell>
                  {type.archived_at ? t('common.archived') : t('common.active')}
                </TableCell>
                <TableCell className="space-x-2 text-right whitespace-nowrap">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setEditing(type)}
                    aria-label={`${t('common.edit')} ${type.code}`}
                  >
                    {t('common.edit')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={archive.isPending}
                    onClick={() => archive.mutate({ type, archived: !type.archived_at })}
                    aria-label={`${type.archived_at ? t('common.restore') : t('common.archive')} ${type.code}`}
                  >
                    {type.archived_at ? t('common.restore') : t('common.archive')}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {editing !== undefined && (
        <AssetTypeDialog
          assetType={editing}
          categories={categories.data?.items ?? []}
          onClose={() => setEditing(undefined)}
        />
      )}
    </div>
  );
}

export function AssetTypesPage() {
  const { user } = useSession();
  const [showArchived, setShowArchived] = useState(false);

  if (!can(user, 'asset_types.manage')) {
    return <p className="p-6">{t('admin.not_allowed')}</p>;
  }

  return (
    <section className="mx-auto max-w-4xl p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">{t('asset_types.title')}</h1>
        <ExportButtons path={`/asset-types?include_archived=${showArchived}`} />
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
      <AssetTypeList showArchived={showArchived} />
    </section>
  );
}
