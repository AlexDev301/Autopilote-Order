import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Group,
  JsonInput,
  NumberInput,
  Progress,
  SegmentedControl,
  SimpleGrid,
  Skeleton,
  Stack,
  Switch,
  Table,
  Tabs,
  Text,
  Title,
  Tooltip
} from '@mantine/core';
import { DateTimePicker } from '@mantine/dates';
import { useForm } from '@mantine/form';
import { modals } from '@mantine/modals';
import {
  IconCloudDownload,
  IconHistory,
  IconDatabaseImport,
  IconDatabaseSearch,
  IconInbox,
  IconWorld,
  IconBuildingStore,
  IconPlayerPlay,
  IconPlugConnected,
  IconRefresh,
  IconSend,
  IconSettings,
  IconStethoscope,
  IconCalendarPlus,
  IconUserX
} from '@tabler/icons-react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DataTable } from 'mantine-datatable';
import { useState } from 'react';

import { qk } from '@/api/query-keys';
import { crmApi } from '@/api/services';
import {
  CRM_DICTIONARIES,
  type CrmDictionary,
  type CrmSyncStatus,
  type DictionaryImportResult,
  type OutboxItem,
  type OutboxStatus
} from '@/api/types';
import { EnumBadge, InfoGrid, JsonView, PageHeader, QueryError } from '@/components/ui';
import { useAuth } from '@/features/auth/auth-context';
import { formatDateTime, formatRelative, orDash } from '@/lib/format';
import { OUTBOX_STATUS, REFUSAL_STAGE } from '@/lib/labels';

import { RequestHistory } from './RequestHistory';
import { MarketDirectoryTab } from './MarketDirectory';
import { SitesTab } from './SitesTab';
import { ProductLookupTab } from './ProductLookupTab';
import { ServiceOrdersTab } from './ServiceOrdersTab';

export default function CrmPage() {
  const { hasRole } = useAuth();
  return (
    <>
      <PageHeader
        title="SalesDrive CRM"
        description="Получение заявок, запись статусов обратно в CRM, мониторинг отказов"
        icon={IconPlugConnected}
      />
      <Tabs defaultValue="sync" keepMounted={false}>
        <Tabs.List mb="md">
          <Tabs.Tab value="sync" leftSection={<IconCloudDownload size={16} />}>
            Синхронизация
          </Tabs.Tab>
          {hasRole('ADMIN') && (
            <Tabs.Tab value="requests" leftSection={<IconHistory size={16} />}>Журнал запросов</Tabs.Tab>
          )}
          <Tabs.Tab value="outbox" leftSection={<IconSend size={16} />}>
            Запись в CRM
          </Tabs.Tab>
          <Tabs.Tab value="refusals" leftSection={<IconUserX size={16} />}>
            Отказы
          </Tabs.Tab>
          <Tabs.Tab value="dictionaries" leftSection={<IconDatabaseImport size={16} />}>
            Справочники
          </Tabs.Tab>
          {hasRole('ADMIN') && (
            <Tabs.Tab value="sites" leftSection={<IconWorld size={16} />}>Сайты</Tabs.Tab>
          )}
          {hasRole('ADMIN') && (
            <Tabs.Tab value="markets" leftSection={<IconBuildingStore size={16} />}>Маркетплейсы</Tabs.Tab>
          )}
          <Tabs.Tab value="base" leftSection={<IconDatabaseSearch size={16} />}>
            База товаров
          </Tabs.Tab>
          <Tabs.Tab value="service" leftSection={<IconCalendarPlus size={16} />}>
            Сервисные заявки
          </Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="sync">
          <SyncTab />
        </Tabs.Panel>
        {hasRole('ADMIN') && <Tabs.Panel value="requests"><RequestHistory /></Tabs.Panel>}
        <Tabs.Panel value="outbox">
          <OutboxTab />
        </Tabs.Panel>
        <Tabs.Panel value="refusals">
          <RefusalsTab />
        </Tabs.Panel>
        <Tabs.Panel value="dictionaries">
          <DictionariesTab />
        </Tabs.Panel>
        {hasRole('ADMIN') && <Tabs.Panel value="sites"><SitesTab /></Tabs.Panel>}
        {hasRole('ADMIN') && <Tabs.Panel value="markets"><MarketDirectoryTab /></Tabs.Panel>}
        <Tabs.Panel value="base">
          <ProductLookupTab />
        </Tabs.Panel>
        <Tabs.Panel value="service">
          <ServiceOrdersTab />
        </Tabs.Panel>
      </Tabs>
    </>
  );
}

