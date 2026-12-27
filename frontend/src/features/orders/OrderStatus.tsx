import { Alert, Badge, Button, Group, Menu, Select, Stack, Text, Tooltip } from '@mantine/core';
import { modals } from '@mantine/modals';
import { IconBan, IconCloudUpload, IconEdit } from '@tabler/icons-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { qk } from '@/api/query-keys';
import { ordersApi, type ManualChange } from '@/api/services';
import type { Order } from '@/api/types';
import { useAuth } from '@/features/auth/auth-context';
import { formatDateTime } from '@/lib/format';
import { TASK_STATUS } from '@/lib/labels';
import { notify } from '@/lib/notify';

import { orderModals } from './order-modals';

const stages = { BEFORE: 'До отправки', AFTER: 'После отправки', UNKNOWN: 'Отправка не подтверждена' };
const cancellations: Record<string, string> = {
  PENDING: 'Отмена у поставщика в очереди',
  CLAIMED: 'Исполнитель проверяет возможность отмены',
  AUTHORIZED: 'Отмена разрешена, ожидается подтверждение поставщика',
  DONE: 'Поставщик подтвердил отмену',
  MANUAL: 'Автоотмена не подтверждена. Проверьте кабинет поставщика.'
};
type Action = ManualChange['action'];
type Shipment = keyof typeof stages;
type Task = Extract<ManualChange, { action: 'TASK' }>['taskStatus'];
const titles = { TASK: 'Изменить статус задания', CRM: 'Изменить статус в SalesDrive', REFUSAL: 'Зафиксировать отказ' };
const busy = (order: Order) => ['PENDING', 'CLAIMED', 'AUTHORIZED'].includes(order.cancellationState ?? '');

export function CrmLabel({ order, compact = false }: { order: Order; compact?: boolean }) {
  const name = order.crmStatusName;
  const id = order.crmStatusId;
  const title = name ? name + ' (ID ' + id + ')' : id ? 'Статус CRM #' + id : 'Статус CRM не получен';
  return (
    <Tooltip label={title} disabled={!compact} withArrow>
      <Text
        size={compact ? 'xs' : 'sm'}
        fw={compact ? 500 : 600}
        c={order.crmRefusal ? 'red' : compact ? 'dimmed' : undefined}
        maw={compact ? 164 : undefined}
        style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}
      >
        {compact ? (name ?? (id ? 'ID ' + id : '-')) : title}
      </Text>
    </Tooltip>
  );
}
export function RefusalBadge({ order }: { order: Order }) {
  if (!order.refusedAt && !order.crmRefusal) return null;
  const stage = order.refusalShipment ?? 'UNKNOWN';
  return (
    <Tooltip
      label={
        order.refusedAt
          ? 'Отказ зафиксирован ' + formatDateTime(order.refusedAt)
          : 'Статус отказа в CRM. Дата отказа не зафиксирована.'
      }
      withArrow
    >
      <Stack gap={1} align="start">
        <Badge color="red" variant="light">
          {stage === 'UNKNOWN' ? 'Отказ покупателя' : 'Отказ ' + stages[stage].toLowerCase()}
        </Badge>
        {stage === 'UNKNOWN' && (
          <Text size="xs" c="red">
            {stages.UNKNOWN}
          </Text>
        )}
      </Stack>
    </Tooltip>
  );
}

export function OrderStatusNotice({ order: o }: { order: Order }) {
  const target = o.crmOptions?.find(it => it.id === o.pendingCrmStatus);
  return (
    <>
      {o.pendingCrmStatus && (
        <Alert color="blue">
          В очереди SalesDrive · {target?.name ?? '#' + o.pendingCrmStatus}. Панель покажет новый статус после
          подтверждения CRM.
        </Alert>
      )}
      {o.crmWriteState === 'FAILED' && (
        <Alert color="orange">
          CRM не подтвердила изменение статуса. Проверьте «SalesDrive CRM → Запись в CRM» и обновите заявку.
        </Alert>
      )}
      {(o.refusedAt || o.crmRefusal) && (
        <Alert color="red" title={'Отказ покупателя · ' + stages[o.refusalShipment ?? 'UNKNOWN']}>
          <Stack gap={4}>
            <Text size="sm">
              {o.refusedAt
                ? 'Зафиксирован ' + formatDateTime(o.refusedAt)
                : 'В CRM установлен статус отказа. Локальная отметка пока не создана.'}
              {o.refusalManualBy ? ' · вручную, пользователь #' + o.refusalManualBy : ''}
            </Text>
            {o.taskStatus === 'PROCESSING' && (
              <Text size="sm">Оформление уже началось. Проверьте, не успел ли исполнитель отправить заказ.</Text>
            )}
            {o.cancellationState ? (
              <Text size="sm">{cancellations[o.cancellationState] ?? o.cancellationState}</Text>
            ) : o.refusalShipment === 'AFTER' ? (
              <Text size="sm">Автоотмена не запускается. Проверьте возврат отправления.</Text>
            ) : (
              o.placedAt && (
                <Text size="sm">
                  {o.supplierCanceledAt
                    ? 'Заказ отменён поставщиком.'
                    : 'Отмена у поставщика не подтверждена. Проверьте заказ.'}
                </Text>
              )
            )}
          </Stack>
        </Alert>
      )}
    </>
  );
}

