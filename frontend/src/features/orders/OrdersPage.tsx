import { ActionIcon, Badge, Card, Group, MultiSelect, Select, Stack, Text, TextInput, Tooltip } from '@mantine/core';
import { DatePickerInput } from '@mantine/dates';
import { useDebouncedCallback } from '@mantine/hooks';
import { IconCamera, IconFilterOff, IconListCheck, IconRefresh, IconSearch } from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { DataTable } from 'mantine-datatable';
import { useState } from 'react';
import { useNavigate } from 'react-router';

import { qk } from '@/api/query-keys';
import { ordersApi, suppliersApi } from '@/api/services';
import { type Order, type OrdersQuery, TASK_STATUSES, type TaskStatus } from '@/api/types';
import { SupplierStatusBadge } from '@/features/suppliers/supplier-status';
import { EnumBadge, PageHeader, QueryError } from '@/components/ui';
import { dayjs, formatDateTime, formatMoney, orDash } from '@/lib/format';
import { FAIL_REASON, TASK_STATUS } from '@/lib/labels';
import { PAGE_SIZES, useUrlParams } from '@/lib/use-url-params';

import { useSupplierOptions } from '../suppliers/hooks';

type Param = 'supplierStatusIds' | 'taskStatus' | 'supplierId' | 'search' | 'autoOrder' | 'from' | 'to' | 'page' | 'limit';

const statusOptions = TASK_STATUSES.map(s => ({ value: s, label: TASK_STATUS[s].label }));

export default function OrdersPage() {
  const navigate = useNavigate();
  const url = useUrlParams<Param>();
  const suppliers = useSupplierOptions();

  const query: OrdersQuery = {
    taskStatus: (url.get('taskStatus')?.split(',').filter(Boolean) as TaskStatus[] | undefined) ?? undefined,
    supplierId: url.getNumber('supplierId'),
    supplierStatusIds: url.get('supplierStatusIds')?.split(',').map(Number).filter(id => Number.isInteger(id) && id > 0),
    search: url.get('search'),
    autoOrder: url.getBool('autoOrder'),
    createdFrom: url.get('from'),
    // «по» включительно: до конца выбранного дня
    createdTo: url.get('to') ? dayjs(url.get('to')).endOf('day').toISOString() : undefined,
    page: url.getNumber('page') ?? 1,
    limit: url.getNumber('limit') ?? 50
  };

  const statuses = useQuery({
    queryKey: ['suppliers', 'status-options', query.supplierId],
    queryFn: () => suppliersApi.statusOptions(query.supplierId)
  });

  const orders = useQuery({
    queryKey: qk.orders.list(query),
    queryFn: () => ordersApi.list(query),
    // Пока грузится следующая страница - показываем текущую, без «мигания» пустой таблицы
    placeholderData: keepPreviousData,
    refetchInterval: 30_000
  });

  // Поиск: поле ввода локальное, в URL (и в запрос) уходит с задержкой
  const [search, setSearch] = useState(query.search ?? '');
  const pushSearch = useDebouncedCallback((v: string) => url.set({ search: v.trim() }), 400);

  const hasFilters = Boolean(
    query.taskStatus?.length ||
    query.supplierId || query.supplierStatusIds?.length ||
    query.search ||
    query.autoOrder !== undefined ||
    query.createdFrom ||
    query.createdTo
  );

  const resetFilters = () => {
    setSearch('');
    url.set({ taskStatus: null, supplierStatusIds: null, supplierId: null, search: null, autoOrder: null, from: null, to: null });
  };

  return (
    <>
      <PageHeader
        title="Задания"
        description="Заявки из CRM, которые сервис оформляет у поставщиков"
        icon={IconListCheck}
        actions={
          <Tooltip label="Обновить список заданий">
            <ActionIcon variant="default" size="lg" onClick={() => void orders.refetch()} loading={orders.isFetching}>
              <IconRefresh size={18} />
            </ActionIcon>
          </Tooltip>
        }
      />

      <Card p="md" mb="md">
        <Group gap="sm" align="flex-end" wrap="wrap">
          <TextInput
            label="Поиск"
            placeholder="№ CRM, получатель, телефон, ТТН"
            leftSection={<IconSearch size={16} />}
            value={search}
            onChange={e => {
              setSearch(e.currentTarget.value);
              pushSearch(e.currentTarget.value);
            }}
            w={{ base: '100%', sm: 250 }}
          />
          <MultiSelect
            label="Статус"
            placeholder={query.taskStatus?.length ? undefined : 'Все'}
            data={statusOptions}
            value={query.taskStatus ?? []}
            onChange={v => url.set({ taskStatus: v.join(',') })}
            clearable
            w={{ base: '100%', sm: 220 }}
          />
          <Select
            label="Поставщик"
            placeholder="Все"
            data={suppliers.data ?? []}
            value={query.supplierId ? String(query.supplierId) : null}
            onChange={v => url.set({ supplierId: v, supplierStatusIds: null })}
            searchable
            clearable
            w={{ base: '100%', sm: 200 }}
          />
          <MultiSelect
            label="Статус у поставщика"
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
            w={{ base: '100%', sm: 270 }}
          />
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
            w={{ base: '100%', sm: 140 }}
          />
          <DatePickerInput
            type="range"
            label="Создано"
            placeholder="Период"
            valueFormat="DD.MM.YYYY"
            value={[url.get('from') ?? null, url.get('to') ?? null]}
            onChange={([from, to]) => url.set({ from, to })}
            clearable
            w={{ base: '100%', sm: 200 }}
          />
          {hasFilters && (
            <Tooltip label="Сбросить фильтры">
              <ActionIcon variant="light" color="gray" size={36} onClick={resetFilters} aria-label="Сбросить фильтры">
                <IconFilterOff size={18} />
              </ActionIcon>
            </Tooltip>
          )}
        </Group>
      </Card>

      {orders.isError ? (
        <QueryError error={orders.error} onRetry={() => void orders.refetch()} />
      ) : (
        <Card p={0}>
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
            onRowClick={({ record }) => navigate(`/orders/${record.id}`)}
            rowStyle={() => ({ cursor: 'pointer' })}
            columns={[
              {
                accessor: 'originalId',
                title: 'CRM №',
                render: o => (
                  <Text fw={600} size="sm" className="tabular-nums">
                    #{o.originalId}
                  </Text>
                )
              },
              {
                accessor: 'taskStatus',
                title: 'Статус',
                render: o => (
                  <Stack gap={2} align="flex-start">
                    <Group gap={4} wrap="nowrap">
                      {o.balanceWait ? (
                        <Tooltip label={o.blockedReason} multiline w={280} withArrow>
                          <Badge color="orange" variant="light">{o.balanceWait}</Badge>
                        </Tooltip>
                      ) : <EnumBadge value={o.taskStatus} map={TASK_STATUS} />}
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
                  <Tooltip label="Скриншоты исполнителя по заданию" withArrow>
                    <IconCamera size={16} aria-label="Скриншоты" />
                  </Tooltip>
                ),
                textAlign: 'center',
                render: o =>
                  o.screenshotCount > 0 ? (
                    <Badge size="sm" variant="light" color="gray" className="tabular-nums">
                      {o.screenshotCount}
                    </Badge>
                  ) : (
                    <Text size="sm" c="dimmed">
                      -
                    </Text>
                  )
              },
              {
                accessor: 'deliveryNumber',
                title: 'ТТН',
                render: o => (
                  <Text size="sm" ff="monospace">
                    {orDash(o.deliveryNumber)}
                  </Text>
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
