import {
  ActionIcon,
  Badge,
  Button,
  Card,
  Center,
  Drawer,
  Group,
  Indicator,
  MultiSelect,
  Select,
  Stack,
  Text,
  TextInput,
  Tooltip
} from '@mantine/core';
import { DatePickerInput } from '@mantine/dates';
import { useDebouncedCallback, useElementSize } from '@mantine/hooks';
import {
  IconCamera,
  IconAdjustmentsHorizontal,
  IconFilterOff,
  IconListCheck,
  IconRefresh,
  IconSearch
} from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { DataTable } from 'mantine-datatable';
import { useState } from 'react';
import { useNavigate } from 'react-router';

import { qk } from '@/api/query-keys';
import { dictionariesApi, ordersApi, settingsApi, suppliersApi } from '@/api/services';
import { type DictionaryItem, type Order, type OrdersQuery, TASK_STATUSES } from '@/api/types';
import { useCurrentUser } from '@/features/auth/auth-context';
import { SupplierStatusBadge } from '@/features/suppliers/supplier-status';
import { EnumBadge, PageHeader, QueryError } from '@/components/ui';
import { dayjs, formatDateTime, formatMoney, orDash } from '@/lib/format';
import { FAIL_REASON, TASK_STATUS } from '@/lib/labels';
import { PAGE_SIZES, useUrlParams } from '@/lib/use-url-params';

import { useSupplierOptions } from '../suppliers/hooks';

import { CrmLabel, RefusalBadge } from './OrderStatus';
import { useBulkOrders } from './useBulkOrders';
import { OrderTotals } from './OrderTotals';

const numberList = (value?: string) =>
  value
    ?.split(',')
    .map(Number)
    .filter(id => Number.isInteger(id) && id > 0);
const methodOptions = (items: DictionaryItem[] = []) =>
  items.map(item => ({
    value: String(item.id),
    label: item.name + (item.isActive ? '' : ' (архив)')
  }));

const fields = [
  'ttnChange',
  'deliveryMethodIds',
  'paymentMethodIds',
  'supplierStatusIds',
  'taskStatus',
  'supplierId',
  'search',
  'autoOrder',
  'from',
  'to',
  'page',
  'limit'
] as const;
const statusOptions = [
  ...TASK_STATUSES.map(s => ({ value: s, label: TASK_STATUS[s].label })),
  { value: 'TTN_CHANGED', label: 'ТТН изменена' },
  { value: 'REFUSED', label: 'Отказ покупателя' },
  { value: 'WAITING_TOP_UP', label: 'Ожидание пополнения' }
];

