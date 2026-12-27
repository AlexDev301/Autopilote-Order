import {
  ActionIcon,
  Anchor,
  Button,
  Card,
  Group,
  Image,
  Menu,
  MultiSelect,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Tooltip
} from '@mantine/core';
import { DatePickerInput } from '@mantine/dates';
import { useDebouncedCallback } from '@mantine/hooks';
import { modals } from '@mantine/modals';
import { IconChecks, IconTrash, IconChevronDown, IconFilterOff, IconSearch, IconTicket } from '@tabler/icons-react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DataTable } from 'mantine-datatable';
import { useState } from 'react';
import { Link } from 'react-router';

import { qk } from '@/api/query-keys';
import { ticketsApi } from '@/api/services';
import type { Ticket, TicketSeverity, TicketSource, TicketsQuery, TicketStatus } from '@/api/types';
import { EnumBadge, PageHeader, QueryError } from '@/components/ui';
import { useAuth } from '@/features/auth/auth-context';
import { dayjs, formatDateTime, formatRelative } from '@/lib/format';
import { SEVERITY, TASK_STATUS, TICKET_SOURCE, TICKET_STATUS, toSelectData } from '@/lib/labels';
import { PAGE_SIZES, useUrlParams } from '@/lib/use-url-params';

import { useSupplierOptions } from '../suppliers/hooks';

type Param =
  | 'status'
  | 'severity'
  | 'source'
  | 'kind'
  | 'order'
  | 'hasOrder'
  | 'supplierId'
  | 'search'
  | 'from'
  | 'to'
  | 'page'
  | 'limit';

const list = <T extends string>(v: string | undefined) => (v ? (v.split(',').filter(Boolean) as T[]) : undefined);

