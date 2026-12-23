// Create or edit an asset (Admins and Managers of its site; the server enforces it). The parent
// is chosen by searching the asset's site; custom field inputs follow the chosen type (B-32).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { canBeChildOf } from '../../../shared/domain/assets.ts';
import type { FieldDef } from '../../../shared/domain/custom-fields.ts';
import { can } from '../../../shared/domain/permissions.ts';
import { t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import {
  ASSET_KINDS,
  type Asset,
  type AssetDetail,
  type AssetKind,
  type AssetListItem,
  type AssetRef,
} from '../../../shared/schemas/assets.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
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
import { parseDecimal } from '../../lib/format.ts';
import { useSession } from '../../session.tsx';
import {
  ASSETS_KEY,
  KIND_LABEL,
  SELECT_CLASS,
  useAssetTypes,
  useCriticalities,
  useSites,
} from './common.tsx';

/** What a new asset starts with, e.g. "Add child" on a detail page. */
export type AssetFormDefaults = { site_id?: string; parent?: AssetRef & { kind: AssetKind } };

type FieldErrors = Record<string, string>;

/** Server validation issues by field; `custom_fields.<key>` stays as it is. */
function fieldErrors(err: unknown): FieldErrors {
  if (!(err instanceof ApiError)) return {};
  if (err.code === 'CODE_TAKEN') return { code: t('assets.code_taken') };
  if (err.code !== 'VALIDATION_FAILED') return {};
  const issues = (err.details.issues as { path: string; message: string }[] | undefined) ?? [];
  const errors: FieldErrors = {};
  for (const issue of issues) {
    const key = issue.path.startsWith('custom_fields.') ? issue.path : issue.path.split('.')[0];
    if (key !== undefined && errors[key] === undefined) errors[key] = issue.message;
  }
  return errors;
}

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  if (!message) return null;
  return (
    <p id={id} className="text-sm text-destructive">
      {message}
    </p>
  );
}

/** A sensible first kind below a parent: equipment in a location, components in equipment. */
function defaultKind(parentKind: AssetKind | null): AssetKind {
  if (parentKind === null) return 'location';
  return parentKind === 'location' ? 'equipment' : 'component';
}

/** Input values are strings; numbers and empty values are converted when saving. */
function customPayload(defs: FieldDef[], values: Record<string, string>) {
  const out: Record<string, unknown> = {};
  for (const def of defs) {
    const raw = (values[def.key] ?? '').trim();
    if (raw === '') out[def.key] = null;
    else out[def.key] = def.type === 'number' ? parseDecimal(raw) : raw;
  }
  return out;
}

