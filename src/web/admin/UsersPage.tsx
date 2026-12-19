// Admin › Users: list with search and filters; create (temporary password, B-21), edit role and
// sites, disable/enable, set a temporary password. Admin only; the server enforces it.

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { can, ROLES, type UserRole } from '../../shared/domain/permissions.ts';
import { type MessageKey, t } from '../../shared/i18n/index.ts';
import { newId } from '../../shared/ids.ts';
import { generatePassword } from '../../shared/password.ts';
import type { ListResponse } from '../../shared/schemas/common.ts';
import type { Site } from '../../shared/schemas/sites.ts';
import type { User } from '../../shared/schemas/users.ts';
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

const USERS_KEY = ['users'] as const;

export const ROLE_LABEL: Record<UserRole, MessageKey> = {
  admin: 'users.role.admin',
  manager: 'users.role.manager',
  technician: 'users.role.technician',
  requester: 'users.role.requester',
};

const SELECT =
  'h-9 rounded-md border border-input bg-transparent px-3 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm';

/** Messages for the users screen's own error codes, then the common ones. */
function userErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'EMAIL_TAKEN') return t('users.error.email_taken');
    if (err.code === 'CANNOT_CHANGE_SELF') return t('users.error.self');
    if (err.code === 'LAST_ADMIN') return t('users.error.last_admin');
  }
  return saveErrorMessage(err, t('common.error.generic'));
}

function useActiveSites() {
  return useQuery({
    queryKey: ['sites', { showArchived: false }],
    queryFn: () => api<ListResponse<Site>>('/sites?include_archived=false&limit=500'),
  });
}

function PasswordField({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{t('users.temporary_password')}</Label>
      <div className="flex gap-2">
        <Input
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
          aria-describedby={`${id}-hint`}
          required
        />
        <Button type="button" variant="outline" onClick={() => onChange(generatePassword())}>
          {t('users.generate')}
        </Button>
      </div>
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">
        {t('users.temporary_password_hint')}
      </p>
    </div>
  );
}