// ── Синхронизация ──────────────────────────────────────────────────────────
function SyncTab() {
  const { hasRole } = useAuth();
  const isAdmin = hasRole('ADMIN');
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey: qk.crm.syncStatus, queryFn: crmApi.syncStatus, refetchInterval: 15_000 });

  const run = useMutation({
    mutationFn: crmApi.runSync,
    onSuccess: result => {
      void queryClient.invalidateQueries({ queryKey: qk.crm.all });
      void queryClient.invalidateQueries({ queryKey: qk.orders.all });
      modals.open({ title: 'Результат синхронизации', children: <JsonView value={result} /> });
    }
  });
  const test = useMutation({
    mutationFn: crmApi.test,
    onSuccess: result =>
      modals.open({ title: 'Проверка подключения', size: 'xl', children: <JsonView value={result} maxHeight={520} /> })
  });

  if (status.isPending) return <Skeleton h={360} radius="lg" />;
  if (status.isError) return <QueryError error={status.error} onRetry={() => void status.refetch()} />;
  const s = status.data;

  return (
    <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="lg">
      <Card>
        <Group justify="space-between" mb="md">
          <Title order={3}>Состояние</Title>
          <Group gap={6}>
            <Badge color={s.configured ? 'teal' : 'red'}>{s.configured ? 'Подключено' : 'Не настроено'}</Badge>
            <Badge color={s.enabled ? 'teal' : 'gray'}>{s.enabled ? 'Опрос вкл.' : 'Опрос выкл.'}</Badge>
            {s.isRunning && <Badge color="violet">Идёт…</Badge>}
          </Group>
        </Group>
        {!s.pollerEnabledByEnv && (
          <Alert variant="light" color="yellow" mb="md">
            Фоновый опрос отключён переменной окружения на сервере - заявки приходят только при ручном запуске.
          </Alert>
        )}
        {s.lastError && (
          <Alert variant="light" color="red" mb="md" title="Последняя ошибка">
            {s.lastError}
          </Alert>
        )}
        <InfoGrid
          items={[
            { label: 'Интервал опроса', value: `${s.intervalSec} с` },
            { label: 'Курсор (с какой даты)', value: formatDateTime(s.cursor) },
            { label: 'Последний запуск', value: formatRelative(s.lastRunAt) },
            { label: 'Последний успех', value: formatRelative(s.lastSuccessAt) },
            {
              label: 'Последний прогон',
              value: `получено ${s.lastFetched ?? 0} · новых ${s.lastCreated ?? 0} · обновлено ${s.lastUpdated ?? 0}`
            },
            { label: 'Запись в CRM', value: s.writeback.enabled ? `включена (${s.writeback.mode})` : 'выключена' }
          ]}
        />
        <Text size="xs" c="dimmed" fw={500} tt="uppercase" mt="lg" mb={6}>
          Поля заявки в CRM
        </Text>
        <Group gap={6}>
          {Object.entries(s.fields).map(([k, v]) => (
            <Tooltip key={k} label={k}>
              <Badge variant="outline" color="gray" ff="monospace" tt="none">
                {v}
              </Badge>
            </Tooltip>
          ))}
        </Group>
        {isAdmin && (
          <Group mt="lg" gap="xs">
            <Button leftSection={<IconPlayerPlay size={16} />} onClick={() => run.mutate()} loading={run.isPending}>
              Синхронизировать сейчас
            </Button>
            <Button
              variant="default"
              leftSection={<IconStethoscope size={16} />}
              onClick={() => test.mutate()}
              loading={test.isPending}
            >
              Проверить подключение
            </Button>
          </Group>
        )}
      </Card>

      <Stack gap="lg">
        <RateLimitCard status={s} />
        {isAdmin && <SyncSettingsCard status={s} />}
      </Stack>
    </SimpleGrid>
  );
}