function ParentPicker({
  siteId,
  kind,
  excludeId,
  value,
  error,
  onChange,
}: {
  siteId: string;
  kind: AssetKind;
  excludeId: string | null;
  value: AssetRef | null;
  error: string | undefined;
  onChange: (parent: AssetRef | null) => void;
}) {
  const [term, setTerm] = useState('');
  const search = useQuery({
    queryKey: [...ASSETS_KEY, 'parent-search', { siteId, term }],
    queryFn: () =>
      api<ListResponse<AssetListItem>>(
        `/assets?site_id=${siteId}&q=${encodeURIComponent(term)}&limit=20`,
      ),
    enabled: siteId !== '' && term.trim() !== '',
  });
  // Only parents this kind may sit under; the server also refuses descendants (cycles).
  const results = (search.data?.items ?? []).filter(
    (a) => a.id !== excludeId && canBeChildOf(kind, a.kind),
  );

  return (
    <div className="grid gap-2">
      <Label htmlFor="asset-parent-search">{t('assets.parent')}</Label>
      <div className="flex min-h-11 flex-wrap items-center gap-2 text-sm">
        <span>{value ? `${value.code} · ${value.name}` : t('assets.parent_none')}</span>
        {value && (
          <Button type="button" variant="outline" size="sm" onClick={() => onChange(null)}>
            {t('assets.parent_clear')}
          </Button>
        )}
      </div>
      <Input
        id="asset-parent-search"
        type="search"
        value={term}
        onChange={(e) => setTerm(e.target.value)}
        placeholder={t('assets.parent_search')}
        disabled={siteId === ''}
        autoComplete="off"
        aria-describedby="asset-parent-hint asset-parent-error"
        aria-invalid={error ? true : undefined}
      />
      <p id="asset-parent-hint" className="text-sm text-muted-foreground">
        {t(
          canBeChildOf(kind, null) ? 'assets.parent_hint_optional' : 'assets.parent_hint_required',
        )}
      </p>
      <FieldError id="asset-parent-error" message={error} />
      {term.trim() !== '' && search.data && (
        <ul aria-label={t('assets.parent_results')} className="grid gap-1">
          {results.length === 0 && (
            <li className="text-sm text-muted-foreground">{t('assets.parent_no_results')}</li>
          )}
          {results.map((a) => (
            <li key={a.id}>
              <Button
                type="button"
                variant="ghost"
                className="h-11 w-full justify-start"
                onClick={() => {
                  onChange({ id: a.id, code: a.code, name: a.name });
                  setTerm('');
                }}
              >
                {a.code} · {a.name}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CustomFieldInput({
  def,
  value,
  error,
  onChange,
}: {
  def: FieldDef;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}) {
  const id = `cf-${def.key}`;
  const errorId = `${id}-error`;
  const common = {
    id,
    value,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': errorId,
    required: def.required,
  };
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>
        {def.label}
        {def.required && <span aria-hidden="true"> *</span>}
      </Label>
      {def.type === 'select' ? (
        <select {...common} onChange={(e) => onChange(e.target.value)} className={SELECT_CLASS}>
          <option value="">{t('assets.no_value')}</option>
          {(def.options ?? []).map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      ) : (
        <Input
          {...common}
          type={def.type === 'number' ? 'number' : def.type === 'date' ? 'date' : 'text'}
          step={def.type === 'number' ? 'any' : undefined}
          inputMode={def.type === 'number' ? 'decimal' : undefined}
          onChange={(e) => onChange(e.target.value)}
          className="h-11"
        />
      )}
      <FieldError id={errorId} message={error} />
    </div>
  );
}

export function AssetFormDialog({
  asset,
  defaults = {},
  onClose,
  onSaved,
}: {
  /** The asset to edit, or null to create one. */
  asset: AssetDetail | null;
  defaults?: AssetFormDefaults;
  onClose: () => void;
  onSaved?: (asset: Asset) => void;
}) {
  const { user } = useSession();
  const queryClient = useQueryClient();
  const sites = useSites();
  const types = useAssetTypes();
  const criticalities = useCriticalities();
  const [opId] = useState(newId);

  const manageableSites = (sites.data?.items ?? []).filter(
    (s) => s.archived_at === null && can(user, 'assets.manage', { site_id: s.id }),
  );
  const [form, setForm] = useState({
    site_id: asset?.site_id ?? defaults.site_id ?? '',
    kind: asset?.kind ?? defaultKind(defaults.parent?.kind ?? null),
    code: asset?.code ?? '',
    name: asset?.name ?? '',
    type_id: asset?.type_id ?? '',
    criticality_id: asset?.criticality_id ?? '',
  });
  const [parent, setParent] = useState<AssetRef | null>(
    asset ? (asset.ancestors.at(-1) ?? null) : (defaults.parent ?? null),
  );
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(asset?.custom_fields ?? {}).map(([k, v]) => [k, String(v)])),
  );
  const [errors, setErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);

  // The first manageable site, once the list has loaded.
  const siteId = form.site_id || (asset === null ? (manageableSites[0]?.id ?? '') : '');
  const typeChoices = (types.data?.items ?? []).filter(
    (ty) => ty.archived_at === null || ty.id === asset?.type_id,
  );
  const criticalityChoices = (criticalities.data?.items ?? []).filter(
    (c) => c.archived_at === null || c.id === asset?.criticality_id,
  );
  const defs = (types.data?.items ?? []).find((ty) => ty.id === form.type_id)?.field_defs ?? [];

  const save = useMutation({
    mutationFn: () => {
      const fields = {
        kind: form.kind,
        code: form.code,
        name: form.name,
        parent_id: parent?.id ?? null,
        type_id: form.type_id || null,
        criticality_id: form.criticality_id || null,
        custom_fields: customPayload(defs, values),
      };
      return asset
        ? api<Asset>(`/assets/${asset.id}`, {
            method: 'PATCH',
            body: { version: asset.version, ...fields },
          })
        : api<Asset>('/assets', {
            method: 'POST',
            body: { op_id: opId, site_id: siteId, ...fields },
          });
    },
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: ASSETS_KEY });
      onClose();
      onSaved?.(saved);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        void queryClient.invalidateQueries({ queryKey: ASSETS_KEY });
      }
      setErrors(fieldErrors(err));
      setError(saveErrorMessage(err, t('assets.code_taken')));
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setErrors({});
    save.mutate();
  }

  function describedBy(field: string, hint?: string) {
    return [hint, errors[field] ? `asset-${field}-error` : undefined].filter(Boolean).join(' ');
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogTitle>
          {asset ? t('assets.edit_title', { code: asset.code }) : t('assets.new_title')}
        </DialogTitle>
        <DialogDescription className="sr-only">{t('assets.form_description')}</DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          {asset === null && (
            <div className="grid gap-2">
              <Label htmlFor="asset-site">{t('assets.site')}</Label>
              <select
                id="asset-site"
                value={siteId}
                onChange={(e) => {
                  setForm({ ...form, site_id: e.target.value });
                  setParent(null);
                }}
                className={SELECT_CLASS}
                aria-describedby={describedBy('site_id')}
              >
                {manageableSites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} · {s.name}
                  </option>
                ))}
              </select>
              <FieldError id="asset-site_id-error" message={errors.site_id} />
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="asset-kind">{t('assets.kind')}</Label>
              <select
                id="asset-kind"
                value={form.kind}
                onChange={(e) => setForm({ ...form, kind: e.target.value as AssetKind })}
                className={SELECT_CLASS}
                aria-describedby={describedBy('kind')}
              >
                {ASSET_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {t(KIND_LABEL[kind])}
                  </option>
                ))}
              </select>
              <FieldError id="asset-kind-error" message={errors.kind} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="asset-code">{t('assets.code')}</Label>
              <Input
                id="asset-code"
                value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value })}
                autoComplete="off"
                className="h-11 uppercase"
                aria-invalid={errors.code ? true : undefined}
                aria-describedby={describedBy('code', 'asset-code-hint')}
                required
              />
              <p id="asset-code-hint" className="text-sm text-muted-foreground">
                {asset ? t('assets.code_relabel_hint') : t('assets.code_hint')}
              </p>
              <FieldError id="asset-code-error" message={errors.code} />
            </div>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="asset-name">{t('assets.name')}</Label>
            <Input
              id="asset-name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="h-11"
              aria-invalid={errors.name ? true : undefined}
              aria-describedby={describedBy('name')}
              required
            />
            <FieldError id="asset-name-error" message={errors.name} />
          </div>
          <ParentPicker
            siteId={siteId}
            kind={form.kind}
            excludeId={asset?.id ?? null}
            value={parent}
            error={errors.parent_id}
            onChange={setParent}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="asset-type">{t('assets.type')}</Label>
              <select
                id="asset-type"
                value={form.type_id}
                onChange={(e) => setForm({ ...form, type_id: e.target.value })}
                className={SELECT_CLASS}
                aria-describedby={describedBy('type_id')}
              >
                <option value="">{t('assets.no_type')}</option>
                {typeChoices.map((ty) => (
                  <option key={ty.id} value={ty.id}>
                    {ty.archived_at
                      ? t('asset_types.archived_choice', { label: ty.name })
                      : ty.name}
                  </option>
                ))}
              </select>
              <FieldError id="asset-type_id-error" message={errors.type_id} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="asset-criticality">{t('assets.criticality')}</Label>
              <select
                id="asset-criticality"
                value={form.criticality_id}
                onChange={(e) => setForm({ ...form, criticality_id: e.target.value })}
                className={SELECT_CLASS}
                aria-describedby={describedBy('criticality_id')}
              >
                <option value="">{t('assets.no_value')}</option>
                {criticalityChoices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.archived_at ? t('asset_types.archived_choice', { label: c.label }) : c.label}
                  </option>
                ))}
              </select>
              <FieldError id="asset-criticality_id-error" message={errors.criticality_id} />
            </div>
          </div>
          {defs.length > 0 && (
            <fieldset className="grid gap-4 rounded-md border p-3 sm:grid-cols-2">
              <legend className="px-1 text-sm font-medium">{t('assets.custom_fields')}</legend>
              {defs.map((def) => (
                <CustomFieldInput
                  key={def.key}
                  def={def}
                  value={values[def.key] ?? ''}
                  error={errors[`custom_fields.${def.key}`]}
                  onChange={(v) => setValues({ ...values, [def.key]: v })}
                />
              ))}
            </fieldset>
          )}
          {errors.custom_fields && (
            <p className="text-sm text-destructive">{t('assets.custom_fields_mismatch')}</p>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={save.isPending || siteId === ''}>
              {save.isPending ? t('common.saving') : t('common.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
