import { localStorageColorSchemeManager, MantineProvider, useComputedColorScheme } from '@mantine/core';
import { DatesProvider } from '@mantine/dates';
import { Notifications } from '@mantine/notifications';
import { QueryClientProvider } from '@tanstack/react-query';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';
import { useEffect } from 'react';
import { RouterProvider } from 'react-router';

import { AuthProvider } from '@/features/auth/AuthProvider';
import { theme } from '@/theme/theme';

import { queryClient } from './query-client';
import { router } from './router';

const colorSchemeManager = localStorageColorSchemeManager({ key: 'ao-color-scheme' });

/**
 * Порядок провайдеров:
 * Mantine (тема) → React Query (кэш) → Auth (нужен queryClient для очистки при выходе) → Router.
 * ModalsProvider - внутри роутера (см. router.tsx): содержимое модалок может использовать
 * useNavigate, useAuth и React Query.
 */
function ThemeIcon() {
  const scheme = useComputedColorScheme('light');
  useEffect(() => {
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (icon) icon.href = '/ao-' + scheme + '.svg';
  }, [scheme]);
  return null;
}

export function App() {
  return (
    <MantineProvider theme={theme} defaultColorScheme="auto" colorSchemeManager={colorSchemeManager}>
      <ThemeIcon />
      <DatesProvider settings={{ locale: 'ru', firstDayOfWeek: 1 }}>
        <QueryClientProvider client={queryClient}>
          <Notifications position="top-right" limit={4} />
          <AuthProvider>
            <RouterProvider router={router} />
          </AuthProvider>
          {import.meta.env.DEV && <ReactQueryDevtools buttonPosition="bottom-left" />}
        </QueryClientProvider>
      </DatesProvider>
    </MantineProvider>
  );
}
