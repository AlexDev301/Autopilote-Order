import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Chip,
  Code,
  Group,
  Input,
  Menu,
  NumberInput,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Tooltip
} from '@mantine/core';
import { DateTimePicker, TimePicker } from '@mantine/dates';
import { useForm } from '@mantine/form';
import { modals } from '@mantine/modals';
import {
  IconCalendarPlus,
  IconDots,
  IconHistory,
  IconInfoCircle,
  IconPencil,
  IconPlayerPlay,
  IconPlus,
  IconSearch,
  IconTrash
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DataTable } from 'mantine-datatable';
import { useState } from 'react';

import { serviceOrdersApi } from '@/api/services';
import type { ResolvedServiceItem, ServiceOrderTask, ServiceOrderTaskDto } from '@/api/types';
import { QueryError } from '@/components/ui';

import { useCrmStatuses } from './use-crm-statuses';
import { useAuth } from '@/features/auth/auth-context';
import { getFieldErrors } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { dayjs, formatDateTime, formatMoney, formatRelative } from '@/lib/format';

const KEY = ['service-orders'] as const;
const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

function scheduleText(t: Pick<ServiceOrderTask, 'scheduleType' | 'runAt' | 'time' | 'weekdays'>) {
  if (t.scheduleType === 'ONCE') return `Один раз: ${formatDateTime(t.runAt)}`;
  const days =
    t.weekdays.length && t.weekdays.length < 7
      ? [...t.weekdays]
          .sort()
          .map(d => WEEKDAYS[d - 1])
          .join(', ')
      : 'каждый день';
  return `${days[0]?.toUpperCase()}${days.slice(1)} в ${t.time}`;
}

interface FormValues {
  name: string;
  statusId: string | null;
  items: { sku: string; quantity: number | string; price: number | string }[];
  scheduleType: 'ONCE' | 'DAILY';
  runAt: string | null;
  time: string;
  weekdays: string[];
  enabled: boolean;
}

