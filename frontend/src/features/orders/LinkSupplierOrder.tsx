import { Alert, Button, Checkbox, Group, Menu, Stack, Text, TextInput } from '@mantine/core';
import { modals } from '@mantine/modals';
import { IconLink } from '@tabler/icons-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { qk } from '@/api/query-keys';
import { ordersApi } from '@/api/services';
import type { Order } from '@/api/types';
import { useAuth } from '@/features/auth/auth-context';
import { notify } from '@/lib/notify';

const title = 'Привязать заказ поставщика';
export function LinkSupplierOrder({ order, menu = false }: { order: Order; menu?: boolean }) {
  const admin = useAuth().hasRole('ADMIN');
  if (
    !admin ||
    !order.supplierId ||
    order.supplierOrderId?.trim() ||
    order.fulfillment === 'OWN_STOCK' ||
    order.refusedAt ||
    order.crmRefusal ||
    order.supplierCanceledAt ||
    order.cancellationState ||
    order.canceledBy ||
    order.outcome ||
    !['NEW', 'FAILED', 'AWAITING_DECISION', 'WAITING_TTN', 'TTN_RECEIVED', 'COMPLETED'].includes(order.taskStatus)
  )
    return menu ? null : <>—</>;
  const open = () => modals.open({ title, size: 'md', children: <LinkEditor order={order} /> });
  const disabled = !!order.pendingCrmStatus || !!order.lockedAt;
  return menu ? (
    <Menu.Item leftSection={<IconLink size={16} />} disabled={disabled} onClick={open}>
      {title}
    </Menu.Item>
  ) : (
    <Button size="compact-xs" variant="light" leftSection={<IconLink size={14} />} disabled={disabled} onClick={open}>
      Привязать заказ
    </Button>
  );
}

function LinkEditor({ order }: { order: Order }) {
  const [number, setNumber] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const client = useQueryClient();
  const supplierOrderId = number.trim().replace(/^[№#]\s*/, '');
  const valid = /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,127}$/u.test(supplierOrderId);
  const save = useMutation({
    mutationFn: () =>
      ordersApi.manual(order.id, {
        action: 'LINK',
        updatedAt: order.updatedAt,
        supplierId: order.supplierId!,
        supplierOrderId
      }),
    onSuccess: () => {
      modals.closeAll();
      notify.success('Заказ привязан. Проверка у поставщика поставлена в очередь.');
    },
    onSettled: () => client.invalidateQueries({ queryKey: qk.orders.all })
  });
  return (
    <Stack>
      <Text size="sm" fw={600}>
        Заявка #{order.originalId} · {order.supplier?.name || 'Поставщик #' + order.supplierId}
      </Text>
      <TextInput
        data-autofocus
        label="Номер заказа у поставщика"
        description="Скопируйте номер из кабинета поставщика. Номер ТТН сюда вводить не нужно."
        placeholder="Например, 36880086"
        value={number}
        maxLength={140}
        disabled={save.isPending}
        onChange={e => {
          setNumber(e.currentTarget.value);
          setConfirmed(false);
        }}
        error={number.trim() && !valid ? 'Введите номер без ссылки и пробелов' : undefined}
      />
      <Alert color="blue">
        После привязки исполнитель не будет оформлять заказ повторно.{' '}
        {order.deliveryNumber
          ? 'Текущая ТТН ' + order.deliveryNumber + ' сохранится.'
          : 'Задание перейдёт в ожидание ТТН.'}{' '}
        Проверки и передача данных в CRM будут работать по текущим настройкам.
      </Alert>
      <Checkbox
        label="Я сверил номер и получателя в кабинете поставщика"
        checked={confirmed}
        disabled={!valid || save.isPending}
        onChange={e => setConfirmed(e.currentTarget.checked)}
      />
      <Group justify="end">
        <Button variant="default" disabled={save.isPending} onClick={() => modals.closeAll()}>
          Отмена
        </Button>
        <Button loading={save.isPending} disabled={!valid || !confirmed} onClick={() => save.mutate()}>
          Привязать и отслеживать
        </Button>
      </Group>
    </Stack>
  );
}
