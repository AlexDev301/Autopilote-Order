import {
  ActionIcon,
  Anchor,
  Badge,
  Button,
  Card,
  Chip,
  Group,
  Select,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
  Tooltip
} from '@mantine/core';
import { useDebouncedCallback } from '@mantine/hooks';
import { IconDownload, IconNote, IconPhone, IconSearch } from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { DataTable } from 'mantine-datatable';
import { useState } from 'react';
import { Link } from 'react-router';

import { qk } from '@/api/query-keys';
import { analyticsApi } from '@/api/services';
import { CALL_STATUSES, type CallListQuery, type CallReason, type CallRow, type CallStatus } from '@/api/types';
import { QueryError } from '@/components/ui';
import { formatDateTime, formatMoney } from '@/lib/format';
import { CALL_REASON, CALL_STATUS, TASK_STATUS } from '@/lib/labels';
import { PAGE_SIZES, useUrlParams } from '@/lib/use-url-params';
import { notifications } from '@mantine/notifications';

import { callStatusOptions, openCallModal, useSetCall } from './call-hooks';
import { browserTz, type Period } from './period';

type Param = 'callStatus' | 'reason' | 'q' | 'all' | 'page' | 'limit';

/** По умолчанию - кому ещё нужно позвонить */
const OPEN: CallStatus[] = ['TO_CALL', 'NO_ANSWER'];

/**
 * Обзвон: заказы, по которым нужно связаться с покупателем (нет товара, другая цена, отметка оператора).
 * Статус звонка меняется прямо в таблице, заметка - в окне. Список можно выгрузить в CSV (Excel).
 */
