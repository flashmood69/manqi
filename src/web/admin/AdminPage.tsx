// Admin hub: the administration areas the signed-in user may manage (PRD §13).

import { Link } from 'react-router';
import type { Action } from '../../shared/domain/permissions.ts';
import { can } from '../../shared/domain/permissions.ts';
import { type MessageKey, t } from '../../shared/i18n/index.ts';
import { useSession } from '../session.tsx';

type Area = { path: string; title: MessageKey; body: MessageKey; action: Action };

export const ADMIN_AREAS: Area[] = [
  { path: '/admin/users', title: 'users.title', body: 'admin.users_body', action: 'users.manage' },
  { path: '/admin/sites', title: 'sites.title', body: 'admin.sites_body', action: 'sites.manage' },
  {
    path: '/admin/lookups',
    title: 'lookups.title',
    body: 'admin.lookups_body',
    action: 'lookups.manage',
  },
  {
    path: '/admin/asset-types',
    title: 'asset_types.title',
    body: 'admin.asset_types_body',
    action: 'asset_types.manage',
  },
  {
    path: '/admin/api-keys',
    title: 'api_keys.title',
    body: 'admin.api_keys_body',
    action: 'api_keys.manage',
  },
  {
    path: '/admin/routing',
    title: 'routing.title',
    body: 'admin.routing_body',
    action: 'requests.routing',
  },
  { path: '/admin/audit', title: 'audit.title', body: 'admin.audit_body', action: 'audit.view' },
  {
    path: '/admin/system',
    title: 'system.title',
    body: 'admin.system_body',
    action: 'settings.manage',
  },
  {
    path: '/admin/permissions',
    title: 'permissions.title',
    body: 'admin.permissions_body',
    action: 'settings.manage',
  },
  { path: '/admin/sso', title: 'sso.title', body: 'admin.sso_body', action: 'settings.manage' },
];

export function AdminPage() {
  const { user } = useSession();
  const areas = ADMIN_AREAS.filter((area) => can(user, area.action));
  return (
    <section className="mx-auto max-w-3xl p-6">
      <h1 className="text-2xl font-semibold">{t('admin.title')}</h1>
      {areas.length === 0 ? (
        <p className="mt-4">{t('admin.not_allowed')}</p>
      ) : (
        <ul className="mt-6 grid gap-3 sm:grid-cols-2">
          {areas.map((area) => (
            <li key={area.path}>
              <Link
                to={area.path}
                className="block min-h-11 rounded-lg border p-4 hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                <span className="font-medium">{t(area.title)}</span>
                <span className="mt-1 block text-sm text-muted-foreground">{t(area.body)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
