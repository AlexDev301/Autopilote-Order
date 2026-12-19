import { Center, Loader } from '@mantine/core';
import type { ReactNode } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';

import type { UserRole } from '@/api/types';
import { ForbiddenPage } from '@/pages/ForbiddenPage';

import { useAuth } from './auth-context';

export function FullscreenLoader() {
  return (
    <Center h="100dvh">
      <Loader type="dots" size="lg" />
    </Center>
  );
}

/** Пропускает только вошедших; остальных - на /login с возвратом туда, откуда пришли */
export function RequireAuth() {
  const { status } = useAuth();
  const location = useLocation();

  if (status === 'loading') return <FullscreenLoader />;
  if (status === 'guest') {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }
  return <Outlet />;
}

/** Страница только для указанных ролей; остальным - «Нет доступа» (не редирект: так понятнее) */
export function RequireRole({ roles, children }: { roles: UserRole[]; children: ReactNode }) {
  const { hasRole } = useAuth();
  return hasRole(...roles) ? children : <ForbiddenPage />;
}

/** Страница входа: вошедшего сразу отправляем внутрь */
export function GuestOnly({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <FullscreenLoader />;
  if (status === 'authenticated') {
    const from = (location.state as { from?: string } | null)?.from;
    return <Navigate to={from && from !== '/login' ? from : '/'} replace />;
  }
  return children;
}
