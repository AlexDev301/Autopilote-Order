import { Alert, Button, Group, Stack, Text } from '@mantine/core';
import { modals } from '@mantine/modals';
import { IconAlertTriangle, IconRefresh } from '@tabler/icons-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { qk } from '@/api/query-keys';
import { ordersApi } from '@/api/services';
import type { Order } from '@/api/types';
import { CopyValue } from '@/components/ui';
import { useAuth } from '@/features/auth/auth-context';
import { formatDateTime } from '@/lib/format';
import { notify } from '@/lib/notify';

function useRefresh() {
  const client = useQueryClient();
  return async () => {
    await Promise.all([qk.orders.all, qk.tickets.all, qk.crm.all].map(queryKey => client.invalidateQueries({ queryKey })));
  };
}
const cancelling = (order: Order) => ['PENDING', 'CLAIMED', 'AUTHORIZED'].includes(order.cancellationState ?? '');
const pending = (order: Order) => order.manualStatusCheck || order.manualTtnCheck || order.supplierCheck?.busy;

export function SupplierCheck({ order: o }: { order: Order }) {
  const refresh = useRefresh();
  const check = useMutation({
    mutationFn: () => ordersApi.supplierCheck(o.id),
    onSettled: refresh,
    onSuccess: ({ queued, state }) => {
      if (queued || !state) return notify.info('Проверка поставлена в очередь исполнителя');
      const status = state.supplierStatusCheckError || state.supplierStatus || 'Статус не получен';
      const ttn = state.supplierCanceledAt
        ? 'Отменён поставщиком'
        : state.supplierTtnSeen
          ? 'ТТН ' + state.supplierTtnSeen
          : 'ТТН не получена';
      notify.info(status + ' · ' + ttn, 'Ответ поставщика');
    }
  });
  const opts = o.supplierCheck;
  if (!opts) return null;
  const label = opts.ttn && opts.status ? 'Проверить ТТН и статус' : opts.ttn ? 'Проверить ТТН' : 'Проверить статус';
  if (!opts.ttn && !opts.status) return null;
  return (
    <Button
      variant="light"
      size="sm"
      leftSection={<IconRefresh size={15} />}
      loading={check.isPending}
      disabled={!!pending(o) || cancelling(o)}
      onClick={() => check.mutate()}
    >
      {opts.busy ? 'Выполняется проверка' : pending(o) ? 'В очереди исполнителя' : label}
    </Button>
  );
}

export function SupplierCheckDetails({ order: o }: { order: Order }) {
  const opts = o.supplierCheck;
  if (!opts && !o.supplierTtnCheckedAt && !o.supplierStatusCheckedAt) return null;
  return (
    <Stack mb="md" gap={5}>
      {opts && !opts.ttn && !opts.status && (
        <Text size="sm" c="dimmed">
          Для ручной проверки настройте API или шаблоны мониторинга поставщика.
        </Text>
      )}
      {o.supplierStatusCheckedAt && (
        <Text size="xs" c="dimmed">
          Статус проверен {formatDateTime(o.supplierStatusCheckedAt)}
        </Text>
      )}
      {o.supplierTtnCheckedAt && (
        <Text size="xs" c="dimmed">
          ТТН у поставщика · {o.supplierTtnSeen || 'номер не получен'} · {formatDateTime(o.supplierTtnCheckedAt)}
        </Text>
      )}
      {o.supplierTtnCheckError && (
        <Text size="xs" c="red">
          Ошибка проверки ТТН · {o.supplierTtnCheckError}
        </Text>
      )}
      {o.supplierStatusCheckError && (
        <Text size="xs" c="red">
          Ошибка проверки статуса · {o.supplierStatusCheckError}
        </Text>
      )}
    </Stack>
  );
}