function TaskForm({ task, onClose }: { task?: ServiceOrderTask; onClose: () => void }) {
  const queryClient = useQueryClient();
  const statuses = useCrmStatuses();
  const [resolved, setResolved] = useState<ResolvedServiceItem[] | null>(null);
  const form = useForm<FormValues>({
    initialValues: {
      name: task?.name ?? '',
      statusId: task ? String(task.statusId) : null,
      items: task?.items.map(i => ({ sku: i.sku, quantity: i.quantity, price: i.price ?? '' })) ?? [
        { sku: '', quantity: 1, price: '' }
      ],
      scheduleType: task?.scheduleType ?? 'DAILY',
      runAt: task?.runAt ? dayjs(task.runAt).format('YYYY-MM-DD HH:mm:ss') : null,
      time: task?.time ?? '09:00',
      weekdays: task?.weekdays.map(String) ?? [],
      enabled: task?.enabled ?? true
    },
    validate: {
      name: v => (v.trim() ? null : 'Укажите название'),
      statusId: v => (v ? null : 'Выберите статус'),
      runAt: (v, all) => (all.scheduleType === 'ONCE' && !v ? 'Укажите дату и время' : null),
      time: (v, all) => (all.scheduleType === 'DAILY' && !/^\d{2}:\d{2}/.test(v) ? 'Время ЧЧ:ММ' : null),
      items: {
        sku: v => (v.trim() ? null : 'Артикул'),
        quantity: v => (Number(v) >= 1 ? null : 'От 1')
      }
    }
  });

  const toDto = (v: FormValues): ServiceOrderTaskDto => ({
    name: v.name.trim(),
    enabled: v.enabled,
    statusId: Number(v.statusId),
    items: v.items.map(i => ({
      sku: i.sku.trim(),
      quantity: Number(i.quantity),
      price: i.price === '' ? null : Number(i.price)
    })),
    scheduleType: v.scheduleType,
    runAt: v.scheduleType === 'ONCE' && v.runAt ? dayjs(v.runAt).toISOString() : null,
    time: v.scheduleType === 'DAILY' ? v.time.slice(0, 5) : null,
    weekdays: v.scheduleType === 'DAILY' ? v.weekdays.map(Number) : []
  });

  const save = useMutation({
    mutationFn: (dto: ServiceOrderTaskDto) =>
      task ? serviceOrdersApi.update(task.id, dto) : serviceOrdersApi.create(dto),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: KEY });
      onClose();
    },
    onError: e => form.setErrors(getFieldErrors(e)),
    meta: { successMessage: task ? 'Сервисная заявка сохранена' : 'Сервисная заявка создана' }
  });
  const check = useMutation({
    mutationFn: () =>
      serviceOrdersApi.resolve(
        form.values.items
          .filter(i => i.sku.trim())
          .map(i => ({
            sku: i.sku.trim(),
            quantity: Number(i.quantity) || 1,
            price: i.price === '' ? null : Number(i.price)
          }))
      ),
    onSuccess: setResolved
  });

  return (
    <form onSubmit={form.onSubmit(v => save.mutate(toDto(v)))}>
      <Stack gap="sm">
        <TextInput
          label="Название"
          placeholder="Например: ежедневный пробник"
          data-autofocus
          {...form.getInputProps('name')}
        />
        <Select
          label="Статус заявки в CRM"
          placeholder={statuses.data?.length ? 'Выберите статус' : 'Импортируйте статусы: SalesDrive CRM → Справочники'}
          data={statuses.data ?? []}
          searchable
          {...form.getInputProps('statusId')}
        />

        <Input.Wrapper
          label="Товары"
          description="По артикулу: название и цена берутся из базы товаров; цену можно задать свою"
        >
          <Stack gap={6} mt={6}>
            {form.values.items.map((it, i) => {
              const r = resolved?.find(x => x.sku.toLowerCase() === it.sku.trim().toLowerCase());
              return (
                <div key={i}>
                  <Group gap="xs" align="flex-start" wrap="nowrap">
                    <TextInput
                      aria-label="Артикул"
                      placeholder="Артикул"
                      style={{ flex: 1 }}
                      {...form.getInputProps(`items.${i}.sku`)}
                      onChange={e => {
                        form.setFieldValue(`items.${i}.sku`, e.currentTarget.value);
                        setResolved(null);
                      }}
                    />
                    <NumberInput
                      aria-label="Количество"
                      placeholder="Кол-во"
                      min={1}
                      w={100}
                      suffix=" шт"
                      {...form.getInputProps(`items.${i}.quantity`)}
                    />
                    <NumberInput
                      aria-label="Цена"
                      placeholder="Цена из базы"
                      min={0}
                      decimalScale={2}
                      w={150}
                      suffix=" грн"
                      {...form.getInputProps(`items.${i}.price`)}
                    />
                    <Tooltip label="Убрать товар">
                      <ActionIcon
                        variant="subtle"
                        color="red"
                        size="lg"
                        aria-label="Убрать товар"
                        disabled={form.values.items.length === 1}
                        onClick={() => form.removeListItem('items', i)}
                      >
                        <IconTrash size={16} />
                      </ActionIcon>
                    </Tooltip>
                  </Group>
                  {r && (
                    <Text size="xs" c={r.source === 'none' ? 'orange' : 'dimmed'} mt={2}>
                      {r.source === 'none'
                        ? 'Не найден в базе - уйдёт в CRM по артикулу, цена ' + formatMoney(r.price)
                        : `${r.name} · ${formatMoney(r.price)}${r.source === 'base' ? ' · из базы товаров' : r.crmProductId ? ` · товар CRM ${r.crmProductId}` : ''}`}
                    </Text>
                  )}
                </div>
              );
            })}
            <Group gap="xs">
              <Button
                size="xs"
                variant="light"
                leftSection={<IconPlus size={14} />}
                onClick={() => form.insertListItem('items', { sku: '', quantity: 1, price: '' })}
                disabled={form.values.items.length >= 50}
              >
                Товар
              </Button>
              <Button
                size="xs"
                variant="default"
                leftSection={<IconSearch size={14} />}
                loading={check.isPending}
                onClick={() => check.mutate()}
              >
                Проверить артикулы
              </Button>
            </Group>
          </Stack>
        </Input.Wrapper>

        <Input.Wrapper label="Когда создавать">
          <SegmentedControl
            display="flex"
            mt={4}
            data={[
              { value: 'DAILY', label: 'По расписанию' },
              { value: 'ONCE', label: 'Один раз' }
            ]}
            {...form.getInputProps('scheduleType')}
          />
        </Input.Wrapper>
        {form.values.scheduleType === 'ONCE' ? (
          <DateTimePicker
            label="Дата и время"
            placeholder="Выберите"
            valueFormat="DD.MM.YYYY HH:mm"
            timePickerProps={{ format: '24h' }}
            minDate={new Date()}
            {...form.getInputProps('runAt')}
          />
        ) : (
          <>
            {/* Всегда 24 часа, независимо от языка браузера */}
            <TimePicker
              label="Время"
              format="24h"
              w={160}
              value={form.values.time}
              onChange={v => form.setFieldValue('time', v.slice(0, 5))}
              error={form.errors.time}
            />
            <Input.Wrapper label="Дни недели" description="Не выбрано - каждый день">
              <Chip.Group multiple value={form.values.weekdays} onChange={v => form.setFieldValue('weekdays', v)}>
                <Group gap={6} mt={6}>
                  {WEEKDAYS.map((d, i) => (
                    <Chip key={d} value={String(i + 1)} size="sm">
                      {d}
                    </Chip>
                  ))}
                </Group>
              </Chip.Group>
            </Input.Wrapper>
          </>
        )}
        <Switch label="Включена" {...form.getInputProps('enabled', { type: 'checkbox' })} />
        <Group justify="flex-end" mt="sm">
          <Button variant="default" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" loading={save.isPending}>
            {task ? 'Сохранить' : 'Создать'}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

function RunsTable({ task }: { task: ServiceOrderTask }) {
  const runs = useQuery({ queryKey: [...KEY, task.id, 'runs'], queryFn: () => serviceOrdersApi.runs(task.id) });
  if (runs.isError) return <QueryError error={runs.error} onRetry={() => void runs.refetch()} />;
  if (runs.data && !runs.data.length)
    return (
      <Text size="sm" c="dimmed">
        Запусков ещё не было
      </Text>
    );
  return (
    <Table fz="sm" withTableBorder striped>
      <Table.Thead>
        <Table.Tr>
          <Table.Th>Когда</Table.Th>
          <Table.Th>Результат</Table.Th>
          <Table.Th>Товары</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {(runs.data ?? []).map(r => (
          <Table.Tr key={r.id}>
            <Table.Td>
              {formatDateTime(r.createdAt)}
              {r.manual && (
                <Text size="xs" c="dimmed">
                  вручную
                </Text>
              )}
            </Table.Td>
            <Table.Td>
              {r.crmOrderId && <Badge color={r.ok ? 'teal' : 'yellow'}>Заявка CRM {r.crmOrderId}</Badge>}
              {!r.crmOrderId && !r.ok && <Badge color="red">Не создана</Badge>}
              {r.error && (
                <Text size="xs" c="red" mt={4}>
                  {r.error}
                </Text>
              )}
            </Table.Td>
            <Table.Td>
              {(r.items ?? []).map(i => (
                <Text key={i.sku} size="xs">
                  <Code>{i.sku}</Code> × {i.quantity} · {formatMoney(i.price)}
                </Text>
              ))}
            </Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

/**
 * Сервисные заявки: в указанное время сервис создаёт в SalesDrive заявку с выбранным статусом и товарами по артикулу.
 * Создание - POST /api/orders SalesDrive с тем же ключом API, статус - отдельным обновлением заявки.
 */
export function ServiceOrdersTab() {
  const { hasRole } = useAuth();
  const isAdmin = hasRole('ADMIN');
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: KEY, queryFn: serviceOrdersApi.list, refetchInterval: 30_000 });
  const statuses = useCrmStatuses();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: KEY });

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: number; enabled: boolean }) => serviceOrdersApi.update(id, { enabled }),
    onSuccess: invalidate
  });
  const run = useMutation({
    mutationFn: serviceOrdersApi.run,
    onSuccess: r => {
      void invalidate();
      if (r.ok) notify.success(`Заявка ${r.crmOrderId} создана в CRM`);
      else notify.error(new Error(r.error ?? 'Заявка не создана'), 'Сервисная заявка');
    }
  });

  const remove = useMutation({
    mutationFn: serviceOrdersApi.remove,
    onSuccess: invalidate,
    meta: { successMessage: 'Удалено' }
  });

  const edit = (task?: ServiceOrderTask) => {
    const id = modals.open({
      title: task ? `Сервисная заявка: ${task.name}` : 'Новая сервисная заявка',
      size: 'lg',
      children: <TaskForm task={task} onClose={() => modals.close(id)} />
    });
  };
  const showRuns = (task: ServiceOrderTask) =>
    modals.open({ title: `Журнал: ${task.name}`, size: 'xl', children: <RunsTable task={task} /> });
  const confirmRun = (task: ServiceOrderTask) =>
    modals.openConfirmModal({
      title: 'Создать заявку сейчас?',
      children: <Text size="sm">В CRM сразу появится заявка «{task.name}». Расписание не изменится.</Text>,
      labels: { confirm: 'Создать', cancel: 'Отмена' },
      onConfirm: () => run.mutate(task.id)
    });
  const confirmRemove = (task: ServiceOrderTask) =>
    modals.openConfirmModal({
      title: `Удалить «${task.name}»?`,
      children: <Text size="sm">Задача и её журнал удалятся. Созданные заявки в CRM останутся.</Text>,
      labels: { confirm: 'Удалить', cancel: 'Отмена' },
      confirmProps: { color: 'red' },
      onConfirm: () => remove.mutate(task.id)
    });

  const statusName = (id: number) => statuses.data?.find(s => s.value === String(id))?.label ?? `ID ${id}`;
  const meta = list.data?.meta;

  if (list.isError) return <QueryError error={list.error} onRetry={() => void list.refetch()} />;
  return (
    <Stack gap="md">
      {meta && !meta.apiKeyConfigured && (
        <Alert color="yellow" icon={<IconInfoCircle size={18} />} title="Не задан ключ API SalesDrive">
          Чтобы сервис мог создавать заявки, укажите в .env сервера <Code>SALESDRIVE_API_KEY</Code> (тот же ключ, что
          для чтения заявок, с правом на создание) и перезапустите сервис. Задачи можно настроить заранее.
        </Alert>
      )}
      <Card>
        <Group justify="space-between" mb="sm" wrap="wrap">
          <Text size="sm" c="dimmed" maw={760}>
            В указанное время сервис создаёт в CRM заявку с выбранным статусом и товарами по артикулу. Время - по{' '}
            {meta?.timezone ?? 'Europe/Kyiv'}. Если заявка не создалась - появится тикет.
          </Text>
          {isAdmin && (
            <Button leftSection={<IconCalendarPlus size={16} />} onClick={() => edit()}>
              Новая сервисная заявка
            </Button>
          )}
        </Group>
        <DataTable<ServiceOrderTask>
          minHeight={180}
          withTableBorder
          records={list.data?.items ?? []}
          fetching={list.isFetching}
          noRecordsText="Сервисных заявок нет"
          columns={[
            {
              accessor: 'name',
              title: 'Название',
              render: t => (
                <div>
                  <Text size="sm" fw={600}>
                    {t.name}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {statusName(t.statusId)}
                  </Text>
                </div>
              )
            },
            {
              accessor: 'items',
              title: 'Товары',
              render: t => (
                <Stack gap={2}>
                  {t.items.map((i, k) => (
                    <Text key={k} size="xs">
                      <Code>{i.sku}</Code> × {i.quantity}
                      {i.price !== null && i.price !== undefined ? ` · ${formatMoney(i.price)}` : ''}
                    </Text>
                  ))}
                </Stack>
              )
            },
            {
              accessor: 'schedule',
              title: 'Расписание',
              render: t => (
                <div>
                  <Text size="sm">{scheduleText(t)}</Text>
                  <Text size="xs" c="dimmed">
                    {t.enabled && t.nextRunAt ? `следующий: ${formatDateTime(t.nextRunAt)}` : 'не запланировано'}
                  </Text>
                </div>
              )
            },
            {
              accessor: 'last',
              title: 'Последний запуск',
              render: t =>
                t.lastRunAt ? (
                  <Tooltip label={t.lastError ?? `Заявка CRM ${t.lastCrmId}`} multiline maw={360} withArrow>
                    <div>
                      <Badge color={t.lastOk ? 'teal' : t.lastCrmId ? 'yellow' : 'red'} variant="light">
                        {t.lastOk
                          ? `Заявка ${t.lastCrmId}`
                          : t.lastCrmId
                            ? `Заявка ${t.lastCrmId}, без статуса`
                            : 'Ошибка'}
                      </Badge>
                      <Text size="xs" c="dimmed">
                        {formatRelative(t.lastRunAt)} · всего {t.runsCount}
                      </Text>
                    </div>
                  </Tooltip>
                ) : (
                  <Text size="xs" c="dimmed">
                    ещё не было
                  </Text>
                )
            },
            {
              accessor: 'enabled',
              title: 'Вкл.',
              render: t => (
                <Switch
                  checked={t.enabled}
                  disabled={!isAdmin || toggle.isPending}
                  aria-label={`Включить «${t.name}»`}
                  onChange={e => toggle.mutate({ id: t.id, enabled: e.currentTarget.checked })}
                />
              )
            },
            {
              accessor: 'actions',
              title: '',
              textAlign: 'right',
              render: t => (
                <Menu position="bottom-end">
                  <Menu.Target>
                    <ActionIcon variant="subtle" aria-label={`Действия: ${t.name}`}>
                      <IconDots size={18} />
                    </ActionIcon>
                  </Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Item leftSection={<IconHistory size={16} />} onClick={() => showRuns(t)}>
                      Журнал запусков
                    </Menu.Item>
                    {isAdmin && (
                      <>
                        <Menu.Item
                          leftSection={<IconPlayerPlay size={16} />}
                          onClick={() => confirmRun(t)}
                          disabled={!meta?.apiKeyConfigured}
                        >
                          Создать заявку сейчас
                        </Menu.Item>
                        <Menu.Item leftSection={<IconPencil size={16} />} onClick={() => edit(t)}>
                          Изменить
                        </Menu.Item>
                        <Menu.Divider />
                        <Menu.Item color="red" leftSection={<IconTrash size={16} />} onClick={() => confirmRemove(t)}>
                          Удалить
                        </Menu.Item>
                      </>
                    )}
                  </Menu.Dropdown>
                </Menu>
              )
            }
          ]}
        />
      </Card>
    </Stack>
  );
}
