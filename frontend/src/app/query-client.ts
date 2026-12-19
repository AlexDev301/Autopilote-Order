import { MutationCache, QueryClient } from '@tanstack/react-query';

import { getHttpStatus } from '@/lib/errors';
import { notify } from '@/lib/notify';

declare module '@tanstack/react-query' {
  interface Register {
    /**
     * meta мутации:
     * - successMessage - показать уведомление об успехе;
     * - silentError - ошибку покажет сам компонент (например, в форме), глобальное уведомление не нужно.
     */
    mutationMeta: { successMessage?: string; silentError?: boolean };
  }
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: true,
      // Повторять имеет смысл только сетевые сбои и 5xx; 4xx от повтора не исправится
      retry: (failureCount, error) => {
        const status = getHttpStatus(error);
        if (status !== undefined && status < 500) return false;
        return failureCount < 2;
      }
    },
    mutations: { retry: false }
  },
  // Уведомления об успехе/ошибке мутаций - в одном месте, а не в каждом onSuccess/onError
  mutationCache: new MutationCache({
    onSuccess: (_data, _vars, _ctx, mutation) => {
      const msg = mutation.meta?.successMessage;
      if (msg) notify.success(msg);
    },
    onError: (error, _vars, _ctx, mutation) => {
      if (!mutation.meta?.silentError) notify.error(error);
    }
  })
});