function RateLimitCard({ status }: { status: CrmSyncStatus }) {
  const windows = [
    ['minute', 'минута'],
    ['hour', 'час'],
    ['day', 'сутки']
  ] as const;
  return (
    <Card>
      <Title order={3} mb={4}>
        Лимиты SalesDrive
      </Title>
      <Text size="sm" c="dimmed" mb="md">
        Ручные запуски тоже расходуют лимит - не чаще раза в минуту
      </Text>
      <Stack gap="sm">
        {windows.map(([key, label]) => {
          const r = status.rateLimit[key];
          const pct = (r.used / Math.max(r.limit, 1)) * 100;
          return (
            <div key={key}>
              <Group justify="space-between" mb={4}>
                <Text size="sm">{label}</Text>
                <Text size="sm" className="tabular-nums" c="dimmed">
                  {r.used} / {r.limit}
                </Text>
              </Group>
              <Progress value={pct} color={pct > 85 ? 'red' : pct > 60 ? 'yellow' : 'brand'} radius="xl" />
            </div>
          );
        })}
      </Stack>
    </Card>
  );
}

function SyncSettingsCard({ status }: { status: CrmSyncStatus }) {
  const queryClient = useQueryClient();
  const form = useForm({
    initialValues: {
      enabled: status.enabled,
      intervalSec: status.intervalSec,
      extraFilters: status.extraFilters ? JSON.stringify(status.extraFilters, null, 2) : '',
      resetCursor: null as string | null
    },
    validate: {
      intervalSec: v => (v < 90 ? 'Минимум 90 секунд (лимит SalesDrive 1000 запросов/сутки)' : null),
      extraFilters: v => {
        if (!v.trim()) return null;
        try {
          const parsed: unknown = JSON.parse(v);
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? null
            : 'Нужен объект: { "statusId": [1, 2] }';
        } catch {
          return 'Некорректный JSON';
        }
      }
    }
  });

  const save = useMutation({
    mutationFn: (v: typeof form.values) =>
      crmApi.updateSyncSettings({
        enabled: v.enabled,
        intervalSec: v.intervalSec,
        extraFilters: v.extraFilters.trim() ? (JSON.parse(v.extraFilters) as Record<string, unknown>) : null,
        ...(v.resetCursor ? { resetCursor: new Date(v.resetCursor).toISOString() } : {})
      }),
    onSuccess: () => {
      form.setFieldValue('resetCursor', null);
      form.resetDirty();
      return queryClient.invalidateQueries({ queryKey: qk.crm.syncStatus });
    },
    meta: { successMessage: 'Настройки синхронизации сохранены' }
  });

  return (
    <Card>
      <Group gap="xs" mb="md">
        <IconSettings size={18} />
        <Title order={3}>Настройки опроса</Title>
      </Group>
      <form onSubmit={form.onSubmit(v => save.mutate(v))}>
        <Stack gap="sm">
          <Switch label="Опрашивать CRM по расписанию" {...form.getInputProps('enabled', { type: 'checkbox' })} />
          <NumberInput
            label="Интервал, секунд"
            min={90}
            max={86_400}
            step={30}
            {...form.getInputProps('intervalSec')}
          />
          <JsonInput
            label="Дополнительные фильтры SalesDrive"
            description='Например: { "statusId": [1, 2] }'
            placeholder="{}"
            autosize
            minRows={3}
            formatOnBlur
            {...form.getInputProps('extraFilters')}
          />
          <DateTimePicker
            label="Пересканировать с даты"
            description="Сбросит курсор: следующая синхронизация пройдёт по заявкам с этой даты"
            placeholder="Не менять"
            clearable
            valueFormat="DD.MM.YYYY HH:mm"
            timePickerProps={{ format: '24h' }}
            {...form.getInputProps('resetCursor')}
          />
          <Group justify="flex-end">
            <Button type="submit" loading={save.isPending} disabled={!form.isDirty()}>
              Сохранить
            </Button>
          </Group>
        </Stack>
      </form>
    </Card>
  );
}