function UserDialog({ user, onClose }: { user: User | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const sites = useActiveSites();
  const [opId] = useState(newId);
  const [form, setForm] = useState({
    email: user?.email ?? '',
    name: user?.name ?? '',
    role: user?.role ?? ('technician' as UserRole),
    site_ids: user?.site_ids ?? [],
    temporary_password: '',
  });
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const site_ids = form.role === 'admin' ? [] : form.site_ids;
      return user
        ? api<User>(`/users/${user.id}`, {
            method: 'PATCH',
            body: {
              version: user.version,
              email: form.email,
              name: form.name,
              role: form.role,
              site_ids,
            },
          })
        : api<User>('/users', { method: 'POST', body: { op_id: opId, ...form, site_ids } });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: USERS_KEY });
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        void queryClient.invalidateQueries({ queryKey: USERS_KEY });
      }
      setError(userErrorMessage(err));
    },
  });

  function toggleSite(siteId: string, checked: boolean) {
    setForm({
      ...form,
      site_ids: checked ? [...form.site_ids, siteId] : form.site_ids.filter((id) => id !== siteId),
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    save.mutate();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>
          {user ? t('users.edit_title', { name: user.name }) : t('users.new_title')}
        </DialogTitle>
        <DialogDescription className="sr-only">{t('admin.users_body')}</DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-2">
            <Label htmlFor="user-name">{t('users.name')}</Label>
            <Input
              id="user-name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="user-email">{t('users.email')}</Label>
            <Input
              id="user-email"
              type="email"
              autoComplete="off"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              required
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="user-role">{t('users.role')}</Label>
            <select
              id="user-role"
              className={SELECT}
              value={form.role}
              onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })}
            >
              {ROLES.map((role) => (
                <option key={role} value={role}>
                  {t(ROLE_LABEL[role])}
                </option>
              ))}
            </select>
          </div>
          <fieldset className="grid gap-2">
            <legend className="mb-2 text-sm font-medium">{t('users.sites')}</legend>
            {form.role === 'admin' ? (
              <p className="text-sm text-muted-foreground">{t('users.sites_admin')}</p>
            ) : sites.data && sites.data.items.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('users.no_sites')}</p>
            ) : (
              sites.data?.items.map((site) => (
                <label key={site.id} className="flex min-h-9 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={form.site_ids.includes(site.id)}
                    onChange={(e) => toggleSite(site.id, e.target.checked)}
                  />
                  {site.code} · {site.name}
                </label>
              ))
            )}
          </fieldset>
          {!user && (
            <PasswordField
              id="user-password"
              value={form.temporary_password}
              onChange={(value) => setForm({ ...form, temporary_password: value })}
            />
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

function PasswordDialog({ user, onClose }: { user: User; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      api<User>(`/users/${user.id}/temporary-password`, { method: 'POST', body: { password } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: USERS_KEY });
      onClose();
    },
    onError: (err) => setError(userErrorMessage(err)),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>{t('users.set_password_title', { name: user.name })}</DialogTitle>
        <DialogDescription>{t('users.set_password_body')}</DialogDescription>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            save.mutate();
          }}
          noValidate
        >
          <PasswordField id="reset-password" value={password} onChange={setPassword} />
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

export function UsersPage() {
  const { user: me } = useSession();
  const queryClient = useQueryClient();
  const sites = useActiveSites();
  const [filters, setFilters] = useState({ q: '', role: '', status: 'active' });
  const [editing, setEditing] = useState<User | null | undefined>(undefined);
  const [importing, setImporting] = useState(false);
  const [resetting, setResetting] = useState<User | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionDone, setActionDone] = useState<string | null>(null);
  const allowed = can(me, 'users.manage');

  const params = new URLSearchParams({ status: filters.status, limit: '500' });
  if (filters.q.trim()) params.set('q', filters.q.trim());
  if (filters.role) params.set('role', filters.role);
  // The export takes the same filters, without paging.
  const exportParams = new URLSearchParams(params);
  exportParams.delete('limit');
  const users = useQuery({
    queryKey: [...USERS_KEY, filters],
    queryFn: () => api<ListResponse<User>>(`/users?${params}`),
    enabled: allowed,
    placeholderData: keepPreviousData,
  });

  const toggle = useMutation({
    mutationFn: ({ user, disabled }: { user: User; disabled: boolean }) =>
      api<User>(`/users/${user.id}/${disabled ? 'disable' : 'enable'}`, { method: 'POST' }),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: USERS_KEY });
    },
    onError: (err) => setActionError(userErrorMessage(err)),
  });

  // Unbinds the user's single sign-on identity (DECISIONS B-103 point 6).
  const unlink = useMutation({
    mutationFn: (user: User) => api<User>(`/users/${user.id}/sso-unlink`, { method: 'POST' }),
    onSuccess: () => {
      setActionError(null);
      setActionDone(t('users.sso_unlinked'));
      void queryClient.invalidateQueries({ queryKey: USERS_KEY });
    },
    onError: (err) => {
      setActionDone(null);
      setActionError(userErrorMessage(err));
    },
  });

  if (!allowed) return <p className="p-6">{t('admin.not_allowed')}</p>;

  const siteCode = new Map(sites.data?.items.map((s) => [s.id, s.code]));

  return (
    <section className="mx-auto max-w-5xl p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">{t('users.title')}</h1>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setImporting(true)}>
            {t('import.button')}
          </Button>
          <Button onClick={() => setEditing(null)}>{t('users.add')}</Button>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <div className="grid min-w-56 flex-1 gap-2">
          <Label htmlFor="users-search">{t('users.search')}</Label>
          <Input
            id="users-search"
            type="search"
            value={filters.q}
            onChange={(e) => setFilters({ ...filters, q: e.target.value })}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="users-role">{t('users.role')}</Label>
          <select
            id="users-role"
            className={SELECT}
            value={filters.role}
            onChange={(e) => setFilters({ ...filters, role: e.target.value })}
          >
            <option value="">{t('users.all_roles')}</option>
            {ROLES.map((role) => (
              <option key={role} value={role}>
                {t(ROLE_LABEL[role])}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="users-status">{t('users.status')}</Label>
          <select
            id="users-status"
            className={SELECT}
            value={filters.status}
            onChange={(e) => setFilters({ ...filters, status: e.target.value })}
          >
            <option value="active">{t('users.status.active')}</option>
            <option value="disabled">{t('users.status.disabled')}</option>
            <option value="all">{t('users.status.all')}</option>
          </select>
        </div>
      </div>
      <div className="mt-4">
        <ExportButtons path={`/users?${exportParams}`} />
      </div>
      {actionError && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {actionError}
        </p>
      )}
      {actionDone && (
        <p role="status" className="mt-4 text-sm">
          {actionDone}
        </p>
      )}
      {users.isPending && <p className="mt-6 text-muted-foreground">{t('common.loading')}</p>}
      {users.isError && (
        <p role="alert" className="mt-6 text-destructive">
          {t('common.load_error')}
        </p>
      )}
      {users.data && users.data.items.length === 0 && (
        <p className="mt-6 text-muted-foreground">{t('users.empty')}</p>
      )}
      {users.data && users.data.items.length > 0 && (
        <Table className="mt-6">
          <TableHeader>
            <TableRow>
              <TableHead>{t('users.name')}</TableHead>
              <TableHead>{t('users.role')}</TableHead>
              <TableHead>{t('users.sites')}</TableHead>
              <TableHead>{t('users.status')}</TableHead>
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {users.data.items.map((user) => (
              <TableRow key={user.id}>
                <TableCell>
                  <span className="block font-medium">{user.name}</span>
                  <span className="block text-muted-foreground">{user.email}</span>
                </TableCell>
                <TableCell>{t(ROLE_LABEL[user.role])}</TableCell>
                <TableCell>
                  {user.role === 'admin'
                    ? '—'
                    : user.site_ids.map((id) => siteCode.get(id) ?? '?').join(', ')}
                </TableCell>
                <TableCell>
                  {user.disabled_at ? t('users.status.disabled') : t('users.status.active')}
                  {user.is_password_temporary && (
                    <span className="block text-xs text-muted-foreground">
                      {t('users.temporary')}
                    </span>
                  )}
                  {user.sso_linked && (
                    <span className="block text-xs text-muted-foreground">
                      {t('users.sso_linked')}
                    </span>
                  )}
                </TableCell>
                <TableCell className="space-x-2 text-right whitespace-nowrap">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setEditing(user)}
                    aria-label={`${t('common.edit')} ${user.name}`}
                  >
                    {t('common.edit')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setResetting(user)}
                    aria-label={`${t('users.set_password')} ${user.name}`}
                  >
                    {t('users.set_password')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={toggle.isPending || user.id === me.id}
                    onClick={() => toggle.mutate({ user, disabled: !user.disabled_at })}
                    aria-label={`${user.disabled_at ? t('users.enable') : t('users.disable')} ${user.name}`}
                  >
                    {user.disabled_at ? t('users.enable') : t('users.disable')}
                  </Button>
                  {user.sso_linked && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={unlink.isPending}
                      onClick={() => unlink.mutate(user)}
                      aria-label={`${t('users.sso_unlink')} ${user.name}`}
                    >
                      {t('users.sso_unlink')}
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {editing !== undefined && <UserDialog user={editing} onClose={() => setEditing(undefined)} />}
      {resetting && <PasswordDialog user={resetting} onClose={() => setResetting(null)} />}
      {importing && (
        <ImportDialog
          what={t('import.what_users')}
          columns={t('import.users_columns')}
          endpoint="/users/import"
          templatePath="/users?status=all"
          onImported={() => void queryClient.invalidateQueries({ queryKey: USERS_KEY })}
          onClose={() => setImporting(false)}
        />
      )}
    </section>
  );
}
