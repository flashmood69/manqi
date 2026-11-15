// Admin › Sites: list, create, edit, archive and restore (Admin only; the server enforces it).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { can } from '../../shared/domain/permissions.ts';
import { t } from '../../shared/i18n/index.ts';
import { newId } from '../../shared/ids.ts';
import type { ListResponse } from '../../shared/schemas/common.ts';
import type { Site } from '../../shared/schemas/sites.ts';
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
import { ExportButtons, ImportDialog } from './ImportExport.tsx';

const SITES_KEY = ['sites'] as const;
/** Every zone the browser knows, for the time-zone suggestions. */
const TIME_ZONES = ['UTC', ...Intl.supportedValuesOf('timeZone')];

function SiteDialog({ site, onClose }: { site: Site | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  // One op_id per opened form: a retried save is the same operation.
  const [opId] = useState(newId);
  const [form, setForm] = useState({
    code: site?.code ?? '',
    name: site?.name ?? '',
    time_zone: site?.time_zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  // Request portal (B-05, B-28, B-45): sent only when changed; the PIN only when typed.
  const [portal, setPortal] = useState({
    enabled: site?.is_portal_enabled ?? false,
    withoutQr: site?.is_portal_without_qr ?? false,
  });
  const [pin, setPin] = useState('');
  const [removePin, setRemovePin] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function portalChanges(current: Site) {
    return {
      ...(portal.enabled !== current.is_portal_enabled
        ? { is_portal_enabled: portal.enabled }
        : {}),
      ...(portal.withoutQr !== current.is_portal_without_qr
        ? { is_portal_without_qr: portal.withoutQr }
        : {}),
      ...(pin !== '' ? { portal_pin: pin } : removePin ? { portal_pin: null } : {}),
    };
  }

  const save = useMutation({
    mutationFn: () =>
      site
        ? api<Site>(`/sites/${site.id}`, {
            method: 'PATCH',
            body: { version: site.version, ...form, ...portalChanges(site) },
          })
        : api<Site>('/sites', { method: 'POST', body: { op_id: opId, ...form } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: SITES_KEY });
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        void queryClient.invalidateQueries({ queryKey: SITES_KEY });
      }
      setError(saveErrorMessage(err, t('sites.code_taken')));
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
          {site ? t('sites.edit_title', { code: site.code }) : t('sites.new_title')}
        </DialogTitle>
        <DialogDescription className="sr-only">{t('admin.sites_body')}</DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-2">
            <Label htmlFor="site-code">{t('sites.code')}</Label>
            <Input
              id="site-code"
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
              autoComplete="off"
              className="uppercase"
              aria-describedby="site-code-hint"
              required
            />
            <p id="site-code-hint" className="text-sm text-muted-foreground">
              {t('sites.code_hint')}
            </p>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="site-name">{t('sites.name')}</Label>
            <Input
              id="site-name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="site-tz">{t('sites.time_zone')}</Label>
            <Input
              id="site-tz"
              list="site-tz-options"
              value={form.time_zone}
              onChange={(e) => setForm({ ...form, time_zone: e.target.value })}
              autoComplete="off"
              aria-describedby="site-tz-hint"
              required
            />
            <datalist id="site-tz-options">
              {TIME_ZONES.map((zone) => (
                <option key={zone} value={zone} />
              ))}
            </datalist>
            <p id="site-tz-hint" className="text-sm text-muted-foreground">
              {t('sites.time_zone_hint')}
            </p>
          </div>
          {site && (
            <fieldset className="grid gap-2 rounded-lg border p-3">
              <legend className="px-1 text-sm font-medium">{t('sites.portal')}</legend>
              <p className="text-sm text-muted-foreground">{t('sites.portal_hint')}</p>
              <label className="flex min-h-11 items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  className="size-4"
                  checked={portal.enabled}
                  onChange={(e) => setPortal({ ...portal, enabled: e.target.checked })}
                />
                {t('sites.portal_enabled')}
              </label>
              <label className="flex min-h-11 items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  className="size-4"
                  checked={portal.withoutQr}
                  disabled={!portal.enabled}
                  onChange={(e) => setPortal({ ...portal, withoutQr: e.target.checked })}
                />
                {t('sites.portal_without_qr')}
              </label>
              <div className="grid gap-2">
                <Label htmlFor="site-pin">
                  {site.has_portal_pin ? t('sites.portal_pin_new') : t('sites.portal_pin')}
                </Label>
                <Input
                  id="site-pin"
                  inputMode="numeric"
                  autoComplete="off"
                  value={pin}
                  maxLength={8}
                  disabled={removePin}
                  onChange={(e) => setPin(e.target.value)}
                  aria-describedby="site-pin-hint"
                />
                <p id="site-pin-hint" className="text-sm text-muted-foreground">
                  {site.has_portal_pin ? t('sites.portal_pin_set') : t('sites.portal_pin_hint')}
                </p>
                {site.has_portal_pin && (
                  <label className="flex min-h-11 items-center gap-3 text-sm">
                    <input
                      type="checkbox"
                      className="size-4"
                      checked={removePin}
                      onChange={(e) => {
                        setRemovePin(e.target.checked);
                        setPin('');
                      }}
                    />
                    {t('sites.portal_pin_remove')}
                  </label>
                )}
              </div>
            </fieldset>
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
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? t('common.saving') : t('common.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function SitesPage() {
  const { user } = useSession();
  const queryClient = useQueryClient();
  const [showArchived, setShowArchived] = useState(false);
  // undefined: no dialog; null: new site; a site: edit it.
  const [editing, setEditing] = useState<Site | null | undefined>(undefined);
  const [importing, setImporting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const sites = useQuery({
    queryKey: [...SITES_KEY, { showArchived }],
    queryFn: () => api<ListResponse<Site>>(`/sites?include_archived=${showArchived}&limit=500`),
    enabled: can(user, 'sites.manage'),
  });

  const archive = useMutation({
    mutationFn: ({ site, archived }: { site: Site; archived: boolean }) =>
      api<Site>(`/sites/${site.id}/${archived ? 'archive' : 'restore'}`, { method: 'POST' }),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: SITES_KEY });
    },
    onError: (err) => setActionError(saveErrorMessage(err, t('common.error.generic'))),
  });

  if (!can(user, 'sites.manage')) {
    return <p className="p-6">{t('admin.not_allowed')}</p>;
  }

  return (
    <section className="mx-auto max-w-4xl p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">{t('sites.title')}</h1>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setImporting(true)}>
            {t('import.button')}
          </Button>
          <Button onClick={() => setEditing(null)}>{t('sites.add')}</Button>
        </div>
      </div>
      <div className="mt-4">
        <ExportButtons path={`/sites?include_archived=${showArchived}`} />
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
      {actionError && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {actionError}
        </p>
      )}

      {sites.isPending && <p className="mt-6 text-muted-foreground">{t('common.loading')}</p>}
      {sites.isError && (
        <p role="alert" className="mt-6 text-destructive">
          {t('common.load_error')}
        </p>
      )}
      {sites.data && sites.data.items.length === 0 && (
        <p className="mt-6 text-muted-foreground">{t('sites.empty')}</p>
      )}
      {sites.data && sites.data.items.length > 0 && (
        <Table className="mt-6">
          <TableHeader>
            <TableRow>
              <TableHead>{t('sites.code')}</TableHead>
              <TableHead>{t('sites.name')}</TableHead>
              <TableHead>{t('sites.time_zone')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sites.data.items.map((site) => (
              <TableRow key={site.id}>
                <TableCell className="font-medium">{site.code}</TableCell>
                <TableCell>{site.name}</TableCell>
                <TableCell>{site.time_zone}</TableCell>
                <TableCell>
                  {site.archived_at ? t('common.archived') : t('common.active')}
                </TableCell>
                <TableCell className="space-x-2 text-right whitespace-nowrap">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setEditing(site)}
                    aria-label={`${t('common.edit')} ${site.code}`}
                  >
                    {t('common.edit')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={archive.isPending}
                    onClick={() => archive.mutate({ site, archived: !site.archived_at })}
                    aria-label={`${site.archived_at ? t('common.restore') : t('common.archive')} ${site.code}`}
                  >
                    {site.archived_at ? t('common.restore') : t('common.archive')}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {editing !== undefined && <SiteDialog site={editing} onClose={() => setEditing(undefined)} />}
      {importing && (
        <ImportDialog
          what={t('import.what_sites')}
          columns={t('import.sites_columns')}
          endpoint="/sites/import"
          templatePath="/sites?include_archived=true"
          onImported={() => void queryClient.invalidateQueries({ queryKey: SITES_KEY })}
          onClose={() => setImporting(false)}
        />
      )}
    </section>
  );
}