export function CallsTab({ period, supplierId }: { period: Period; supplierId?: number }) {
  const url = useUrlParams<Param>();
  const rawStatus = url.get('callStatus');
  const callStatus: CallStatus[] =
    rawStatus === 'any' ? [] : ((rawStatus?.split(',').filter(Boolean) as CallStatus[] | undefined) ?? OPEN);
  // По умолчанию - все пометки (те, кому не дозвонились вчера, тоже нужны); «period» - только за выбранный период
  const onlyPeriod = url.get('all') === 'period';
  const [search, setSearch] = useState(url.get('q') ?? '');
  const setQ = useDebouncedCallback((v: string) => url.set({ q: v.trim() || null }), 350);

  const query: CallListQuery = {
    ...(onlyPeriod ? { from: period.from.toISOString(), to: period.to.toISOString() } : { all: '1' }),
    tz: browserTz(),
    supplierId,
    callStatus,
    reason: url.get('reason') as CallReason | undefined,
    q: url.get('q'),
    page: url.getNumber('page') ?? 1,
    limit: url.getNumber('limit') ?? 50
  };
  const list = useQuery({
    queryKey: qk.analytics.calls(query),
    queryFn: () => analyticsApi.calls(query),
    placeholderData: keepPreviousData
  });
  const setCall = useSetCall();
  const [downloading, setDownloading] = useState(false);

  const download = async () => {
    setDownloading(true);
    try {
      const blob = await analyticsApi.callsCsv(query);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `obzvon-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch {
      notifications.show({ color: 'red', message: 'Не удалось выгрузить список' });
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Stack gap="md">
      <Card p="sm">
        <Stack gap="sm">
          <Group justify="space-between" wrap="wrap" gap="sm">
            <Chip.Group
              multiple
              value={callStatus}
              onChange={v => url.set({ callStatus: v.length ? v.join(',') : 'any' })}
            >
              <Group gap={6}>
                {CALL_STATUSES.map(s => (
                  <Chip key={s} value={s} size="xs" color={CALL_STATUS[s].color} variant="light">
                    {CALL_STATUS[s].label}
                  </Chip>
                ))}
              </Group>
            </Chip.Group>
            <Button
              variant="default"
              size="xs"
              leftSection={<IconDownload size={14} />}
              loading={downloading}
              onClick={() => void download()}
              disabled={!list.data?.total}
            >
              CSV для обзвона
            </Button>
          </Group>
          <Group gap="sm" wrap="wrap">
            <SegmentedControl
              size="xs"
              value={onlyPeriod ? 'period' : 'all'}
              onChange={v => url.set({ all: v === 'period' ? 'period' : null })}
              data={[
                { value: 'all', label: 'Все пометки' },
                { value: 'period', label: 'Помечены за период' }
              ]}
            />
            <Select
              size="xs"
              placeholder="Любая причина"
              clearable
              w={200}
              data={Object.entries(CALL_REASON).map(([value, label]) => ({ value, label }))}
              value={url.get('reason') ?? null}
              onChange={v => url.set({ reason: v })}
            />
            <TextInput
              size="xs"
              w={180}
              placeholder="Номер заказа CRM"
              leftSection={<IconSearch size={14} />}
              value={search}
              onChange={e => {
                setSearch(e.currentTarget.value);
                setQ(e.currentTarget.value);
              }}
            />
          </Group>
        </Stack>
      </Card>

      {list.isError ? (
        <QueryError error={list.error} onRetry={() => void list.refetch()} />
      ) : (
        <Card p={0}>
          <DataTable<CallRow>
            minHeight={260}
            verticalSpacing="sm"
            highlightOnHover
            records={list.data?.items ?? []}
            fetching={list.isFetching}
            totalRecords={list.data?.total ?? 0}
            page={query.page ?? 1}
            onPageChange={p => url.set({ page: p })}
            recordsPerPage={query.limit ?? 50}
            recordsPerPageOptions={PAGE_SIZES}
            onRecordsPerPageChange={l => url.set({ limit: l })}
            recordsPerPageLabel="На странице"
            paginationText={({ from, to, totalRecords }) => `${from}-${to} из ${totalRecords}`}
            noRecordsText={callStatus.join() === OPEN.join() ? 'Звонить никому не нужно' : 'Ничего не найдено'}
            columns={[
              {
                accessor: 'originalId',
                title: 'Заказ',
                width: 120,
                render: r => (
                  <Stack gap={2}>
                    <Anchor component={Link} to={`/orders/${r.id}`} fw={600} size="sm">
                      #{r.originalId}
                    </Anchor>
                    <Text size="xs" c="dimmed">
                      {TASK_STATUS[r.taskStatus].label}
                    </Text>
                  </Stack>
                )
              },
              {
                accessor: 'buyer',
                title: 'Покупатель',
                width: 220,
                render: r => (
                  <Stack gap={2}>
                    <Text size="sm">{r.buyerName ?? '-'}</Text>
                    {r.phone && (
                      <Group gap={4} wrap="nowrap">
                        <Anchor href={`tel:+${r.phone.replace(/\D/g, '')}`} size="sm" ff="monospace">
                          {formatPhone(r.phone)}
                        </Anchor>
                        <Tooltip label="Позвонить">
                          <ActionIcon
                            component="a"
                            href={`tel:+${r.phone.replace(/\D/g, '')}`}
                            size="sm"
                            variant="subtle"
                            aria-label="Позвонить"
                          >
                            <IconPhone size={14} />
                          </ActionIcon>
                        </Tooltip>
                      </Group>
                    )}
                  </Stack>
                )
              },
              {
                accessor: 'items',
                title: 'Товар',
                render: r => (
                  <Stack gap={2}>
                    {r.items.map(i => (
                      <Text key={i.id} size="sm" c={i.missing ? undefined : 'dimmed'} fw={i.missing ? 600 : undefined}>
                        {i.name}
                        {i.variant && ` (${i.variant})`} x{i.quantity}
                        {i.missing && (
                          <Badge ml={6} size="xs" color="orange" variant="light">
                            нет
                          </Badge>
                        )}
                      </Text>
                    ))}
                    <Text size="xs" c="dimmed">
                      {r.supplier?.name ?? 'Поставщик не определён'}
                      {r.paymentAmount ? ` · ${formatMoney(r.paymentAmount)}` : ''}
                    </Text>
                  </Stack>
                )
              },
              {
                accessor: 'callReason',
                title: 'Причина',
                width: 170,
                render: r => (
                  <Stack gap={2}>
                    <Text size="sm">{r.callReason ? CALL_REASON[r.callReason] : '-'}</Text>
                    <Text size="xs" c="dimmed">
                      {formatDateTime(r.callMarkedAt)}
                    </Text>
                  </Stack>
                )
              },
              {
                accessor: 'callStatus',
                title: 'Звонок',
                width: 200,
                render: r => (
                  <Stack gap={4}>
                    <Select
                      size="xs"
                      allowDeselect={false}
                      data={callStatusOptions}
                      value={r.callStatus}
                      aria-label={`Статус звонка по заказу ${r.originalId}`}
                      onChange={v =>
                        v && v !== r.callStatus && setCall.mutate({ id: r.id, dto: { callStatus: v as CallStatus } })
                      }
                    />
                    <Group gap={4} wrap="nowrap" align="flex-start">
                      <ActionIcon
                        size="sm"
                        variant="subtle"
                        aria-label="Заметка"
                        onClick={() =>
                          openCallModal({
                            id: r.id,
                            title: `Обзвон: заказ #${r.originalId}`,
                            status: r.callStatus,
                            note: r.callNote
                          })
                        }
                      >
                        <IconNote size={14} />
                      </ActionIcon>
                      <Text size="xs" c={r.callNote ? undefined : 'dimmed'} lineClamp={2}>
                        {r.callNote ?? 'Добавить заметку'}
                      </Text>
                    </Group>
                    {r.callUpdatedAt && (
                      <Text size="10px" c="dimmed">
                        {r.callUpdatedBy?.replace(/^user:/, '')}, {formatDateTime(r.callUpdatedAt)}
                      </Text>
                    )}
                  </Stack>
                )
              }
            ]}
          />
        </Card>
      )}
    </Stack>
  );
}

/** 380671234567 -> +38 067 123 45 67 */
function formatPhone(p: string) {
  const d = p.replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('380'))
    return `+38 ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8, 10)} ${d.slice(10)}`;
  return p;
}