export default function OrdersPage() {
  const navigate = useNavigate();
  const user = useCurrentUser();
  const url = useUrlParams(`autoorder.orders.filters.v1.${user.id}`, fields);
  const settings = useQuery({ queryKey: qk.settings.all, queryFn: settingsApi.get });
  const showTotals = settings.data?.orderView?.showTotals === true;
  const suppliers = useSupplierOptions();

  const query: OrdersQuery = {
    includeTotals: showTotals,
    ttnChange: url.get('ttnChange') as OrdersQuery['ttnChange'],
    taskStatus: url.get('taskStatus')?.split(',').filter(Boolean) as OrdersQuery['taskStatus'],
    supplierId: url.getNumber('supplierId'),
    supplierStatusIds: numberList(url.get('supplierStatusIds')),
    deliveryMethodIds: numberList(url.get('deliveryMethodIds')),
    paymentMethodIds: numberList(url.get('paymentMethodIds')),
    search: url.get('search'),
    autoOrder: url.getBool('autoOrder'),
    createdFrom: url.get('from'),
    // «по» включительно: до конца выбранного дня
    createdTo: url.get('to') ? dayjs(url.get('to')).endOf('day').toISOString() : undefined,
    page: url.getNumber('page') ?? 1,
    limit: url.getNumber('limit') ?? 50
  };

  const [opened, setOpened] = useState(false);
  const [activeMethod, setActiveMethod] = useState<'delivery' | 'payment' | null>(null);
  const methodDropdown = (method: 'delivery' | 'payment') => ({
    dropdownOpened: activeMethod === method,
    openOnFocus: false,
    onDropdownOpen: () => setActiveMethod(method),
    onDropdownClose: () => setActiveMethod(current => (current === method ? null : current)),
    onOptionSubmit: () => setActiveMethod(null)
  });
  const closeFilters = () => {
    setActiveMethod(null);
    setOpened(false);
  };
  const { ref, width } = useElementSize<HTMLDivElement>();
  const delivery = useQuery({
    queryKey: qk.dictionaries.delivery,
    queryFn: dictionariesApi.deliveryMethods,
    enabled: opened
  });
  const payment = useQuery({
    queryKey: qk.dictionaries.payment,
    queryFn: dictionariesApi.paymentMethods,
    enabled: opened
  });

  const statuses = useQuery({
    queryKey: ['suppliers', 'status-options', query.supplierId],
    queryFn: () => suppliersApi.statusOptions(query.supplierId)
  });

  const orders = useQuery({
    queryKey: qk.orders.list(query),
    queryFn: () => ordersApi.list(query),
    enabled: !settings.isPending,
    // Пока грузится следующая страница - показываем текущую, без «мигания» пустой таблицы
    placeholderData: keepPreviousData,
    refetchInterval: 15_000
  });

  // Поиск: поле ввода локальное, в URL (и в запрос) уходит с задержкой
  const [search, setSearch] = useState(query.search ?? '');
  const pushSearch = useDebouncedCallback((v: string) => url.set({ search: v.trim() }), 400);

  const bulk = useBulkOrders(query,orders.data?.items??[],orders.data?.total??0,
    orders.isPlaceholderData || search.trim()!==(query.search??''));
  const hasFilters = Boolean(
    query.ttnChange ||
    search.trim() ||
    query.deliveryMethodIds?.length ||
    query.paymentMethodIds?.length ||
    query.taskStatus?.length ||
    query.supplierId ||
    query.supplierStatusIds?.length ||
    query.search ||
    query.autoOrder !== undefined ||
    query.createdFrom ||
    query.createdTo
  );

  const resetFilters = () => {
    pushSearch.cancel();
    setSearch('');
    url.set({
      ttnChange: null,
      paymentMethodIds: null,
      deliveryMethodIds: null,
      taskStatus: null,
      supplierStatusIds: null,
      supplierId: null,
      search: null,
      autoOrder: null,
      from: null,
      to: null
    });
  };

  // Один и тот же фильтр в строке и в дополнительных настройках.
  // Вместе с обычными статусами оставляем только их заказы со сменой ТТН.
  const statusValues = [...(query.taskStatus ?? []), ...(query.ttnChange === 'ANY' ? ['TTN_CHANGED'] : [])];
  const statusFilter = (
    <MultiSelect
      label="Статус"
      placeholder={statusValues.length ? undefined : 'Все'}
      data={statusOptions}
      searchable
      styles={{ inputField: { minWidth: 14 }, pill: { flex: '0 0 auto' } }}
      value={statusValues}
      onChange={values => url.set({
        taskStatus: values.filter(v => v !== 'TTN_CHANGED').join(','),
        ttnChange: values.includes('TTN_CHANGED') ? 'ANY' : query.ttnChange === 'ANY' ? null : query.ttnChange
      })}
      clearable={statusValues.length > 1}
      w="100%"
    />
  );
  const supplierFilter = (
    <Select
      label="Поставщик"
      placeholder="Все"
      data={suppliers.data ?? []}
      value={query.supplierId ? String(query.supplierId) : null}
      onChange={v => url.set({ supplierId: v, supplierStatusIds: null })}
      searchable
      clearable
      w="100%"
    />
  );
  const supplierStatusFilter = (
    <MultiSelect
      label="Статус у поставщика"
      styles={{ inputField: { minWidth: 14 }, pill: { flex: '0 0 auto' } }}
      placeholder={query.supplierStatusIds?.length ? undefined : 'Все'}
      data={(statuses.data ?? []).map(s => ({
        value: String(s.id),
        label: query.supplierId ? s.name : `${s.supplier.name || '#' + s.supplierId} · ${s.name}`
      }))}
      value={query.supplierStatusIds?.map(String) ?? []}
      onChange={v => url.set({ supplierStatusIds: v.join(',') })}
      searchable
      clearable
      maxValues={100}
      nothingFoundMessage={statuses.isLoading ? 'Загрузка…' : 'Нет статусов'}
      error={statuses.isError ? 'Не удалось загрузить статусы' : undefined}
      w="100%"
    />
  );
  const autoFilter = (
    <Select
      label="Автозаказ"
      placeholder="Все"
      data={[
        { value: 'true', label: 'Включён' },
        { value: 'false', label: 'Выключен' }
      ]}
      value={url.get('autoOrder') ?? null}
      onChange={v => url.set({ autoOrder: v })}
      clearable
      w="100%"
    />
  );
  const dateFilter = (
    <DatePickerInput
      type="range"
      label="Создано"
      placeholder="Период"
      valueFormat="DD.MM.YYYY"
      value={[url.get('from') ?? null, url.get('to') ?? null]}
      onChange={([from, to]) => url.set({ from, to })}
      clearable
      w="100%"
    />
  );
  const extraCount = [
    query.ttnChange,
    query.deliveryMethodIds?.length,
    query.paymentMethodIds?.length,
    width < 445 && query.taskStatus?.length,
    width < 620 && query.supplierId,
    width < 825 && query.supplierStatusIds?.length,
    width < 1040 && (query.createdFrom || query.createdTo),
    width < 1220 && query.autoOrder !== undefined
  ].filter(Boolean).length;

  return (
    <>
      <PageHeader
        title="Задания"
        description="Заявки из CRM, которые сервис оформляет у поставщиков"
        icon={IconListCheck}
        actions={
          <>
            {bulk.toggleMode}
            <Tooltip label="Обновить список заданий">
              <ActionIcon variant="default" size="lg" onClick={() => void orders.refetch()} loading={orders.isFetching}>
                <IconRefresh size={18} />
              </ActionIcon>
            </Tooltip>
          </>
        }
      />

      <Card p="md" mb="md">
        <Group ref={ref} gap="xs" align="flex-end" wrap="nowrap">
          <TextInput
            label="Поиск"
            placeholder="CRM, телефон, ТТН"
            leftSection={<IconSearch size={16} />}
            value={search}
            onBlur={() => pushSearch.flush()}
            onChange={e => {
              setSearch(e.currentTarget.value);
              pushSearch(e.currentTarget.value);
            }}
            style={{ flex: '1.35 1 0', minWidth: 0 }}
          />
          {width >= 445 && (
            <div style={{ flex: statusValues.length ? '0 0 238px' : '1 1 0', minWidth: 0 }}>{statusFilter}</div>
          )}
          {width >= 620 && <div style={{ flex: '1 1 0', minWidth: 0 }}>{supplierFilter}</div>}
          {width >= 825 && <div style={{ flex: '1.3 1 0', minWidth: 0 }}>{supplierStatusFilter}</div>}
          {width >= 1040 && <div style={{ width: 222 }}>{dateFilter}</div>}
          {width >= 1220 && <div style={{ width: 134 }}>{autoFilter}</div>}
          <Tooltip label="Дополнительные фильтры">
            <div>
              <Indicator disabled={!extraCount} label={extraCount} size={16}>
                <ActionIcon
                  size={36}
                  variant={extraCount ? 'filled' : 'default'}
                  aria-label="Дополнительные фильтры"
                  aria-expanded={opened}
                  onClick={() => setOpened(true)}
                >
                  <IconAdjustmentsHorizontal size={19} />
                </ActionIcon>
              </Indicator>
            </div>
          </Tooltip>
          {width >= 1010 ? (
            <Button
              variant="light"
              color="gray"
              size="sm"
              px="xs"
              disabled={!hasFilters}
              aria-label="Сбросить фильтры"
              leftSection={<IconFilterOff size={16} />}
              onClick={resetFilters}
            >
              Сбросить
            </Button>
          ) : (
            <Tooltip label="Сбросить фильтры">
              <ActionIcon
                variant="light"
                color="gray"
                size={36}
                disabled={!hasFilters}
                onClick={resetFilters}
                aria-label="Сбросить фильтры"
              >
                <IconFilterOff size={18} />
              </ActionIcon>
            </Tooltip>
          )}
        </Group>
      </Card>

      <Drawer opened={opened} onClose={closeFilters} title="Дополнительные фильтры" position="right" size="sm">
        <Stack>
          <Select
            label="Смена ТТН"
            placeholder="Все заявки"
            value={query.ttnChange ?? null}
            onChange={v => url.set({ ttnChange:v })}
            clearable
            data={[
              {value:'ANY',label:'Все смены ТТН'},
              {value:'REVIEW',label:'Ожидает подтверждения'},
              {value:'PENDING',label:'Автозамена в очереди'},
              {value:'MANUAL',label:'Заменена вручную'},
              {value:'AUTO',label:'Заменена автоматически'},
              {value:'NEW',label:'Новая ТТН без прежнего номера'},
              {value:'NONE',label:'Без смены ТТН'}
            ]}
          />
          <MultiSelect
            {...methodDropdown('delivery')}
            label="Способ доставки"
            placeholder="Все способы доставки"
            data={methodOptions(delivery.data)}
            value={query.deliveryMethodIds?.map(String) ?? []}
            onChange={v => url.set({ deliveryMethodIds: v.join(',') })}
            error={delivery.isError ? 'Не удалось загрузить способы доставки' : undefined}
            nothingFoundMessage={delivery.isPending ? 'Загрузка…' : 'Нет способов доставки'}
            searchable
            clearable
            maxValues={100}
          />
          <MultiSelect
            {...methodDropdown('payment')}
            label="Способ оплаты"
            placeholder="Все способы оплаты"
            data={methodOptions(payment.data)}
            value={query.paymentMethodIds?.map(String) ?? []}
            onChange={v => url.set({ paymentMethodIds: v.join(',') })}
            error={payment.isError ? 'Не удалось загрузить способы оплаты' : undefined}
            nothingFoundMessage={payment.isPending ? 'Загрузка…' : 'Нет способов оплаты'}
            searchable
            clearable
            maxValues={100}
          />
          {width < 445 && statusFilter}
          {width < 620 && supplierFilter}
          {width < 825 && supplierStatusFilter}
          {width < 1040 && dateFilter}
          {width < 1220 && autoFilter}
          <Group justify="space-between">
            <Button variant="subtle" color="gray" disabled={!hasFilters} onClick={resetFilters}>
              Сбросить все
            </Button>
            <Button onClick={closeFilters}>Готово</Button>
          </Group>
        </Stack>
      </Drawer>

      {bulk.dialog}
      {orders.isError ? (
        <QueryError error={orders.error} onRetry={() => void orders.refetch()} />
      ) : (
        <Card p={0}>
          {showTotals && (orders.isPending || orders.isPlaceholderData || orders.data?.totals) && (
            <OrderTotals
              data={orders.isPlaceholderData ? undefined : orders.data?.totals}
              count={orders.isPlaceholderData ? undefined : orders.data?.total}
            />
          )}
          {bulk.toolbar}
          <DataTable<Order>
            minHeight={280}
            highlightOnHover
            verticalSpacing="sm"
            horizontalSpacing="md"
            records={orders.data?.items ?? []}
            fetching={orders.isFetching}
            totalRecords={orders.data?.total ?? 0}
            page={query.page ?? 1}
            onPageChange={p => url.set({ page: p })}
            recordsPerPage={query.limit ?? 50}
            recordsPerPageOptions={PAGE_SIZES}
            onRecordsPerPageChange={n => url.set({ limit: n })}
            recordsPerPageLabel="На странице"
            paginationText={({ from, to, totalRecords }) => `${from}-${to} из ${totalRecords}`}
            noRecordsText="Заданий не найдено"
            loadingText="Загрузка…"
            onRowClick={({ record }) => bulk.active ? bulk.toggleRow(record) : navigate(`/orders/${record.id}`)}
            rowStyle={record => ({
              cursor: 'pointer',
              backgroundColor: bulk.isSelected(record) ? 'var(--mantine-primary-color-light)' : undefined
            })}
            columns={[
              ...(bulk.active ? [bulk.column] : []),
              {
                accessor: 'originalId',
                title: 'Заявка CRM',
                render: o => (
                  <Stack gap={3} align="flex-start">
                    <Text fw={600} size="sm" className="tabular-nums">#{o.originalId}</Text>
                    <CrmLabel order={o} compact />
                  </Stack>
                )
              },
              {
                accessor: 'taskStatus',
                title: 'Задание',
                render: o => (
                  <Stack gap={2} align="flex-start" miw={172}>
                    <RefusalBadge order={o} />
                    <Group gap={4} wrap="nowrap">
                      {(o.refusedAt || o.crmRefusal) ? (
                        <Text size="xs" c="dimmed">{TASK_STATUS[o.taskStatus].label}</Text>
                      ) : o.balanceWait ? (
                        <Tooltip label={o.blockedReason} multiline w={280} withArrow>
                          <Badge color="orange" variant="light">
                            {o.balanceWait}
                          </Badge>
                        </Tooltip>
                      ) : (
                        <EnumBadge value={o.taskStatus} map={TASK_STATUS} />
                      )}
                      {o.items.some(i => (i.ownStockQty ?? 0) > 0) && (
                        <Tooltip label="Товар есть на нашем складе">
                          <Badge size="xs" color="orange" variant="outline">
                            склад
                          </Badge>
                        </Tooltip>
                      )}
                      {o.buyerRisk === 'FLAGGED' && (
                        <Tooltip label="Покупатель в чёрном списке BlackBox (не забирал наложенный платёж)">
                          <Badge size="xs" color="dark" variant="filled">
                            BlackBox
                          </Badge>
                        </Tooltip>
                      )}
                    </Group>
                    {!o.supplierTtnReview && o.supplierTtnAccepted?.from && (
                      <Tooltip label={o.supplierTtnAccepted.from + ' → ' + o.supplierTtnAccepted.to} withArrow>
                        <Badge size="sm" color="blue">{o.supplierTtnAccepted.automatic ? 'ТТН заменена автоматически' : 'ТТН заменена вручную'}</Badge>
                      </Tooltip>
                    )}
                    {o.supplierTtnReview && (
                      <Tooltip label={(o.supplierTtnReview.from || 'Нет номера') + ' → ' + o.supplierTtnReview.to} withArrow>
                        <Badge size="sm" color="orange" variant="filled">{o.ttnChange === 'PENDING' ? 'Автозамена в очереди' : o.supplierTtnReview.from ? 'ТТН изменена' : 'Новая ТТН'}</Badge>
                      </Tooltip>
                    )}
                    {o.failReason && (
                      <Text size="xs" c="red">
                        {FAIL_REASON[o.failReason]}
                      </Text>
                    )}
                  </Stack>
                )
              },
              {
                accessor: 'supplier',
                title: 'Поставщик',
                render: o =>
                  o.supplier ? (
                    <Stack gap={2} align="flex-start">
                      <Group gap={4} wrap="nowrap">
                        <Text size="sm">{o.supplier.name}</Text>
                        {o.supplierManual && (
                          <Tooltip label="Назначен вручную">
                            <Badge size="xs" variant="outline" color="gray">
                              вручную
                            </Badge>
                          </Tooltip>
                        )}
                      </Group>
                      {/* Статус заказа у поставщика (мониторинг: API или шаблон «Статус заказа») */}
                      {o.supplierStatus && (
                        <SupplierStatusBadge
                          status={o.supplierStatus}
                          color={o.supplierStatusColor}
                          at={o.supplierStatusAt ? formatDateTime(o.supplierStatusAt) : null}
                          size="xs"
                        />
                      )}
                    </Stack>
                  ) : (
                    <Text size="sm" c="orange">
                      не определён
                    </Text>
                  )
              },
              {
                accessor: 'recipientName',
                title: 'Получатель',
                render: o => (
                  <div>
                    <Text size="sm">{orDash(o.recipientName)}</Text>
                    <Text size="xs" c="dimmed">
                      {orDash(o.recipientPhone)}
                    </Text>
                  </div>
                )
              },
              {
                accessor: 'deliveryCity',
                title: 'Доставка',
                visibleMediaQuery: theme => `(min-width: ${theme.breakpoints.lg})`,
                render: o => (
                  <div>
                    <Text size="sm">{orDash(o.deliveryCity)}</Text>
                    <Text size="xs" c="dimmed" lineClamp={1}>
                      {o.deliveryBranch ?? o.deliveryAddress ?? ''}
                    </Text>
                  </div>
                )
              },
              {
                accessor: 'paymentAmount',
                title: 'Сумма',
                textAlign: 'right',
                render: o => <span className="tabular-nums">{formatMoney(o.paymentAmount)}</span>
              },
              {
                accessor: 'supplierCharged',
                title: (
                  <Tooltip label="Сколько списано с баланса в кабинете поставщика (от исполнителя)" withArrow>
                    <span>Списано</span>
                  </Tooltip>
                ),
                textAlign: 'right',
                render: o =>
                  o.supplierCharged !== null ? (
                    <Tooltip
                      label={
                        o.supplierBalance !== null
                          ? `Баланс после: ${formatMoney(o.supplierBalance)}`
                          : 'Баланс не передан'
                      }
                      withArrow
                    >
                      <Text size="sm" c="red.7" className="tabular-nums">
                        −{formatMoney(o.supplierCharged)}
                      </Text>
                    </Tooltip>
                  ) : (
                    <Text size="sm" c="dimmed">
                      -
                    </Text>
                  )
              },
              {
                accessor: 'screenshotCount',
                title: (
                  <Center>
                    <Tooltip label="Скриншоты исполнителя по заданию" withArrow>
                      <IconCamera size={16} aria-label="Скриншоты" />
                    </Tooltip>
                  </Center>
                ),
                textAlign: 'center',
                render: o => (
                  <Center>
                    {o.screenshotCount > 0 ? (
                      <Badge size="md" color="gray" miw={28} w="max-content" px={6} className="tabular-nums" style={{ flexShrink: 0 }}>
                        {o.screenshotCount}
                      </Badge>
                    ) : (
                      <Text size="sm" c="dimmed">-</Text>
                    )}
                  </Center>
                )
              },
              {
                accessor: 'deliveryNumber',
                title: 'ТТН',
                render: o => (
                  <Stack gap={2}>
                    <Text size="sm" ff="monospace">{orDash(o.deliveryNumber)}</Text>
                    {o.supplierTtnReview && <Text size="sm" ff="monospace" fw={600} c="orange">→ {o.supplierTtnReview.to}</Text>}
                  </Stack>
                )
              },
              {
                accessor: 'createdAt',
                title: 'Создано',
                visibleMediaQuery: theme => `(min-width: ${theme.breakpoints.md})`,
                render: o => (
                  <Text size="sm" c="dimmed" className="tabular-nums">
                    {formatDateTime(o.createdAt)}
                  </Text>
                )
              }
            ]}
          />
        </Card>
      )}
    </>
  );
}