export default function TicketsPage() {
  const url = useUrlParams<Param>();
  const suppliers = useSupplierOptions();
  const kinds = useQuery({ queryKey: [...qk.tickets.all, 'kinds'], queryFn: ticketsApi.kinds, staleTime: Infinity });
  const query: TicketsQuery = {
    status: list<TicketStatus>(url.get('status')),
    severity: list<TicketSeverity>(url.get('severity')),
    source: url.get('source') as TicketSource | undefined,
    kind: list<string>(url.get('kind')),
    crmId: url.get('order'),
    hasOrder: url.get('hasOrder') as 'yes' | 'no' | undefined,
    supplierId: url.getNumber('supplierId'),
    search: url.get('search'),
    createdFrom: url.get('from'),
    // «по» включительно: до конца выбранного дня
    createdTo: url.get('to') ? dayjs(url.get('to')).endOf('day').toISOString() : undefined,
    page: url.getNumber('page') ?? 1,
    limit: url.getNumber('limit') ?? 50
  };
  const tickets = useQuery({
    queryKey: qk.tickets.list(query),
    queryFn: () => ticketsApi.list(query),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000
  });

  const { hasRole } = useAuth();
  const queryClient = useQueryClient();
  // Выбор ограничен одной страницей и текущими фильтрами.
  const scope = JSON.stringify(query);
  const [selection, select] = useState<{ scope: string; ids: number[] } | null>(null);
  const active = selection?.scope === scope;
  if (selection && !active) select(null);
  const selected =
    active && !tickets.isPlaceholderData ? (tickets.data?.items ?? []).filter(t => selection.ids.includes(t.id)) : [];
  const bulk = useMutation({
    mutationFn: ticketsApi.bulk,
    onSuccess: (_, payload) => {
      select(null);
      if (payload.action === 'DELETE' && (query.page ?? 1) > 1 && tickets.data?.items.length === payload.ids.length)
        url.set({ page: (query.page ?? 1) - 1 });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: qk.tickets.all }),
    meta: { successMessage: 'Тикеты обновлены' }
  });
  const confirmBulk = (action: TicketStatus | 'DELETE') => {
    const ids = selected.map(t => t.id);
    if (!ids.length) return;
    const deleting = action === 'DELETE';
    modals.openConfirmModal({
      title: deleting
        ? `Удалить тикеты (${ids.length})?`
        : `Установить статус «${TICKET_STATUS[action].label}» (${ids.length})?`,
      children: (
        <Stack gap="xs">
          <Text size="sm">
            Выбраны № {ids.slice(0, 8).join(', ')}
            {ids.length > 8 && ` и ещё ${ids.length - 8}`}
          </Text>
          {deleting && <Text size="sm">Восстановить тикеты будет нельзя. Задания и файлы сохранятся.</Text>}
        </Stack>
      ),
      labels: { confirm: deleting ? 'Удалить' : 'Применить', cancel: 'Отмена' },
      confirmProps: deleting ? { color: 'red' } : {},
      onConfirm: () => bulk.mutate(deleting ? { action: 'DELETE', ids } : { action: 'STATUS', ids, status: action })
    });
  };
  const remove = useMutation({
    mutationFn: ticketsApi.remove,
    onSuccess: () => {
      if ((query.page ?? 1) > 1 && tickets.data?.items.length === 1) url.set({ page: (query.page ?? 1) - 1 });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: qk.tickets.all }),
    meta: { successMessage: 'Тикет удалён' }
  });
  const confirmRemove = (t: Ticket) =>
    modals.openConfirmModal({
      title: `Удалить тикет №${t.id}?`,
      children: (
        <Stack gap="xs">
          <Text size="sm" fw={500}>
            {t.title}
          </Text>
          <Text size="sm">Восстановить тикет будет нельзя. Задание и файлы останутся без изменений.</Text>
        </Stack>
      ),
      labels: { confirm: 'Удалить', cancel: 'Отмена' },
      confirmProps: { color: 'red' },
      onConfirm: () => remove.mutate(t.id)
    });

  // Текстовые поля - локально, в URL с задержкой (не дёргать сервер на каждую букву)
  const [search, setSearch] = useState(query.search ?? '');
  const [order, setOrder] = useState(query.crmId ?? '');
  const pushSearch = useDebouncedCallback((v: string) => url.set({ search: v.trim() }), 400);
  const pushOrder = useDebouncedCallback((v: string) => url.set({ order: v.replace(/[^\d]/g, '') }), 400);

  const hasFilters = Boolean(
    query.status ||
    query.severity ||
    query.source ||
    query.kind ||
    query.crmId ||
    query.hasOrder ||
    query.supplierId ||
    query.search ||
    query.createdFrom ||
    query.createdTo
  );
  const resetFilters = () => {
    setSearch('');
    setOrder('');
    url.set({
      status: null,
      severity: null,
      source: null,
      kind: null,
      order: null,
      hasOrder: null,
      supplierId: null,
      search: null,
      from: null,
      to: null
    });
  };
  // Быстрые наборы - самые частые запросы
  const presets: { label: string; set: Partial<Record<Param, string | null>> }[] = [
    { label: 'Открытые', set: { status: 'OPEN,PROCESSING' } },
    { label: 'Срочные', set: { status: 'OPEN,PROCESSING', severity: 'HIGH,CRITICAL' } },
    { label: 'По заказам', set: { hasOrder: 'yes', status: 'OPEN,PROCESSING' } },
    { label: 'Сайт поставщика', set: { kind: 'site', status: 'OPEN,PROCESSING' } },
    { label: 'Оплатить поставщику', set: { kind: 'payment', status: 'OPEN,PROCESSING' } }
  ];

  return (
    <>
      <PageHeader
        title="Тикеты"
        description="Ошибки исполнителя, сбои интеграций и отказы покупателей"
        icon={IconTicket}
      />

      <Card p="md" mb="md">
        {/* Сетка: поля по верху; MultiSelect с несколькими значениями растёт вниз и не сдвигает соседей */}
        <SimpleGrid cols={{ base: 1, sm: 2, md: 3, xl: 5 }} spacing="sm" verticalSpacing="sm">
          <TextInput
            label="Поиск"
            placeholder="Текст тикета, № тикета или заказа"
            leftSection={<IconSearch size={16} />}
            value={search}
            onChange={e => {
              setSearch(e.currentTarget.value);
              pushSearch(e.currentTarget.value);
            }}
          />
          <TextInput
            label="Заказ CRM №"
            placeholder="1001"
            value={order}
            onChange={e => {
              setOrder(e.currentTarget.value);
              pushOrder(e.currentTarget.value);
            }}
            inputMode="numeric"
          />
          <Select
            label="Заказ"
            placeholder="Все тикеты"
            data={[
              { value: 'yes', label: 'Только по заказам' },
              { value: 'no', label: 'Без заказа (общие)' }
            ]}
            value={query.hasOrder ?? null}
            onChange={v => url.set({ hasOrder: v })}
            clearable
          />
          <Select
            label="Поставщик"
            placeholder="Все"
            data={suppliers.data ?? []}
            value={query.supplierId ? String(query.supplierId) : null}
            onChange={v => url.set({ supplierId: v })}
            searchable
            clearable
          />
          <MultiSelect
            label="Тип"
            placeholder={query.kind?.length ? undefined : 'Любой'}
            data={(kinds.data ?? []).map(k => ({ value: k.key, label: k.label }))}
            value={query.kind ?? []}
            onChange={v => url.set({ kind: v.join(',') })}
            clearable
          />
          <MultiSelect
            label="Статус"
            placeholder={query.status?.length ? undefined : 'Все'}
            data={toSelectData(TICKET_STATUS)}
            value={(query.status as string[] | undefined) ?? []}
            onChange={v => url.set({ status: v.join(',') })}
            clearable
          />
          <MultiSelect
            label="Важность"
            placeholder={query.severity?.length ? undefined : 'Любая'}
            data={toSelectData(SEVERITY)}
            value={(query.severity as string[] | undefined) ?? []}
            onChange={v => url.set({ severity: v.join(',') })}
            clearable
          />
          <Select
            label="Источник"
            placeholder="Любой"
            data={toSelectData(TICKET_SOURCE)}
            value={query.source ?? null}
            onChange={v => url.set({ source: v })}
            clearable
          />
          <DatePickerInput
            type="range"
            label="Создан"
            placeholder="Период"
            valueFormat="DD.MM.YYYY"
            value={[url.get('from') ?? null, url.get('to') ?? null]}
            onChange={([from, to]) => url.set({ from, to })}
            clearable
          />
        </SimpleGrid>
        <Group gap={6} mt="sm">
          <Text size="xs" c="dimmed">
            Быстро:
          </Text>
          {presets.map(p => (
            <Button
              key={p.label}
              size="compact-xs"
              variant="light"
              color="gray"
              onClick={() => {
                setSearch('');
                setOrder('');
                url.set({
                  status: null,
                  severity: null,
                  source: null,
                  kind: null,
                  order: null,
                  hasOrder: null,
                  supplierId: null,
                  search: null,
                  from: null,
                  to: null,
                  ...p.set
                });
              }}
            >
              {p.label}
            </Button>
          ))}
          <Group gap="xs" ml="auto">
            {tickets.data && (
              <Text size="xs" c="dimmed">
                Найдено: {tickets.data.total}
              </Text>
            )}
            {hasFilters && (
              <Button
                size="compact-xs"
                variant="subtle"
                leftSection={<IconFilterOff size={14} />}
                onClick={resetFilters}
              >
                Сбросить фильтры
              </Button>
            )}
          </Group>
        </Group>
      </Card>

      <Group mb="sm" gap="xs">
        <Button
          size="xs"
          variant="light"
          leftSection={<IconChecks size={16} />}
          disabled={bulk.isPending || tickets.isPlaceholderData || (!tickets.data?.items.length && !active)}
          onClick={() => select(active ? null : { scope, ids: [] })}
        >
          {active ? 'Отменить выбор' : 'Выбрать тикеты'}
        </Button>
        {active && (
          <>
            <Text size="sm">
              На странице выбрано {selected.length} из {tickets.data?.items.length ?? 0}
            </Text>
            <Menu position="bottom-start">
              <Menu.Target>
                <Button
                  size="xs"
                  variant="default"
                  disabled={!selected.length || bulk.isPending}
                  rightSection={<IconChevronDown size={14} />}
                >
                  Изменить статус
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                {toSelectData(TICKET_STATUS).map(s => (
                  <Menu.Item key={s.value} onClick={() => confirmBulk(s.value as TicketStatus)}>
                    {s.label}
                  </Menu.Item>
                ))}
              </Menu.Dropdown>
            </Menu>
            {hasRole('ADMIN') && (
              <Button
                color="red"
                variant="light"
                size="xs"
                disabled={!selected.length || bulk.isPending}
                leftSection={<IconTrash size={14} />}
                onClick={() => confirmBulk('DELETE')}
              >
                Удалить выбранные
              </Button>
            )}
          </>
        )}
      </Group>
      {tickets.isError ? (
        <QueryError error={tickets.error} onRetry={() => void tickets.refetch()} />
      ) : (
        <Card p={0}>
          <DataTable<Ticket>
            minHeight={280}
            horizontalSpacing="md"
            verticalSpacing="sm"
            records={tickets.data?.items ?? []}
            {...(active && {
              selectedRecords: selected,
              onSelectedRecordsChange: (rows: Ticket[]) => select({ scope, ids: rows.map(t => t.id) }),
              isRecordSelectable: () => !bulk.isPending && !tickets.isPlaceholderData,
              allRecordsSelectionCheckboxProps: { 'aria-label': 'Выбрать все тикеты на странице' },
              getRecordSelectionCheckboxProps: (t: Ticket) => ({ 'aria-label': `Выбрать тикет №${t.id}` })
            })}
            fetching={tickets.isFetching}
            totalRecords={tickets.data?.total ?? 0}
            page={query.page ?? 1}
            onPageChange={p => url.set({ page: p })}
            recordsPerPage={query.limit ?? 50}
            recordsPerPageOptions={PAGE_SIZES}
            onRecordsPerPageChange={n => url.set({ limit: n })}
            recordsPerPageLabel="На странице"
            paginationText={({ from, to, totalRecords }) => `${from}-${to} из ${totalRecords}`}
            noRecordsText="Тикетов нет"
            rowExpansion={{
              allowMultiple: true,
              content: ({ record }) => <TicketDetails ticket={record} />
            }}
            columns={[
              {
                accessor: 'title',
                title: 'Тикет',
                render: t => (
                  <div>
                    <Text size="sm" fw={500}>
                      {t.title}
                    </Text>
                    <Text size="xs" c="dimmed">
                      #{t.id} · {TICKET_SOURCE[t.source]} · {formatRelative(t.createdAt)}
                    </Text>
                  </div>
                )
              },
              {
                accessor: 'order',
                title: 'Заявка',
                render: t =>
                  t.order ? (
                    <div>
                      <Group gap={6} wrap="nowrap">
                        <Anchor
                          component={Link}
                          to={`/orders/${t.order.id}`}
                          size="sm"
                          onClick={e => e.stopPropagation()}
                        >
                          #{t.order.originalId}
                        </Anchor>
                        {t.order.taskStatus && <EnumBadge value={t.order.taskStatus} map={TASK_STATUS} />}
                      </Group>
                      {t.order.supplier && (
                        <Text size="xs" c="dimmed">
                          {t.order.supplier.name}
                        </Text>
                      )}
                    </div>
                  ) : (
                    <Text size="sm" c="dimmed">
                      -
                    </Text>
                  )
              },
              { accessor: 'severity', title: 'Важность', render: t => <EnumBadge value={t.severity} map={SEVERITY} /> },
              {
                accessor: 'status',
                title: 'Статус',
                render: t => (
                  <Group gap="xs" wrap="nowrap">
                    <TicketStatusMenu ticket={t} />
                    {!active && hasRole('ADMIN') && (
                      <Tooltip label="Удалить тикет">
                        <ActionIcon
                          variant="subtle"
                          color="red"
                          ml="auto"
                          aria-label={`Удалить тикет №${t.id}`}
                          disabled={remove.isPending || tickets.isPlaceholderData}
                          onClick={event => {
                            event.stopPropagation();
                            confirmRemove(t);
                          }}
                        >
                          <IconTrash size={16} />
                        </ActionIcon>
                      </Tooltip>
                    )}
                  </Group>
                )
              }
            ]}
          />
        </Card>
      )}
    </>
  );
}