export function ManualMenu({ order }: { order: Order }) {
  const admin = useAuth().hasRole('ADMIN');
  const showRefusal = !order.refusedAt || order.refusalShipment === 'UNKNOWN';
  const label = order.refusedAt ? 'Уточнить этап отказа' : titles.REFUSAL;
  function open(action: Action) {
    modals.open({
      title: action === 'REFUSAL' ? label : titles[action],
      size: 'md',
      children: <Editor action={action} order={order} />
    });
  }
  if (!admin && !showRefusal) return null;
  return (
    <>
      {admin && (
        <Menu.Item
          leftSection={<IconEdit size={16} />}
          disabled={
            busy(order) ||
            ['PROCESSING', 'TTN_RECEIVED'].includes(order.taskStatus) ||
            (!!order.supplierCanceledAt && order.taskStatus === 'CANCELED')
          }
          onClick={() => open('TASK')}
        >
          {titles.TASK}
        </Menu.Item>
      )}
      {admin && (
        <Menu.Item
          leftSection={<IconCloudUpload size={16} />}
          disabled={busy(order) || !!order.pendingCrmStatus}
          onClick={() => open('CRM')}
        >
          {titles.CRM}
        </Menu.Item>
      )}
      {showRefusal && (
        <Menu.Item
          color="red"
          leftSection={<IconBan size={16} />}
          disabled={busy(order)}
          onClick={() => open('REFUSAL')}
        >
          {label}
        </Menu.Item>
      )}
      <Menu.Divider />
    </>
  );
}

