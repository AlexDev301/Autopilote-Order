import { useMutation, useQueryClient } from '@tanstack/react-query';

import { qk } from '@/api/query-keys';
import { ordersApi } from '@/api/services';
import type { DecisionDto, UpdateOrderDto } from '@/api/types';
import { notify } from '@/lib/notify';

/**
 * Мутации задания. После любой - перечитываем карточку, списки и статистику: статус мог смениться,
 * задание «переехать» в другой фильтр. Ответ мутации в кэш не кладём: у разных эндпоинтов он разный
 * (например, /ttn-file/fetch возвращает { ..., order }), а карточка должна быть в формате GET /orders/:id.
 */
/** Задание у исполнителя - данные для оформления он уже получил */
const LOCKED_STATUSES = ['PROCESSING'];

export function useOrderMutations(orderId: number) {
  const queryClient = useQueryClient();

  const onSuccess = () => {
    void queryClient.invalidateQueries({ queryKey: qk.orders.all });
    // Изменения задания влияют на тикеты (снятие, повтор) и на очередь записи в CRM
    void queryClient.invalidateQueries({ queryKey: qk.tickets.all });
    void queryClient.invalidateQueries({ queryKey: qk.crm.all });
    void queryClient.invalidateQueries({ queryKey: qk.productLookup.status });
    void queryClient.invalidateQueries({ queryKey: qk.blackbox.status });
  };

  const update = useMutation({
    mutationFn: (dto: UpdateOrderDto) => ordersApi.update(orderId, dto),
    onSuccess,
    meta: { successMessage: 'Задание обновлено' }
  });

  const retry = useMutation({
    mutationFn: (v: { force: boolean; confirmNoOrder?: boolean }) =>
      ordersApi.retry(orderId, v.force, v.confirmNoOrder),
    onSuccess,
    meta: { successMessage: 'Задание возвращено в очередь' }
  });

  const resyncFromCrm = useMutation({
    mutationFn: () => ordersApi.resyncFromCrm(orderId),
    onSuccess: r => {
      onSuccess();
      if (r.outcome !== 'updated') {
        notify.info('Заявка не изменена. В CRM нет более свежей версии.');
      } else if (r.order.taskStatus === 'FAILED' && r.itemsUpdated) {
        notify.success('Данные и товары обновлены. Задание осталось в статусе «Ошибка». Для запуска нажмите «Повторить».');
      } else if (LOCKED_STATUSES.includes(r.order.taskStatus)) {
        notify.info(
          'Данные из CRM загружены. Задание сейчас у исполнителя - оформление идёт по данным, с которыми он начал'
        );
      } else if (r.itemsUpdated === false) {
        notify.info(r.order.taskStatus === 'FAILED'
          ? 'Поля CRM обновлены. Состав сохранён, так как заказ мог быть оформлен. Проверьте кабинет поставщика.'
          : 'Поля CRM обновлены. В текущем статусе состав заказа не меняется.');
      } else notify.success('Заявка обновлена из CRM');
    }
  });

  const resumeTtnWait = useMutation({
    mutationFn: (hours?: number) => ordersApi.resumeTtnWait(orderId, hours),
    onSuccess,
    meta: { successMessage: 'Задание снова ждёт ТТН от поставщика' }
  });

  const fetchTtnFile = useMutation({
    mutationFn: () => ordersApi.fetchTtnFile(orderId),
    // Бэкенд сохраняет причину и счётчик даже при ответе 400. Обновляем карточку и после ошибки.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: qk.orders.detail(orderId) });
    },
    onSuccess,
    meta: { successMessage: 'PDF ТТН загружен' }
  });

  // Товар есть на нашем складе: решение оператора и проверка по базе товаров
  const decide = useMutation({
    mutationFn: (dto: DecisionDto) => ordersApi.decide(orderId, dto),
    onSuccess,
    meta: { successMessage: 'Решение сохранено' }
  });

  const recheckStock = useMutation({
    mutationFn: () => ordersApi.recheckStock(orderId),
    onSuccess,
    meta: { successMessage: 'Товары проверены по базе заново' }
  });

  const skipStockCheck = useMutation({
    mutationFn: () => ordersApi.skipStockCheck(orderId),
    onSuccess,
    meta: { successMessage: 'Проверка пропущена - задание доступно исполнителю' }
  });

  // Покупатель в BlackBox: перепроверка (мимо кэша) и пропуск, если BlackBox недоступен
  const recheckBuyer = useMutation({
    mutationFn: () => ordersApi.recheckBuyer(orderId),
    onSuccess,
    meta: { successMessage: 'Покупатель проверен в BlackBox заново' }
  });

  const skipBuyerCheck = useMutation({
    mutationFn: () => ordersApi.skipBuyerCheck(orderId),
    onSuccess,
    meta: { successMessage: 'Проверка BlackBox пропущена' }
  });

  return {
    update,
    retry,
    resyncFromCrm,
    resumeTtnWait,
    fetchTtnFile,
    decide,
    recheckStock,
    skipStockCheck,
    recheckBuyer,
    skipBuyerCheck
  };
}