function TicketStatusMenu({ ticket }: { ticket: Ticket }) {
  const queryClient = useQueryClient();
  const setStatus = useMutation({
    mutationFn: (status: TicketStatus) => ticketsApi.setStatus(ticket.id, status),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: qk.tickets.all }),
    meta: { successMessage: 'Статус тикета изменён' }
  });
  const meta = TICKET_STATUS[ticket.status];

  return (
    // Клик по меню не должен раскрывать строку таблицы
    <div onClick={e => e.stopPropagation()}>
      <Menu position="bottom-start">
        <Menu.Target>
          <Button
            size="compact-xs"
            variant="light"
            color={meta.color}
            rightSection={<IconChevronDown size={12} />}
            loading={setStatus.isPending}
          >
            {meta.label}
          </Button>
        </Menu.Target>
        <Menu.Dropdown>
          {(Object.keys(TICKET_STATUS) as TicketStatus[])
            .filter(s => s !== ticket.status)
            .map(s => (
              <Menu.Item key={s} onClick={() => setStatus.mutate(s)}>
                {TICKET_STATUS[s].label}
              </Menu.Item>
            ))}
        </Menu.Dropdown>
      </Menu>
    </div>
  );
}

function TicketDetails({ ticket }: { ticket: Ticket }) {
  return (
    <Stack gap="sm" p="md" bg="var(--mantine-color-default-hover)">
      <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
        {ticket.massage || 'Без описания'}
      </Text>
      {ticket.screenshot.length > 0 && (
        <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="sm">
          {ticket.screenshot.map(sc => (
            <Anchor key={sc.id} href={sc.url} target="_blank" rel="noreferrer" title={sc.originalName}>
              <Image src={sc.url} radius="md" h={120} fit="cover" alt={sc.originalName} />
            </Anchor>
          ))}
        </SimpleGrid>
      )}
      <Text size="xs" c="dimmed">
        Создан {formatDateTime(ticket.createdAt)}
        {ticket.resolvedAt && ` · закрыт ${formatDateTime(ticket.resolvedAt)}`}
        {ticket.dedupeKey && ` · ключ ${ticket.dedupeKey}`}
      </Text>
    </Stack>
  );
}
