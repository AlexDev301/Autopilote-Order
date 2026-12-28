import { ModalsProvider } from '@mantine/modals';
import { lazy } from 'react';
import { createBrowserRouter, Outlet } from 'react-router';

import { AppLayout } from '@/components/layout/AppLayout';
import { GuestOnly, RequireAuth, RequireRole } from '@/features/auth/guards';
import { LoginPage } from '@/features/auth/LoginPage';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { RouteErrorPage } from '@/pages/RouteErrorPage';

// Страницы - отдельными чанками: первая загрузка быстрее, код страницы грузится при переходе
const DashboardPage = lazy(() => import('@/features/dashboard/DashboardPage'));
const OrdersPage = lazy(() => import('@/features/orders/OrdersPage'));
const OrderPage = lazy(() => import('@/features/orders/OrderPage'));
const SuppliersPage = lazy(() => import('@/features/suppliers/SuppliersPage'));
const SupplierTemplatePage = lazy(() => import('@/features/suppliers/template/SupplierTemplatePage'));
const TicketsPage = lazy(() => import('@/features/tickets/TicketsPage'));
const FilesPage = lazy(() => import('@/features/files/FilesPage'));
const CrmPage = lazy(() => import('@/features/crm/CrmPage'));
const BlackboxPage = lazy(() => import('@/features/blackbox/BlackboxPage'));
const SettingsPage = lazy(() => import('@/features/settings/SettingsPage'));
const MarketplaceTemplatePage = lazy(() => import('@/features/marketplaces/MarketplaceTemplatePage'));
const MarketplacesPage = lazy(() => import('@/features/marketplaces/MarketplacesPage'));
const RunnersPage = lazy(() => import('@/features/runners/RunnersPage'));
const ApiKeysPage = lazy(() => import('@/features/api-keys/ApiKeysPage'));
const UsersPage = lazy(() => import('@/features/users/UsersPage'));
const AccountPage = lazy(() => import('@/features/account/AccountPage'));
const DocsPage = lazy(() => import('@/features/docs/DocsPage'));
const AnalyticsPage = lazy(() => import('@/features/analytics/AnalyticsPage'));

/** Корневой элемент: модалки рендерятся внутри роутера и AuthProvider */
function Root() {
  return (
    <ModalsProvider labels={{ confirm: 'Подтвердить', cancel: 'Отмена' }}>
      <Outlet />
    </ModalsProvider>
  );
}

export const router = createBrowserRouter([
  {
    element: <Root />,
    errorElement: <RouteErrorPage />,
    children: [
      {
        path: '/login',
        element: (
          <GuestOnly>
            <LoginPage />
          </GuestOnly>
        ),
        errorElement: <RouteErrorPage />
      },
      {
        element: <RequireAuth />,
        errorElement: <RouteErrorPage />,
        children: [
          {
            element: <AppLayout />,
            children: [
              { index: true, element: <DashboardPage /> },
              { path: 'orders', element: <OrdersPage /> },
              { path: 'orders/:id', element: <OrderPage /> },
              { path: 'analytics', element: <AnalyticsPage /> },
              { path: 'suppliers', element: <SuppliersPage /> },
              { path: 'suppliers/:id/template', element: <SupplierTemplatePage /> },
              { path: 'tickets', element: <TicketsPage /> },
              { path: 'files', element: <FilesPage /> },
              { path: 'crm', element: <CrmPage /> },
              { path: 'blackbox', element: <BlackboxPage /> },
              { path: 'settings', element: <SettingsPage /> },
              {
                path: 'marketplaces',
                element: (
                  <RequireRole roles={['ADMIN']}>
                    <MarketplacesPage />
                  </RequireRole>
                )
              },
              {
                path: 'marketplaces/:id/template',
                element: (
                  <RequireRole roles={['ADMIN']}>
                    <MarketplaceTemplatePage />
                  </RequireRole>
                )
              },
              {
                path: 'runners',
                element: (
                  <RequireRole roles={['ADMIN']}>
                    <RunnersPage />
                  </RequireRole>
                )
              },
              {
                path: 'api-keys',
                element: (
                  <RequireRole roles={['ADMIN']}>
                    <ApiKeysPage />
                  </RequireRole>
                )
              },
              {
                path: 'users',
                element: (
                  <RequireRole roles={['ADMIN']}>
                    <UsersPage />
                  </RequireRole>
                )
              },
              { path: 'account', element: <AccountPage /> },
              { path: 'docs', element: <DocsPage /> },
              { path: '*', element: <NotFoundPage /> }
            ]
          }
        ]
      }
    ]
  }
]);