export function SupplierTtnAlert({ order: o }: { order: Order }) {
  const refresh = useRefresh();
  const admin = useAuth().hasRole('ADMIN');
  const accept = useMutation({
    mutationFn: (dto: { from: string | null; to: string; at: string }) => ordersApi.confirmSupplierTtn(o.id, dto),
    onSettled: refresh,
    meta: { successMessage: 'Номер в задании обновлён. Отправка ТТН в SalesDrive поставлена в очередь.' }
  });
  const r = o.supplierTtnReview;
  if (!r) return null;
  const { from, to, at } = r;
  const automatic = o.autoTtnWrite?.status === 'PENDING';
  const blocked = automatic
    ? 'Идёт проверка перед автоматической заменой в SalesDrive и задании.'
    : !o.supplierCheck || cancelling(o) || o.refusedAt || o.crmRefusal
      ? 'Проверьте статус заказа и отмену перед заменой.'
      : pending(o)
        ? 'Дождитесь окончания проверки.'
        : o.supplierTtnSeen !== to || o.supplierTtnCheckError || o.deliveryNumber !== from
          ? 'Повторно проверьте ТТН у поставщика.'
          : !admin
            ? 'Подтвердить номер может администратор.'
            : !o.ttnConfirmEnabled
              ? 'Передача ТТН в SalesDrive отключена.'
              : null;
  return (
    <Alert
      color="orange"
      icon={<IconAlertTriangle size={20} />}
      title={from ? 'Поставщик изменил ТТН' : 'У поставщика появилась ТТН'}
    >
      <Stack gap="xs">
        <Group gap="lg">
          <Group gap="xs">В задании {from ? <CopyValue value={from} /> : 'нет номера'}</Group>
          <Group gap="xs">
            У поставщика <CopyValue value={to} />
          </Group>
        </Group>
        <Text size="sm">
          Обнаружено {formatDateTime(at)}.{' '}
          {r.reason ||
            (o.autoTtnWrite?.status === 'FAILED'
              ? 'Автозамена остановлена. Сверьте номер в SalesDrive и подтвердите замену вручную.'
              : '')}
        </Text>
        {blocked ? (
          <Text size="sm">{blocked}</Text>
        ) : (
          <Group>
            <Button
              color="orange"
              size="xs"
              loading={accept.isPending}
              onClick={() =>
                modals.openConfirmModal({
                  title: 'Подтвердить ТТН поставщика?',
                  children: (
                    <Stack gap="sm">
                      <Text size="sm">
                        Заявка #{o.originalId}. Записать {to}
                        {from ? ' вместо ' + from : ''} в задание и отправить номер в SalesDrive?
                      </Text>
                      {o.ttnMode === 'OWN_TTN' && (
                        <Text c="orange" size="sm">
                          Заказ оформлен по вашей ТТН. Проверьте новый номер у поставщика перед заменой.
                        </Text>
                      )}
                      {o.ttnFileDownloadUrl && <Text size="sm">Старый PDF будет отвязан от задания.</Text>}
                    </Stack>
                  ),
                  labels: { confirm: 'Подтвердить и отправить', cancel: 'Отмена' },
                  onConfirm: () => accept.mutate({ from, to, at })
                })
              }
            >
              Принять ТТН поставщика
            </Button>
          </Group>
        )}
      </Stack>
    </Alert>
  );
}

export function SupplierTtnHistory({ order: o }: { order: Order }) {
  const a = o.supplierTtnAccepted;
  if (!a) return null;
  return (
    <Stack mb="sm" gap={3}>
      <Text size="xs" c="dimmed">
        {a.automatic ? 'Заменено автоматически' : 'Подтверждено вручную'} {formatDateTime(a.confirmedAt)}
      </Text>
      <Text size="sm" ff="monospace">
        {a.from || 'Без номера'} → {a.to}
      </Text>
      <Text size="sm" c={o.ttnWriteState === 'FAILED' ? 'red' : o.ttnWriteState === 'SENT' ? 'teal' : 'dimmed'}>
        {o.ttnWriteState === 'FAILED'
          ? 'Не удалось отправить ТТН в SalesDrive'
          : o.ttnWriteState === 'SENT'
            ? 'ТТН отправлена в SalesDrive'
            : o.ttnWriteState === 'PENDING'
              ? 'ТТН в очереди отправки в SalesDrive'
              : 'Статус отправки неизвестен'}
      </Text>
    </Stack>
  );
}
