/**
 * Модальные окна действий с заданием.
 * Каждое - отдельный компонент-форма; открываются через modals.open() из @mantine/modals,
 * закрываются сами после успешного запроса.
 */
import {
  Alert,
  Button,
  Checkbox,
  Group,
  List,
  MultiSelect,
  NumberInput,
  Radio,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  TextInput
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { modals } from '@mantine/modals';
import { IconAlertTriangle, IconInfoCircle } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';

import { qk } from '@/api/query-keys';
import { ordersApi } from '@/api/services';
import type { MonitorKind, Order, OrderTtnMode } from '@/api/types';
import { CopyJsonButton, JsonView, QueryError } from '@/components/ui';
import { useAuth } from '@/features/auth/auth-context';
import { getFieldErrors } from '@/lib/errors';
import { formatDateTime, formatMoney } from '@/lib/format';
import { ORDER_TTN_MODE, TASK_STATUS, TEMPLATE_VARIANT } from '@/lib/labels';

import { useSupplierOptions } from '../suppliers/hooks';
import { useOrderMutations } from './hooks';

function ModalButtons({
  onCancel,
  submitLabel,
  loading,
  color,
  disabled
}: {
  onCancel: () => void;
  submitLabel: string;
  loading: boolean;
  color?: string;
  disabled?: boolean;
}) {
  return (
    <Group justify="flex-end" mt="md">
      <Button variant="default" onClick={onCancel}>
        Отмена
      </Button>
      <Button type="submit" loading={loading} color={color} disabled={disabled}>
        {submitLabel}
      </Button>
    </Group>
  );
}

// ── Повтор / возврат в очередь ─────────────────────────────────────────────
function RetryForm({ order, onClose }: { order: Order; onClose: () => void }) {
  const { hasRole } = useAuth();
  const { retry } = useOrderMutations(order.id);
  const [force, setForce] = useState(false);
  const [noOrder, setNoOrder] = useState(false);
  const isAdmin = hasRole('ADMIN');
  // Повтор после размещения у поставщика создаст второй заказ - нужен явный force (только ADMIN)
  const alreadyPlaced = Boolean(order.supplierOrderId || order.placedAt);
  // Исполнитель не дошёл до результата: заказ у поставщика мог создаться - сначала проверить кабинет
  const uncertain = !alreadyPlaced && order.placementUncertain;

  return (
    <form
      onSubmit={e => {
        e.preventDefault();
        retry.mutate({ force, confirmNoOrder: noOrder }, { onSuccess: onClose });
      }}
    >
      <Stack gap="sm">
        <Text size="sm">
          Задание <b>#{order.originalId}</b> ({TASK_STATUS[order.taskStatus].label.toLowerCase()}) снова попадёт в
          очередь исполнителя.
        </Text>
        {order.blockedReason && (
          <Alert color="yellow" variant="light" icon={<IconAlertTriangle size={18} />}>
            {order.blockedReason}
          </Alert>
        )}
        {uncertain && (
          <>
            <Alert
              color="red"
              variant="light"
              icon={<IconAlertTriangle size={18} />}
              title="Неизвестно, оформлен ли заказ"
            >
              Исполнитель не дошёл до результата{order.basStep ? ` (последний шаг: ${order.basStep})` : ''}. Заказ у
              поставщика мог создаться. Сверьте телефон покупателя и время попытки
              {` (около ${formatDateTime(order.basStepAt ?? order.updatedAt)})`} в кабинете поставщика. Если заказ уже есть,
              не возвращайте задание в очередь. Администратор может привязать номер заказа в карточке задания.
            </Alert>
            <Checkbox
              label="Я проверил кабинет поставщика: этого заказа там нет"
              checked={noOrder}
              onChange={e => setNoOrder(e.currentTarget.checked)}
            />
          </>
        )}
        {alreadyPlaced &&
          (isAdmin ? (
            <Checkbox
              label="Я понимаю: у поставщика будет второй заказ"
              description={`У поставщика уже есть заказ ${order.supplierOrderId ?? '(размещён)'}. Сначала проверьте его кабинет.`}
              checked={force}
              onChange={e => setForce(e.currentTarget.checked)}
              color="red"
            />
          ) : (
            <Alert color="red" variant="light" icon={<IconAlertTriangle size={18} />}>
              У поставщика уже есть заказ {order.supplierOrderId ?? '(размещён)'}. Повтор создаст второй - это может
              сделать только администратор.
            </Alert>
          ))}
        <ModalButtons
          onCancel={onClose}
          submitLabel="Вернуть в очередь"
          loading={retry.isPending}
          disabled={(alreadyPlaced && !force) || (uncertain && !noOrder)}
        />
      </Stack>
    </form>
  );
}

// ── ТТН не пришла вовремя: снова ждать ─────────────────────────────────────
function TtnWaitForm({ order, onClose }: { order: Order; onClose: () => void }) {
  const { resumeTtnWait } = useOrderMutations(order.id);
  const [hours, setHours] = useState<number | ''>('');

  return (
    <form
      onSubmit={e => {
        e.preventDefault();
        resumeTtnWait.mutate(hours === '' ? undefined : hours, { onSuccess: onClose });
      }}
    >
      <Stack gap="sm">
        <Text size="sm">
          Заказ у поставщика <b>{order.supplierOrderId ?? '(размещён)'}</b> уже есть, поэтому повторно он не
          оформляется. Задание снова ждёт ТТН: проверка (через API или шаблоном «ТТН») начнётся сразу. В CRM вернётся
          статус «оформлен».
        </Text>
        <NumberInput
          label="Сколько ждать, часов"
          description="Пусто - как в настройках поставщика («Ждать ТТН, часов»)"
          placeholder="как у поставщика"
          min={1}
          max={720}
          allowDecimal={false}
          value={hours}
          onChange={v => setHours(typeof v === 'number' ? v : '')}
        />
        <ModalButtons onCancel={onClose} submitLabel="Снова ждать ТТН" loading={resumeTtnWait.isPending} />
      </Stack>
    </form>
  );
}

// ── Снять задание ──────────────────────────────────────────────────────────
function CancelForm({ order, onClose }: { order: Order; onClose: () => void }) {
  const { update } = useOrderMutations(order.id);

  return (
    <form
      onSubmit={e => {
        e.preventDefault();
        update.mutate({ taskStatus: 'CANCELED' }, { onSuccess: onClose });
      }}
    >
      <Stack gap="sm">
        <Text size="sm">
          Исполнитель не будет оформлять заявку <b>#{order.originalId}</b>.
          {order.supplierOrderId &&
            ` У поставщика уже есть заказ ${order.supplierOrderId} - его нужно отменить в кабинете поставщика вручную.`}
        </Text>
        <ModalButtons onCancel={onClose} submitLabel="Снять задание" loading={update.isPending} color="red" />
      </Stack>
    </form>
  );
}

// ── Смена поставщика ───────────────────────────────────────────────────────
function SupplierForm({ order, onClose }: { order: Order; onClose: () => void }) {
  const { update } = useOrderMutations(order.id);
  const suppliers = useSupplierOptions();
  const [mode, setMode] = useState<'manual' | 'auto'>(order.supplierManual || !order.supplierId ? 'manual' : 'auto');
  const [supplierId, setSupplierId] = useState<string | null>(order.supplierId ? String(order.supplierId) : null);

  return (
    <form
      onSubmit={e => {
        e.preventDefault();
        const dto =
          mode === 'auto' ? { supplierAuto: true as const } : { supplierId: supplierId ? Number(supplierId) : null };
        update.mutate(dto, { onSuccess: onClose });
      }}
    >
      <Stack gap="md">
        <Radio.Group value={mode} onChange={v => setMode(v as 'manual' | 'auto')}>
          <Stack gap="xs">
            <Radio
              value="auto"
              label="Автоматически"
              description="Из базы товаров: задание проверится по базе заново. Без подключённой базы поставщик не назначится"
            />
            <Radio
              value="manual"
              label="Назначить вручную"
              description="Синхронизация больше не будет менять поставщика"
            />
          </Stack>
        </Radio.Group>
        {mode === 'manual' && (
          <Select
            label="Поставщик"
            data={suppliers.data ?? []}
            value={supplierId}
            onChange={setSupplierId}
            searchable
            clearable
            placeholder="Не назначен"
            nothingFoundMessage="Не найдено"
          />
        )}
        <ModalButtons onCancel={onClose} submitLabel="Сохранить" loading={update.isPending} />
      </Stack>
    </form>
  );
}

// ── ТТН ────────────────────────────────────────────────────────────────────
function TtnForm({ order, onClose }: { order: Order; onClose: () => void }) {
  const { update } = useOrderMutations(order.id);
  const form = useForm({
    initialValues: {
      deliveryNumber: order.deliveryNumber ?? '',
      ttnMode: order.ttnMode ?? 'SUPPLIER_TTN',
      ttnFileRequired: order.ttnFileRequired,
      skipTtnItemIds: order.items.filter(i => i.skipTtn).map(i => String(i.id))
    },
    validate: {
      deliveryNumber: v => (v && v.trim().length < 5 ? 'Номер ТТН: минимум 5 символов' : null)
    }
  });

  const submit = form.onSubmit(values => {
    update.mutate(
      {
        deliveryNumber: values.deliveryNumber.trim() || null,
        ttnMode: values.ttnMode as OrderTtnMode,
        ttnFileRequired: values.ttnFileRequired,
        skipTtnItemIds: values.skipTtnItemIds.map(Number)
      },
      {
        onSuccess: onClose,
        onError: e => form.setErrors(getFieldErrors(e))
      }
    );
  });

  return (
    <form onSubmit={submit}>
      <Stack gap="md">
        <div>
          <Text size="sm" fw={500} mb={4}>
            Кто создаёт ТТН
          </Text>
          <SegmentedControl
            fullWidth
            data={(Object.keys(ORDER_TTN_MODE) as OrderTtnMode[]).map(k => ({ value: k, label: ORDER_TTN_MODE[k] }))}
            {...form.getInputProps('ttnMode')}
          />
        </div>
        <TextInput
          label="Номер ТТН"
          placeholder="20450000000000"
          ff="monospace"
          {...form.getInputProps('deliveryNumber')}
        />
        {form.values.ttnMode === 'OWN_TTN' && (
          <Switch
            label="Поставщику нужен PDF ТТН"
            description="Иначе достаточно номера"
            {...form.getInputProps('ttnFileRequired', { type: 'checkbox' })}
          />
        )}
        {order.items.length > 1 && (
          <MultiSelect
            label="Товары без ТТН"
            description="Например, отправляются отдельно или уже у покупателя"
            data={order.items.map(i => ({
              value: String(i.id),
              label: `${i.name ?? 'Товар'}${i.variant ? ` - ${i.variant}` : ''}`
            }))}
            {...form.getInputProps('skipTtnItemIds')}
            clearable
          />
        )}
        <ModalButtons onCancel={onClose} submitLabel="Сохранить" loading={update.isPending} />
      </Stack>
    </form>
  );
}

// ── План для исполнителя ───────────────────────────────────────────────────────────
function PlanView({ orderId }: { orderId: number }) {
  // Оформление или проверка заказа у поставщика (шаблоны мониторинга)
  const [kind, setKind] = useState<'ORDER' | MonitorKind>('ORDER');
  const plan = useQuery({
    queryKey: qk.orders.plan(orderId, kind),
    queryFn: () => ordersApi.plan(orderId, kind === 'ORDER' ? undefined : kind)
  });

  const switcher = (
    <SegmentedControl
      size="xs"
      value={kind}
      onChange={v => setKind(v as 'ORDER' | MonitorKind)}
      data={[
        { value: 'ORDER', label: 'Оформление' },
        { value: 'STATUS', label: 'Проверка статуса' },
        { value: 'TTN', label: 'Поиск ТТН' }
      ]}
    />
  );
  if (plan.isPending)
    return (
      <Stack gap="sm">
        {switcher}
        <Text size="sm">Загрузка…</Text>
      </Stack>
    );
  if (plan.isError)
    return (
      <Stack gap="sm">
        {switcher}
        <QueryError error={plan.error} onRetry={() => void plan.refetch()} />
      </Stack>
    );
  const p = plan.data;
  const monitor = kind !== 'ORDER';
  return (
    <Stack gap="sm">
      {switcher}
      <Alert
        color={p.ok ? 'teal' : 'yellow'}
        variant="light"
        icon={p.ok ? <IconInfoCircle size={18} /> : <IconAlertTriangle size={18} />}
        title={p.ok ? 'План собран' : 'Есть проблемы'}
      >
        {p.ok && !monitor && (
          <Text size="sm" mb={4}>
            Город, отделение и товары сверяет исполнитель на сайте поставщика: план их не подтверждает.
          </Text>
        )}
        <Text size="sm">
          {p.ttnPolicy}
          {p.template
            ? ` · шаблон «${p.template.name}» v${p.template.version}${p.template.appliesTo ? ` (${TEMPLATE_VARIANT[p.template.appliesTo].label.toLowerCase()})` : ''}`
            : ''}
        </Text>
        {!monitor && p.commentSource === 'CRM' && (
          <Text size="sm" mt={4}>
            Комментарий: из CRM («Коментар для постачальника») - вместо вариантов и шаблона
          </Text>
        )}
        {!monitor && p.commentVariant && (
          <Text size="sm" mt={4}>
            Комментарий: вариант {p.commentVariant.number} из {p.commentVariant.of}
            {p.commentVariant.pending ? ' (закрепится за заданием при выдаче исполнителю)' : ''}
          </Text>
        )}
        {p.warnings.length > 0 && (
          <List size="sm" mt={6}>
            {p.warnings.map(w => (
              <List.Item key={w}>{w}</List.Item>
            ))}
          </List>
        )}
      </Alert>
      {!monitor && (
        <Table withTableBorder fz="sm">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Товар</Table.Th>
              <Table.Th ta="right">Кол-во</Table.Th>
              <Table.Th ta="right">Цена продажи</Table.Th>
              <Table.Th ta="right">Скидка</Table.Th>
              <Table.Th ta="right">Сумма со скидкой</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {p.search.items.map(i => (
              <Table.Tr key={i.itemId}>
                <Table.Td>
                  {i.name ?? 'Товар'}
                  {i.variant ? ` - ${i.variant}` : ''}
                </Table.Td>
                <Table.Td ta="right">{i.quantity}</Table.Td>
                <Table.Td ta="right">{formatMoney(i.price)}</Table.Td>
                <Table.Td ta="right">{i.discount && Number(i.discount) !== 0 ? formatMoney(i.discount) : '-'}</Table.Td>
                <Table.Td ta="right">{formatMoney(i.total)}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      <Group justify="space-between" align="center">
        <Text size="xs" c="dimmed">
          Полный план, который получит исполнитель:
        </Text>
        <CopyJsonButton value={p} label="Копировать план" />
      </Group>
      <JsonView value={p} maxHeight={420} />
    </Stack>
  );
}

// ── Отправка со своего склада ──────────────────────────────────────────────
function OwnStockForm({ order, onClose }: { order: Order; onClose: () => void }) {
  const { decide } = useOrderMutations(order.id);
  const form = useForm({
    initialValues: { deliveryNumber: '', confirmNoOrder: false },
    validate: { deliveryNumber: v => (v.trim() && v.trim().length < 5 ? 'Номер ТТН: минимум 5 символов' : null) }
  });

  return (
    <form
      onSubmit={form.onSubmit(v =>
        decide.mutate(
          { source: 'OWN_STOCK', deliveryNumber: v.deliveryNumber.trim() || null, confirmNoOrder: v.confirmNoOrder },
          { onSuccess: onClose }
        )
      )}
    >
      <Stack gap="sm">
        <Text size="sm">
          Заказ <b>#{order.originalId}</b> отправите со своего склада. Исполнитель не получит новое задание.
        </Text>
        {order.placementUncertain && (
          <Alert color="red" title="Возможна двойная отправка">
            <Text size="sm" mb="sm">Проверьте заказы в кабинете поставщика по телефону покупателя и времени попытки.</Text>
            <Checkbox label="Я проверил кабинет поставщика. Этого заказа там нет" required
              {...form.getInputProps('confirmNoOrder', { type: 'checkbox' })} />
          </Alert>
        )}
        <TextInput
          label="ТТН"
          description="Необязательно: можно указать позже здесь или в CRM. Указанная ТТН запишется в заявку CRM"
          placeholder="20450000000000"
          ff="monospace"
          data-autofocus
          {...form.getInputProps('deliveryNumber')}
        />
        <Group justify="flex-end" mt="sm">
          <Button variant="default" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" color="orange" loading={decide.isPending}
            disabled={order.placementUncertain && !form.values.confirmNoOrder}>
            Отправить со склада
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

// ── Открытие ───────────────────────────────────────────────────────────────
type FormComponent = (props: { order: Order; onClose: () => void }) => ReactNode;

function openFormModal(title: string, Form: FormComponent, order: Order, size: string = 'md') {
  const id = modals.open({
    title,
    size,
    children: <Form order={order} onClose={() => modals.close(id)} />
  });
}

export const orderModals = {
  retry: (order: Order) => openFormModal('Повторить задание', RetryForm, order),
  ttnWait: (order: Order) => openFormModal('Снова ждать ТТН', TtnWaitForm, order),
  cancel: (order: Order) => openFormModal('Снять задание', CancelForm, order),
  supplier: (order: Order) => openFormModal('Поставщик задания', SupplierForm, order),
  ttn: (order: Order) => openFormModal('ТТН задания', TtnForm, order),
  ownStock: (order: Order) => openFormModal('Отправка со своего склада', OwnStockForm, order),
  plan: (order: Order) =>
    modals.open({
      title: `План оформления · #${order.originalId}`,
      size: 'xl',
      children: <PlanView orderId={order.id} />
    })
};