// ── Очередь записи в CRM ───────────────────────────────────────────────────
function OutboxTab() {
  const { hasRole } = useAuth();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<OutboxStatus | 'ALL'>('ALL');
  const [page, setPage] = useState(1);
  const query = { status: status === 'ALL' ? undefined : status, page, limit: 50 };
  const outbox = useQuery({
    queryKey: qk.crm.outbox(query),
    queryFn: () => crmApi.outbox(query),
    placeholderData: keepPreviousData,
    refetchInterval: 20_000
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: qk.crm.all });
  const retry = useMutation({
    mutationFn: crmApi.retryOutbox,
    onSuccess: invalidate,
    meta: { successMessage: 'Поставлено на повтор' }
  });
  const flush = useMutation({
    mutationFn: crmApi.flushOutbox,
    onSuccess: invalidate,
    meta: { successMessage: 'Очередь отправлена' }
  });
  const resendAll = useMutation({
    mutationFn: crmApi.resendAll,
    onSuccess: invalidate,
    meta: { successMessage: 'Поставлено в очередь заново' }
  });

  const counts = outbox.data?.counts ?? {};

  return (
    <Stack gap="md">
      <Group justify="space-between">
        <SegmentedControl
          value={status}
          onChange={v => {
            setStatus(v as OutboxStatus | 'ALL');
            setPage(1);
          }}
          data={[
            { value: 'ALL', label: 'Все' },
            ...(Object.keys(OUTBOX_STATUS) as OutboxStatus[]).map(s => ({
              value: s,
              label: `${OUTBOX_STATUS[s].label}${counts[s] ? ` · ${counts[s]}` : ''}`
            }))
          ]}
        />
        {hasRole('ADMIN') && (
          <Group gap="xs">
            <Button
              variant="subtle"
              color="gray"
              onClick={() =>
                modals.openConfirmModal({
                  title: 'Записать в CRM заново?',
                  children: (
                    <Text size="sm">
                      По всем заданиям в CRM заново запишутся ID автозаказа, статус автозаказа и номер ТТН. Статус самой
                      заявки не меняется. Нужно один раз после обновления, если раньше поля в CRM не заполнялись.
                    </Text>
                  ),
                  labels: { confirm: 'Записать', cancel: 'Отмена' },
                  onConfirm: () => resendAll.mutate()
                })
              }
              loading={resendAll.isPending}
            >
              Записать всё заново
            </Button>
            <Button
              variant="default"
              leftSection={<IconRefresh size={16} />}
              onClick={() => flush.mutate()}
              loading={flush.isPending}
            >
              Отправить очередь сейчас
            </Button>
          </Group>
        )}
      </Group>
      {outbox.isError ? (
        <QueryError error={outbox.error} onRetry={() => void outbox.refetch()} />
      ) : (
        <Card p={0}>
          <DataTable<OutboxItem>
            minHeight={240}
            horizontalSpacing="md"
            records={outbox.data?.items ?? []}
            fetching={outbox.isFetching}
            totalRecords={outbox.data?.total ?? 0}
            page={page}
            onPageChange={setPage}
            recordsPerPage={50}
            paginationText={({ from, to, totalRecords }) => `${from}-${to} из ${totalRecords}`}
            noRecordsText="Очередь пуста"
            rowExpansion={{ content: ({ record }) => <JsonView value={record.data} maxHeight={240} /> }}
            columns={[
              { accessor: 'crmId', title: 'Заявка CRM', render: o => `#${o.crmId}` },
              {
                accessor: 'kind',
                title: 'Что пишем',
                render: o => (
                  <Text size="sm" ff="monospace">
                    {o.kind === 'TTN:auto' ? 'Автозамена ТТН' : o.kind === 'TTN:confirmed' ? 'Подтверждённая ТТН' : o.kind}
                  </Text>
                )
              },
              { accessor: 'status', title: 'Статус', render: o => <EnumBadge value={o.status} map={OUTBOX_STATUS} /> },
              { accessor: 'attempts', title: 'Попыток', textAlign: 'right' },
              {
                accessor: 'lastError',
                title: 'Ошибка / отправлено',
                render: o =>
                  o.lastError ? (
                    <Text size="xs" c="red" lineClamp={2}>
                      {o.lastError}
                    </Text>
                  ) : (
                    <Text size="xs" c="dimmed">
                      {o.sentAt ? formatDateTime(o.sentAt) : `след. попытка ${formatRelative(o.nextAttemptAt)}`}
                    </Text>
                  )
              },
              {
                accessor: 'actions',
                title: '',
                textAlign: 'right',
                render: o =>
                  o.status === 'FAILED' && o.kind === 'TTN:auto' ? (
                    o.orderId && <Button component="a" href={'/orders/' + o.orderId} size="compact-xs" variant="light">К заданию</Button>
                  ) : o.status === 'FAILED' &&
                  hasRole('ADMIN') && (
                    <Button
                      size="compact-xs"
                      variant="light"
                      onClick={e => {
                        e.stopPropagation();
                        retry.mutate(o.id);
                      }}
                      loading={retry.isPending && retry.variables === o.id}
                    >
                      Повторить
                    </Button>
                  )
              }
            ]}
          />
        </Card>
      )}
    </Stack>
  );
}

