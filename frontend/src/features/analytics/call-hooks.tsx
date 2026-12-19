import { modals } from '@mantine/modals';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { qk } from '@/api/query-keys';
import { ordersApi } from '@/api/services';
import { CALL_STATUSES, type CallDto, type CallStatus } from '@/api/types';

import { CallForm } from './CallForm';
import { CALL_STATUS } from '@/lib/labels';

/** Сменить статус звонка / заметку. Обновляет и аналитику, и карточку задания */
export function useSetCall() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, dto }: { id: number; dto: CallDto }) => ordersApi.setCall(id, dto),
    onSuccess: (_d, { id }) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: qk.analytics.all }),
        queryClient.invalidateQueries({ queryKey: qk.orders.detail(id) }),
        queryClient.invalidateQueries({ queryKey: ['orders', 'list'] })
      ]),
    meta: { successMessage: 'Обзвон обновлён' }
  });
}

export const callStatusOptions = CALL_STATUSES.map(s => ({ value: s, label: CALL_STATUS[s].label }));

/** Окно: статус звонка + заметка (что сказал покупатель, когда перезвонить) */
export function openCallModal(opts: { id: number; title: string; status: CallStatus | null; note: string | null }) {
  modals.open({
    title: opts.title,
    children: <CallForm {...opts} />
  });
}
