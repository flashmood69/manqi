// Admin › API keys (ARCHITECTURE §9, DECISIONS A-23, B-25): create a key for chosen sites and
// show it once; revoke for good. Keys cannot be edited. Admin only; the server enforces it.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { can } from '../../shared/domain/permissions.ts';
import { t } from '../../shared/i18n/index.ts';
import { newId } from '../../shared/ids.ts';
import type { ApiKey, CreatedApiKey } from '../../shared/schemas/api-keys.ts';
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
import { api } from '../lib/api.ts';
import { useSession } from '../session.tsx';
import { saveErrorMessage } from './errors.ts';
import { ExportButtons } from './ImportExport.tsx';
import { IngestReportDialog } from './IngestReportDialog.tsx';

const KEYS_KEY = ['api-keys'] as const;

const formatTime = new Intl.DateTimeFormat('en', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZoneName: 'short',
});

function CreateDialog({
  sites,
  onCreated,
  onClose,
}: {
  sites: Site[];
  onCreated: (created: CreatedApiKey) => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [opId] = useState(newId);
  const [name, setName] = useState('');
  const [siteIds, setSiteIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      api<CreatedApiKey>('/api-keys', {
        method: 'POST',
        body: { op_id: opId, name, site_ids: siteIds },
      }),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: KEYS_KEY });
      onCreated(created);
    },
    onError: (err) => setError(saveErrorMessage(err, t('common.error.generic'))),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    save.mutate();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>{t('api_keys.new_title')}</DialogTitle>
        <DialogDescription className="sr-only">{t('admin.api_keys_body')}</DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-2">
            <Label htmlFor="key-name">{t('api_keys.name')}</Label>
            <Input
              id="key-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-describedby="key-name-hint"
              required
            />
            <p id="key-name-hint" className="text-sm text-muted-foreground">
              {t('api_keys.name_hint')}
            </p>
          </div>
          <fieldset className="grid gap-2" aria-describedby="key-sites-hint">
            <legend className="mb-2 text-sm font-medium">{t('api_keys.sites')}</legend>
            {sites.length === 0 && (
              <p className="text-sm text-muted-foreground">{t('users.no_sites')}</p>
            )}
            {sites.map((site) => (
              <label key={site.id} className="flex min-h-9 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4"
                  checked={siteIds.includes(site.id)}
                  onChange={(e) =>
                    setSiteIds(
                      e.target.checked
                        ? [...siteIds, site.id]
                        : siteIds.filter((id) => id !== site.id),
                    )
                  }
                />
                {site.code} · {site.name}
              </label>
            ))}
            <p id="key-sites-hint" className="text-sm text-muted-foreground">
              {t('api_keys.sites_hint')}
            </p>
          </fieldset>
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
              {save.isPending ? t('common.saving') : t('api_keys.add')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Shows the new key once. Closing the dialog forgets it. */
function SecretDialog({ created, onClose }: { created: CreatedApiKey; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const { api_key, secret } = created;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>{t('api_keys.created_title', { name: api_key.name })}</DialogTitle>
        {secret ? (
          <>
            <DialogDescription>{t('api_keys.created_body')}</DialogDescription>
            <output
              aria-label={t('api_keys.key')}
              className="block rounded-md border bg-muted p-3 font-mono text-sm break-all select-all"
            >
              {secret}
            </output>
            <p className="text-sm text-muted-foreground">
              {t('api_keys.mqtt_hint', { prefix: api_key.prefix })}
            </p>
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  void navigator.clipboard.writeText(secret).then(() => setCopied(true));
                }}
              >
                {copied ? t('api_keys.copied') : t('api_keys.copy')}
              </Button>
              <Button onClick={onClose}>{t('api_keys.done')}</Button>
            </div>
          </>
        ) : (
          <>
            <DialogDescription>{t('api_keys.retried')}</DialogDescription>
            <div className="flex justify-end">
              <Button onClick={onClose}>{t('api_keys.done')}</Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RevokeDialog({ apiKey, onClose }: { apiKey: ApiKey; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const revoke = useMutation({
    mutationFn: () => api<ApiKey>(`/api-keys/${apiKey.id}/revoke`, { method: 'POST' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: KEYS_KEY });
      onClose();
    },
    onError: (err) => setError(saveErrorMessage(err, t('common.error.generic'))),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>{t('api_keys.revoke_title', { name: apiKey.name })}</DialogTitle>
        <DialogDescription>{t('api_keys.revoke_body')}</DialogDescription>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="destructive" disabled={revoke.isPending} onClick={() => revoke.mutate()}>
            {t('api_keys.revoke')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ApiKeysPage() {
  const { user } = useSession();
  const allowed = can(user, 'api_keys.manage');
  const [showRevoked, setShowRevoked] = useState(false);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreatedApiKey | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const [reporting, setReporting] = useState<ApiKey | null>(null);

  const keys = useQuery({
    queryKey: [...KEYS_KEY, { showRevoked }],
    queryFn: () => api<ListResponse<ApiKey>>(`/api-keys?include_revoked=${showRevoked}`),
    enabled: allowed,
  });
  const sites = useQuery({
    queryKey: ['sites', { showArchived: true }],
    queryFn: () => api<ListResponse<Site>>('/sites?include_archived=true&limit=500'),
    enabled: allowed,
  });

  if (!allowed) return <p className="p-6">{t('admin.not_allowed')}</p>;

  const siteCode = new Map(sites.data?.items.map((s) => [s.id, s.code]));
  const activeSites = sites.data?.items.filter((s) => !s.archived_at) ?? [];

  return (
    <section className="mx-auto max-w-5xl p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">{t('api_keys.title')}</h1>
        <Button onClick={() => setCreating(true)}>{t('api_keys.add')}</Button>
      </div>
      <label className="mt-4 flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={showRevoked}
          onChange={(e) => setShowRevoked(e.target.checked)}
          className="size-4"
        />
        {t('api_keys.show_revoked')}
      </label>
      <div className="mt-4">
        <ExportButtons path={`/api-keys?include_revoked=${showRevoked}`} />
      </div>

      {keys.isPending && <p className="mt-6 text-muted-foreground">{t('common.loading')}</p>}
      {keys.isError && (
        <p role="alert" className="mt-6 text-destructive">
          {t('common.load_error')}
        </p>
      )}
      {keys.data && keys.data.items.length === 0 && (
        <p className="mt-6 text-muted-foreground">{t('api_keys.empty')}</p>
      )}
      {keys.data && keys.data.items.length > 0 && (
        <Table className="mt-6">
          <TableHeader>
            <TableRow>
              <TableHead>{t('api_keys.name')}</TableHead>
              <TableHead>{t('api_keys.key')}</TableHead>
              <TableHead>{t('api_keys.sites')}</TableHead>
              <TableHead>{t('api_keys.created')}</TableHead>
              <TableHead>{t('api_keys.last_used')}</TableHead>
              <TableHead>{t('api_keys.status')}</TableHead>
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {keys.data.items.map((key) => (
              <TableRow key={key.id}>
                <TableCell className="font-medium">{key.name}</TableCell>
                <TableCell className="font-mono text-xs">mq_{key.prefix}_…</TableCell>
                <TableCell>
                  {key.site_ids.map((id) => siteCode.get(id) ?? '?').join(', ')}
                </TableCell>
                <TableCell>
                  <time dateTime={key.created_at}>
                    {formatTime.format(new Date(key.created_at))}
                  </time>
                  <span className="block text-xs text-muted-foreground">
                    {t('api_keys.by', { name: key.created_by_name })}
                  </span>
                </TableCell>
                <TableCell>
                  {key.last_used_at ? (
                    <time dateTime={key.last_used_at}>
                      {formatTime.format(new Date(key.last_used_at))}
                    </time>
                  ) : (
                    t('api_keys.never')
                  )}
                </TableCell>
                <TableCell>
                  {key.revoked_at ? t('api_keys.revoked') : t('api_keys.active')}
                </TableCell>
                <TableCell className="flex justify-end gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setReporting(key)}
                    aria-label={`${t('ingest.report')} ${key.name}`}
                  >
                    {t('ingest.report')}
                  </Button>
                  {!key.revoked_at && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setRevoking(key)}
                      aria-label={`${t('api_keys.revoke')} ${key.name}`}
                    >
                      {t('api_keys.revoke')}
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {creating && (
        <CreateDialog
          sites={activeSites}
          onCreated={(result) => {
            setCreating(false);
            setCreated(result);
          }}
          onClose={() => setCreating(false)}
        />
      )}
      {created && <SecretDialog created={created} onClose={() => setCreated(null)} />}
      {revoking && <RevokeDialog apiKey={revoking} onClose={() => setRevoking(null)} />}
      {reporting && <IngestReportDialog apiKey={reporting} onClose={() => setReporting(null)} />}
    </section>
  );
}