// ── Мониторинг отказов ─────────────────────────────────────────────────────
function RefusalsTab() {
  const { hasRole } = useAuth();
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: qk.crm.refusals, queryFn: crmApi.refusalsStatus, refetchInterval: 30_000 });
  const run = useMutation({
    mutationFn: crmApi.runRefusals,
    onSuccess: result => {
      void queryClient.invalidateQueries({ queryKey: qk.crm.refusals });
      void queryClient.invalidateQueries({ queryKey: qk.orders.all });
      modals.open({ title: 'Проверка отказов', children: <JsonView value={result} /> });
    }
  });

  if (q.isPending) return <Skeleton h={240} radius="lg" />;
  if (q.isError) return <QueryError error={q.error} onRetry={() => void q.refetch()} />;
  const r = q.data;
  const today = Object.entries(r.refusalsToday) as [keyof typeof REFUSAL_STAGE, number][];

  return (
    <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="lg">
      <Card>
        <Group justify="space-between" mb="md">
          <Title order={3}>Мониторинг отказов</Title>
          <Badge color={r.settings.enabled ? 'teal' : 'gray'}>{r.settings.enabled ? 'Включён' : 'Выключен'}</Badge>
        </Group>
        {r.lastError && (
          <Alert color="red" variant="light" mb="md">
            {r.lastError}
          </Alert>
        )}
        <InfoGrid
          items={[
            { label: 'Интервал', value: `${r.settings.intervalSec} с` },
            { label: 'Окно', value: `${r.settings.windowHours} ч` },
            {
              label: 'Статусы отказа (ID)',
              value: r.refusalStatusIds.length ? r.refusalStatusIds.join(', ') : 'не заданы'
            },
            { label: 'Последняя проверка', value: formatRelative(r.lastRunAt) },
            { label: 'По причине отказа', value: r.settings.useRejectionReason ? 'да' : 'нет' },
            { label: 'Снимать до поставщика', value: r.settings.autoCancelBeforeSupplier ? 'автоматически' : 'нет' }
          ]}
        />
        <Text size="xs" c="dimmed" mt="md">
          Изменить параметры - в разделе «Настройки».
        </Text>
        {hasRole('ADMIN') && (
          <Button
            mt="md"
            leftSection={<IconPlayerPlay size={16} />}
            onClick={() => run.mutate()}
            loading={run.isPending}
          >
            Проверить сейчас
          </Button>
        )}
      </Card>
      <Card>
        <Title order={3} mb="md">
          Отказы сегодня
        </Title>
        {today.length === 0 ? (
          <Text c="dimmed" size="sm">
            Отказов не было
          </Text>
        ) : (
          <Table>
            <Table.Tbody>
              {today.map(([stage, n]) => (
                <Table.Tr key={stage}>
                  <Table.Td>{REFUSAL_STAGE[stage] ?? stage}</Table.Td>
                  <Table.Td ta="right" fw={700} className="tabular-nums">
                    {n}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
      </Card>
    </SimpleGrid>
  );
}

// ── Импорт справочников ────────────────────────────────────────────────────
const DICTIONARY_LABEL: Record<CrmDictionary, string> = {
  paymentMethods: 'Способы оплаты',
  deliveryMethods: 'Способы доставки',
  statuses: 'Статусы заявок'
};

function DictionariesTab() {
  const { hasRole } = useAuth();
  const queryClient = useQueryClient();
  const [what, setWhat] = useState<CrmDictionary[]>([...CRM_DICTIONARIES]);
  const [result, setResult] = useState<DictionaryImportResult | null>(null);
  const taskStatuses = useQuery({ queryKey: qk.crm.taskStatuses, queryFn: crmApi.taskStatuses });

  const importMut = useMutation({
    mutationFn: () => crmApi.importDictionaries(what),
    onSuccess: data => {
      setResult(data);
      void queryClient.invalidateQueries({ queryKey: ['dictionaries'] });
      void queryClient.invalidateQueries({ queryKey: qk.settings.all });
    }
  });

  return (
    <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="lg">
      <Card>
        <Group gap="xs" mb={4}>
          <IconInbox size={18} />
          <Title order={3}>Загрузить из CRM</Title>
        </Group>
        <Text size="sm" c="dimmed" mb="md">
          Чтобы не вводить ID вручную: способы оплаты/доставки и статусы подтянутся из SalesDrive. Каждый справочник - 1
          запрос из лимита.
        </Text>
        <Checkbox.Group value={what} onChange={v => setWhat(v as CrmDictionary[])}>
          <Stack gap="xs">
            {CRM_DICTIONARIES.map(d => (
              <Checkbox key={d} value={d} label={DICTIONARY_LABEL[d]} />
            ))}
          </Stack>
        </Checkbox.Group>
        {hasRole('ADMIN') && (
          <Button
            mt="md"
            leftSection={<IconDatabaseImport size={16} />}
            disabled={what.length === 0}
            loading={importMut.isPending}
            onClick={() => importMut.mutate()}
          >
            Загрузить
          </Button>
        )}
        {result && (
          <Table mt="md">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Справочник</Table.Th>
                <Table.Th ta="right">Всего</Table.Th>
                <Table.Th ta="right">Новых</Table.Th>
                <Table.Th ta="right">Обновлено</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {(Object.entries(result) as [CrmDictionary, NonNullable<DictionaryImportResult[CrmDictionary]>][]).map(
                ([name, r]) => (
                  <Table.Tr key={name}>
                    <Table.Td>{DICTIONARY_LABEL[name]}</Table.Td>
                    {'error' in r ? (
                      <Table.Td colSpan={3} c="red">
                        {r.error}
                      </Table.Td>
                    ) : (
                      <>
                        <Table.Td ta="right">{r.total}</Table.Td>
                        <Table.Td ta="right">{r.created}</Table.Td>
                        <Table.Td ta="right">{r.updated}</Table.Td>
                      </>
                    )}
                  </Table.Tr>
                )
              )}
            </Table.Tbody>
          </Table>
        )}
      </Card>

      <Card>
        <Title order={3} mb={4}>
          Колонка статуса автозаказа
        </Title>
        {taskStatuses.data && (
          <Text size="sm" c="dimmed" mb="md">
            Поле <code>{taskStatuses.data.field ?? 'не указано'}</code>, ошибка -{' '}
            <code>{taskStatuses.data.errorField ?? 'не указано'}</code>, № заказа у поставщика -{' '}
            <code>{taskStatuses.data.supplierOrderField ?? 'не указано'}</code> (пишется, как только номер известен).
            Комментарий для поставщика читается из <code>{taskStatuses.data.supplierCommentField ?? 'не указано'}</code>
          </Text>
        )}
        {taskStatuses.isError && <QueryError mb="md" error={taskStatuses.error} />}
        <Table.ScrollContainer minWidth={420}>
          <Table>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Статус</Table.Th>
                <Table.Th>Значение в CRM</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {taskStatuses.data?.statuses.map(s => (
                <Table.Tr key={s.code}>
                  <Table.Td>
                    <Text size="sm" fw={500}>
                      {s.label}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {s.description}
                    </Text>
                  </Table.Td>
                  <Table.Td ff="monospace">{orDash(s.crmValue)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      </Card>
    </SimpleGrid>
  );
}
