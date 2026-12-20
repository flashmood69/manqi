import type { RouteObject } from 'react-router';
import { AdminPage } from './admin/AdminPage.tsx';
import { ApiKeysPage } from './admin/ApiKeysPage.tsx';
import { AssetTypesPage } from './admin/AssetTypesPage.tsx';
import { AuditPage } from './admin/AuditPage.tsx';
import { LookupsPage } from './admin/LookupsPage.tsx';
import { PermissionsPage } from './admin/PermissionsPage.tsx';
import { RoutingPage } from './admin/RoutingPage.tsx';
import { SitesPage } from './admin/SitesPage.tsx';
import { SsoPage } from './admin/SsoPage.tsx';
import { SystemPage } from './admin/SystemPage.tsx';
import { UsersPage } from './admin/UsersPage.tsx';
import { ChangePasswordPage } from './ChangePasswordPage.tsx';
import { AppShell } from './components/AppShell.tsx';
import { AlertsPage } from './features/alerts/AlertsPage.tsx';
import { AssetDetailPage } from './features/assets/AssetDetailPage.tsx';
import { AssetsPage } from './features/assets/AssetsPage.tsx';
import { ScanPage } from './features/assets/ScanPage.tsx';
import { DashboardPage } from './features/dashboard/DashboardPage.tsx';
import { NotificationsPage } from './features/notifications/NotificationsPage.tsx';
import { LowStockPage } from './features/parts/LowStockPage.tsx';
import { PartDetailPage } from './features/parts/PartDetailPage.tsx';
import { PartsPage } from './features/parts/PartsPage.tsx';
import { PmPage } from './features/pm/PmPage.tsx';
import { PmTemplatesPage } from './features/pm/PmTemplatesPage.tsx';
import {
  PublicLabelPage,
  PublicRequestPage,
  PublicStatusPage,
} from './features/portal/PortalPages.tsx';
import { ReportsPage } from './features/reports/ReportsPage.tsx';
import { RequestDetailPage } from './features/requests/RequestDetailPage.tsx';
import { NewRequestPage, RequestsPage } from './features/requests/RequestsPage.tsx';
import { ScanQrPage } from './features/scan/ScanQrPage.tsx';
import { SyncPage } from './features/sync/SyncPage.tsx';
import { ExecutePage } from './features/technician/ExecutePage.tsx';
import { MyWorkPage } from './features/workorders/MyWorkPage.tsx';
import { WorkOrderDetailPage } from './features/workorders/WorkOrderDetailPage.tsx';
import { WorkOrdersPage } from './features/workorders/WorkOrdersPage.tsx';
import { LoginPage } from './LoginPage.tsx';
import { ALL_SECTIONS } from './navigation.ts';
import { Providers } from './Providers.tsx';
import { NotFoundPage, PlaceholderPage } from './pages.tsx';
import { SetupPage } from './SetupPage.tsx';
import { RequireSession } from './session.tsx';

/** Sections that have a real page; the others show a placeholder until their milestone. */
const PAGES: Record<string, RouteObject['element']> = {
  '/': <DashboardPage />,
  '/reports': <ReportsPage />,
  '/assets': <AssetsPage />,
  '/requests': <RequestsPage />,
  '/work-orders': <WorkOrdersPage />,
  '/my-work': <MyWorkPage />,
  '/scan': <ScanQrPage />,
  '/admin': <AdminPage />,
  '/pm': <PmPage />,
  '/parts': <PartsPage />,
  '/alerts': <AlertsPage />,
};

export const routes: RouteObject[] = [
  {
    element: <Providers />,
    children: [
      // First-run setup: no user and no navigation yet, so outside the app shell.
      { path: '/setup', element: <SetupPage /> },
      { path: '/login', element: <LoginPage /> },
      // Outside the shell: a user with a temporary password may do nothing else (B-21).
      { path: '/change-password', element: <ChangePasswordPage /> },
      // The request portal (B-27): public pages, no session needed.
      { path: '/request', element: <PublicRequestPage /> },
      { path: '/r/:token', element: <PublicStatusPage /> },
      {
        // Scanned labels: the app for signed-in users (B-29), the public form otherwise (B-28).
        path: '/a/:code',
        element: (
          <RequireSession signedOut={<PublicLabelPage />}>
            <AppShell />
          </RequireSession>
        ),
        children: [{ index: true, element: <ScanPage /> }],
      },
      {
        // Everything else needs a signed-in user.
        element: (
          <RequireSession>
            <AppShell />
          </RequireSession>
        ),
        children: [
          ...ALL_SECTIONS.map((section) => ({
            path: section.path,
            element: PAGES[section.path] ?? <PlaceholderPage section={section} />,
          })),
          { path: '/assets/:id', element: <AssetDetailPage /> },
          { path: '/work-orders/:id', element: <WorkOrderDetailPage /> },
          { path: '/my-work/:id', element: <ExecutePage /> },
          { path: '/pm/templates', element: <PmTemplatesPage /> },
          { path: '/parts/low-stock', element: <LowStockPage /> },
          { path: '/notifications', element: <NotificationsPage /> },
          { path: '/sync', element: <SyncPage /> },
          { path: '/parts/:id', element: <PartDetailPage /> },
          { path: '/requests/new', element: <NewRequestPage /> },
          { path: '/requests/:id', element: <RequestDetailPage /> },
          { path: '/admin/users', element: <UsersPage /> },
          { path: '/admin/sites', element: <SitesPage /> },
          { path: '/admin/lookups', element: <LookupsPage /> },
          { path: '/admin/asset-types', element: <AssetTypesPage /> },
          { path: '/admin/api-keys', element: <ApiKeysPage /> },
          { path: '/admin/routing', element: <RoutingPage /> },
          { path: '/admin/audit', element: <AuditPage /> },
          { path: '/admin/system', element: <SystemPage /> },
          { path: '/admin/permissions', element: <PermissionsPage /> },
          { path: '/admin/sso', element: <SsoPage /> },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
];