function Editor({ order: o, action }: { order: Order; action: Action }) {
  const client = useQueryClient();
  const [task, setTask] = useState<Task | 'NEW' | 'WAITING_TTN' | null>(null);
  const [crm, setCrm] = useState<string | null>(null);
  const [shipment, setShipment] = useState<Shipment | null>(null);
  const options = (o.crmOptions ?? []).filter(s => s.id !== o.crmStatusId && (action === 'CRM' || s.refusal));
  const target = options.find(s => String(s.id) === crm);
  const save = useMutation({
    mutationFn: (input: ManualChange) => ordersApi.manual(o.id, input),
    onSuccess: result => {
      modals.closeAll();
      if (result.crmQueued)
        notify.info(
          action === 'REFUSAL'
            ? 'Отказ зафиксирован. Статус ожидает подтверждения SalesDrive.'
            : 'Статус поставлен в очередь отправки в SalesDrive.'
        );
      else if (result.cancellationQueued) notify.info('Отказ зафиксирован. Исполнитель проверит возможность отмены.');
      else
        notify.success(
          action === 'TASK'
            ? 'Статус задания изменён'
            : result.stopped
              ? 'Отказ зафиксирован, задание снято'
              : 'Отказ зафиксирован'
        );
    },
    onSettled: () => {
      for (const queryKey of [qk.orders.all, qk.tickets.all, qk.crm.all]) void client.invalidateQueries({ queryKey });
    }
  });
  const submit = () => {
    const updatedAt = o.updatedAt;
    if (action === 'TASK' && task) {
      if (task === 'NEW' || task === 'WAITING_TTN') {
        modals.closeAll();
        if (task === 'NEW') orderModals.retry(o);
        else orderModals.ttnWait(o);
        return;
      }
      save.mutate({ updatedAt, action, taskStatus: task });
    }
    if (action === 'CRM' && target) save.mutate({ updatedAt, action, crmStatusId: target.id });
    if (action === 'REFUSAL' && shipment) save.mutate({ updatedAt, action, shipment, crmStatusId: target?.id });
  };
  const canRetry =
    !o.refusedAt && !o.crmRefusal && !o.supplierCanceledAt && ['FAILED', 'CANCELED'].includes(o.taskStatus);
  const canWait = canRetry && o.taskStatus === 'FAILED' && o.failReason === 'TTN_TIMEOUT';
  const send = action === 'CRM' || !!target;
  const disable = action === 'TASK' ? !task : action === 'CRM' ? !target || !o.crmWriteEnabled : !shipment;
  return (
    <Stack>
      <Text size="sm" fw={600}>
        Заявка #{o.originalId} · {TASK_STATUS[o.taskStatus].label}
      </Text>
      <CrmLabel order={o} />
      {action === 'TASK' && (
        <>
          <Select
            label="Новый статус задания"
            data={(['COMPLETED', 'FAILED', 'CANCELED', 'NEW', 'WAITING_TTN'] as const)
              .filter(t => (t !== 'NEW' || canRetry) && (t !== 'WAITING_TTN' || canWait))
              .filter(
                t =>
                  t !== o.taskStatus &&
                  ((!o.supplierCanceledAt && !(o.refusedAt && ['NEW', 'AWAITING_DECISION'].includes(o.taskStatus))) ||
                    t === 'CANCELED')
              )
              .map(t => ({ value: t, label: TASK_STATUS[t].label }))}
            value={task}
            onChange={v => setTask(v as Task | 'NEW' | 'WAITING_TTN' | null)}
          />
          <Text size="sm">
            Основной статус CRM не меняется. Заказ у поставщика не создаётся и не отменяется. Колонка автозаказа
            обновляется по настройкам сервиса.
          </Text>
          <Text size="xs" c="dimmed">
            Для возврата в очередь используйте «Повторить». Статусы работы исполнителя назначаются автоматически.
          </Text>
        </>
      )}
      {action === 'REFUSAL' && (
        <Select
          label="Когда покупатель отказался"
          placeholder="Укажите этап"
          value={shipment}
          onChange={v => setShipment(v as Shipment | null)}
          data={Object.entries(stages)
            .filter(
              ([key]) =>
                !(key === 'UNKNOWN' && o.refusedAt) &&
                !(key === 'BEFORE' && (o.refusalShipment === 'AFTER' || (!o.refusedAt && o.shipmentKnown)))
            )
            .map(([value, label]) => ({ value, label }))}
        />
      )}
      {(action === 'CRM' ||
        (action === 'REFUSAL' && !o.crmRefusal && o.crmWriteEnabled && !o.pendingCrmStatus && !!options.length)) && (
        <>
          <Select
            searchable
            clearable
            label={action === 'CRM' ? 'Новый статус SalesDrive' : 'Также передать отказ в SalesDrive'}
            placeholder={action === 'CRM' ? 'Выберите статус' : 'Оставить статус CRM без изменений'}
            data={options.map(s => ({ value: String(s.id), label: s.name + ' (ID ' + s.id + ')' }))}
            value={crm}
            onChange={setCrm}
          />
          {!o.crmWriteEnabled && <Alert color="orange">Запись в CRM выключена. Проверьте настройки SalesDrive.</Alert>}
          {!options.length && <Text size="sm">Загрузите статусы в разделе «SalesDrive CRM → Справочники».</Text>}
        </>
      )}
      {action === 'REFUSAL' && (
        <Alert color="orange">
          {o.taskStatus === 'PROCESSING' && 'Исполнитель мог уже отправить заказ. '}
          {shipment === 'AFTER'
            ? 'После отправки отмена у поставщика не запрашивается.'
            : 'Повторное оформление будет заблокировано. Для отмены нужны подтверждённый отказ в CRM, включённый мониторинг, разрешённый статус поставщика и шаблон отмены.'}
        </Alert>
      )}
      {action === 'REFUSAL' && !o.crmRefusal && !target && o.placedAt && shipment !== 'AFTER' && (
        <Text size="sm" c="red">
          В SalesDrive пока нет статуса отказа. Автоматическая отмена возможна только после его подтверждения.
        </Text>
      )}
      {send && (
        <Text size="sm" c="orange">
          Изменится основной статус заявки в SalesDrive.
          {target?.refusal ? ' Применяются правила отказа и отмены у поставщика.' : ''}
        </Text>
      )}
      <Group justify="end">
        <Button variant="default" disabled={save.isPending} onClick={() => modals.closeAll()}>
          Отмена
        </Button>
        <Button
          color={action === 'REFUSAL' ? 'red' : undefined}
          disabled={disable}
          loading={save.isPending}
          onClick={submit}
        >
          {action === 'TASK'
            ? task === 'NEW' || task === 'WAITING_TTN'
              ? 'Продолжить'
              : 'Изменить статус'
            : action === 'CRM'
              ? 'Отправить в SalesDrive'
              : send
                ? 'Сохранить и отправить в CRM'
                : 'Сохранить отказ'}
        </Button>
      </Group>
    </Stack>
  );
}
