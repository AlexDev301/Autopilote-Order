import {
  Anchor,
  Badge,
  Button,
  Card,
  Group,
  Modal,
  NumberInput,
  Pagination,
  Progress,
  Select,
  SimpleGrid,
  Skeleton,
  Stack,
  Table,
  Text,
  TextInput,
  Title
} from '@mantine/core';
import { IconRefresh, IconSettings } from '@tabler/icons-react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { http } from '@/api/http';
import { QueryError } from '@/components/ui';

type Counts = {
  total: number;
  api: number;
  pdf: number;
  manual: number;
  errors: number;
  limited: number;
  repeated: number;
};
type Row = {
  id: number;
  createdAt: string;
  manual: boolean | null;
  operation: string;
  crmId: string | null;
  method: string;
  endpoint: string;
  requestPage: number | null;
  attempt: number | null;
  statusCode: number | null;
  durationMs: number | null;
  result: string;
};
type History = {
  total: Counts;
  daily: (Counts & { day: string })[];
  breakdown: (Counts & { operation: string })[];
  rows: Row[];
  limit: number;
  reserve: number;
  rotation: { days: number };
  purposes: Record<string, string>;
  rateLimit: Record<'minute' | 'hour' | 'day', { used: number; limit: number }>;
};
type Filters = {
  from: string;
  to: string;
  channel?: string;
  operation?: string;
  source?: string;
  result?: string;
  crmId?: string;
};
const kyiv = 'Europe/Kyiv';
const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: kyiv,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});
const timeFormat = new Intl.DateTimeFormat('ru-RU', {
  timeZone: kyiv,
  day: '2-digit',
  month: '2-digit',
  year: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit'
});
function preset(n: number): Filters {
  const today = dayFormat.format(new Date());
  const d = new Date(today + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - (n === 0 ? 1 : n - 1));
  const from = d.toISOString().slice(0, 10);
  return { from, to: n === 0 ? from : today };
}
const sources = [
  { value: 'auto', label: 'Автоматически' },
  { value: 'manual', label: 'Вручную' },
  { value: 'unknown', label: 'Без данных' }
];
const results = [
  { value: 'ok', label: 'Успешные' },
  { value: 'error', label: 'Все ошибки' },
  { value: '429', label: 'Лимит (429)' },
  { value: 'network', label: 'Нет ответа' },
  { value: 'pending', label: 'Без результата' },
  { value: 'repeated', label: 'Повторные попытки' }
];
const windows = [
  ['minute', '60 секунд'],
  ['hour', 'час'],
  ['day', '24 часа']
] as const;
const dateLabel = (day: string) => day.split('-').reverse().join('.');
const number = (v: number) => v.toLocaleString('ru-RU');
function Rotation({ days }: { days: number }) {
  const [value, setValue] = useState<string | number>(days);
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (n: number) => http.put('/crm/requests/rotation', { days: n }),
    onSuccess: () => {
      setOpen(false);
      void qc.invalidateQueries({ queryKey: ['crm', 'requests'] });
    },
    meta: { successMessage: 'Срок хранения обновлён' }
  });
  return (
    <>
      <Button
        variant="default"
        leftSection={<IconSettings size={16} />}
        onClick={() => {
          setValue(days);
          setOpen(true);
        }}
      >
        Хранение · {days} дн.
      </Button>
      <Modal opened={open} onClose={() => setOpen(false)} title="Хранение истории SalesDrive" centered>
        <Stack>
          <NumberInput
            label="Сколько дней хранить, включая сегодня"
            description="От 2 до 365 дней"
            min={2}
            max={365}
            allowDecimal={false}
            value={value}
            onChange={setValue}
          />
          <Text size="sm" c={Number(value) < days ? 'orange' : 'dimmed'}>
            При следующей очистке сервис удалит более старые записи без возможности восстановления. Проверка выполняется
            примерно раз в час. Последние 24 часа всегда сохраняются для подсчёта лимитов.
          </Text>
          <Button
            disabled={typeof value !== 'number' || value === days || value < 2 || value > 365}
            loading={save.isPending}
            onClick={() => save.mutate(Number(value))}
          >
            Сохранить срок хранения
          </Button>
        </Stack>
      </Modal>
    </>
  );
}

function Result({ row: r }: { row: Row }) {
  const name =
    r.result === 'pending'
      ? 'Без результата'
      : r.result === 'network'
        ? 'Нет ответа'
        : r.result === '429'
          ? '429 · лимит'
          : r.result === 'error' && r.statusCode && r.statusCode < 300
            ? `${r.statusCode} · ошибка`
            : String(r.statusCode);
  return (
    <Badge
      variant="light"
      color={r.result === 'ok' ? 'teal' : r.result === 'pending' ? 'gray' : r.result === '429' ? 'orange' : 'red'}
    >
      {name}
    </Badge>
  );
}
function Summary({
  title,
  rows,
  choose
}: {
  title: string;
  rows: (Counts & { label: string; key: string })[];
  choose: (key: string) => void;
}) {
  return (
    <Card>
      <Title order={4} mb="xs">
        {title}
      </Title>
      <Table.ScrollContainer minWidth={460} maxHeight={285}>
        <Table highlightOnHover stickyHeader fz="sm">
          <Table.Thead>
            <Table.Tr>
              {[title === 'По дням' ? 'Дата' : 'Операция', 'API', 'PDF', 'Вручную', 'Ошибки', '429'].map(h => (
                <Table.Th key={h}>{h}</Table.Th>
              ))}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map(r => (
              <Table.Tr key={r.key}>
                <Table.Td>
                  <Anchor component="button" size="sm" ta="left" onClick={() => choose(r.key)}>
                    {r.label}
                  </Anchor>
                </Table.Td>
                <Table.Td fw={600}>{number(r.api)}</Table.Td>
                <Table.Td>{r.pdf}</Table.Td>
                <Table.Td>{r.manual}</Table.Td>
                <Table.Td c={r.errors ? 'red' : undefined}>{r.errors}</Table.Td>
                <Table.Td c={r.limited ? 'orange' : undefined}>{r.limited}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </Card>
  );
}
export function RequestHistory() {
  const [filters, setFilters] = useState<Filters>(() => preset(1));
  const [page, setPage] = useState(1);
  const change = (patch: Partial<Filters>) => {
    setFilters(f => ({ ...f, ...patch }));
    setPage(1);
  };
  const valid = Boolean(
    filters.from &&
    filters.to &&
    filters.from <= filters.to &&
    filters.from >= '2000-01-01' &&
    filters.to < '2100-01-01' &&
    Date.parse(filters.to) - Date.parse(filters.from) < 366 * 86400000
  );
  const query = useQuery<History>({
    queryKey: ['crm', 'requests', filters, page],
    queryFn: ({ signal }) =>
      http.get<History>('/crm/requests', { params: { ...filters, page }, signal }).then(r => r.data),
    placeholderData: keepPreviousData,
    enabled: valid,
    refetchInterval: page === 1 ? 60000 : false
  });
  const data = query.data;
  const labels = data?.purposes ?? {};
  const total = data?.total;
  return (
    <Stack gap="md">
      <Card>
        <Stack gap="sm">
          <Group justify="space-between">
            <Group gap="xs">
              <Title order={3}>Запросы SalesDrive</Title>
              <Text c="dimmed" size="sm">
                Время по Киеву
              </Text>
            </Group>
            <Group gap="xs">
              {data && <Rotation days={data.rotation.days} />}
              <Button
                variant="light"
                leftSection={<IconRefresh size={16} />}
                disabled={!valid}
                loading={query.isFetching}
                onClick={() => void query.refetch()}
              >
                Обновить
              </Button>
            </Group>
          </Group>
          <Group align="end" gap="sm">
            <TextInput
              type="date"
              label="С"
              value={filters.from}
              onChange={e => change({ from: e.currentTarget.value })}
            />
            <TextInput
              type="date"
              label="По"
              value={filters.to}
              onChange={e => change({ to: e.currentTarget.value })}
            />
            <Group gap={4}>
              {(
                [
                  [1, 'Сегодня'],
                  [0, 'Вчера'],
                  [7, '7 дней'],
                  [30, '30 дней']
                ] as const
              ).map(([n, label]) => {
                const range = preset(n);
                return (
                  <Button
                    key={n}
                    size="compact-sm"
                    variant={filters.from === range.from && filters.to === range.to ? 'light' : 'subtle'}
                    onClick={() => change(range)}
                  >
                    {label}
                  </Button>
                );
              })}
            </Group>
            <Button
              variant="subtle"
              color="gray"
              size="compact-sm"
              onClick={() => {
                setFilters(preset(1));
                setPage(1);
              }}
            >
              Сбросить
            </Button>
          </Group>
          {!valid && (
            <Text size="sm" c="red">
              Укажите корректный период до 366 дней.
            </Text>
          )}
          <Group gap="sm" align="end">
            <Select
              style={{ flex: '2 1 245px' }}
              label="Причина"
              placeholder="Все операции"
              clearable
              searchable
              data={Object.entries(labels).map(([value, label]) => ({ value, label }))}
              value={filters.operation ?? null}
              onChange={v => change({ operation: v ?? undefined })}
            />
            <Select
              style={{ flex: '1 1 145px' }}
              label="Канал"
              placeholder="Все каналы"
              clearable
              data={[
                { value: 'api', label: 'API' },
                { value: 'pdf', label: 'PDF ТТН' }
              ]}
              value={filters.channel ?? null}
              onChange={v => change({ channel: v ?? undefined })}
            />
            <Select
              style={{ flex: '1 1 155px' }}
              label="Запуск"
              placeholder="Все запуски"
              clearable
              data={sources}
              value={filters.source ?? null}
              onChange={v => change({ source: v ?? undefined })}
            />
            <Select
              style={{ flex: '1 1 170px' }}
              label="Результат"
              placeholder="Все результаты"
              clearable
              data={results}
              value={filters.result ?? null}
              onChange={v => change({ result: v ?? undefined })}
            />
            <TextInput
              style={{ flex: '1 1 125px' }}
              label="Заявка CRM"
              placeholder="Номер"
              inputMode="numeric"
              maxLength={24}
              value={filters.crmId ?? ''}
              onChange={e => change({ crmId: e.currentTarget.value.replace(/\D/g, '') || undefined })}
            />
          </Group>
        </Stack>
      </Card>
      {query.isError && <QueryError error={query.error} onRetry={() => void query.refetch()} />}
      {valid && (query.isLoading || query.isPlaceholderData) && <Skeleton height={220} />}
      {valid && data && total && !query.isPlaceholderData && (
        <>
          <Card>
            <Title order={4} mb="xs">
              Текущий расход API без фильтров
            </Title>
            <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="xl">
              {windows.map(([key, label]) => {
                const { used, limit } = data.rateLimit[key];
                const pct = (100 * used) / Math.max(limit, 1);
                return (
                  <div key={key}>
                    <Group justify="space-between" mb={6}>
                      <Text size="sm">За {label}</Text>
                      <Text size="sm" fw={600}>
                        {number(used)} / {number(limit)}
                      </Text>
                    </Group>
                    <Progress value={Math.min(100, pct)} color={pct > 85 ? 'red' : pct > 65 ? 'orange' : 'brand'} />
                    <Text size="xs" c="dimmed" mt={4}>
                      Осталось {number(Math.max(0, limit - used))}
                    </Text>
                  </div>
                );
              })}
            </SimpleGrid>
            <Text mt="sm" size="xs" c="dimmed">
              Лимиты учитывают запросы этого сервиса за последние 60 секунд, час и 24 часа. В истории дни считаются с
              полуночи. PDF ТТН учитываются отдельно.
              {data.reserve > 0 && (
                <>
                  {' '}
                  Резерв для автоматики за сутки - {number(data.reserve)}. До резерва осталось{' '}
                  {number(Math.max(0, data.rateLimit.day.limit - data.rateLimit.day.used - data.reserve))}.
                </>
              )}
            </Text>
          </Card>
          <SimpleGrid cols={{ base: 2, sm: 3, lg: 6 }} spacing="sm">
            {(
              [
                ['Запросы API', total.api],
                ['PDF ТТН', total.pdf],
                ['Вручную', total.manual],
                ['Повторы', total.repeated],
                ['Ошибки', total.errors],
                ['Из них HTTP 429', total.limited]
              ] as const
            ).map(([label, v]) => (
              <Card key={label} py="sm">
                <Text size="sm" c="dimmed">
                  {label}
                </Text>
                <Text size="xl" fw={650}>
                  {number(v)}
                </Text>
              </Card>
            ))}
          </SimpleGrid>
          {total.total > 0 && (
            <SimpleGrid cols={{ base: 1, xl: 2 }}>
              <Summary
                title="По причинам"
                rows={data.breakdown.map(r => ({ ...r, key: r.operation, label: labels[r.operation] ?? r.operation }))}
                choose={operation => change({ operation })}
              />
              <Summary
                title="По дням"
                rows={data.daily.map(r => ({ ...r, key: r.day, label: dateLabel(r.day) }))}
                choose={day => change({ from: day, to: day })}
              />
            </SimpleGrid>
          )}
          <Card>
            <Group justify="space-between" mb="sm">
              <Title order={4}>История · {number(total.total)}</Title>
              <Text size="xs" c="dimmed">
                Повторы определяются по номеру попытки в очереди записи и при загрузке PDF.
              </Text>
            </Group>
            {data.rows.length === 0 ? (
              <Text c="dimmed" py="lg" ta="center">
                За выбранный период и с этими фильтрами записей нет.
              </Text>
            ) : (
              <Table.ScrollContainer minWidth={1030}>
                <Table verticalSpacing="sm" highlightOnHover fz="sm">
                  <Table.Thead>
                    <Table.Tr>
                      {[
                        'Время',
                        'Причина',
                        'Запуск',
                        'Заявка CRM',
                        'Метод и адрес',
                        'Стр.',
                        'Попытка',
                        'Ответ',
                        'Время, мс'
                      ].map(h => (
                        <Table.Th key={h}>{h}</Table.Th>
                      ))}
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {data.rows.map(r => (
                      <Table.Tr key={r.id}>
                        <Table.Td style={{ whiteSpace: 'nowrap' }}>{timeFormat.format(new Date(r.createdAt))}</Table.Td>
                        <Table.Td>{labels[r.operation] ?? r.operation}</Table.Td>
                        <Table.Td>{r.manual === null ? '-' : r.manual ? 'Вручную' : 'Авто'}</Table.Td>
                        <Table.Td>
                          {r.crmId ? (
                            <Anchor
                              component="button"
                              size="sm"
                              onClick={() => change({ crmId: r.crmId ?? undefined })}
                            >
                              #{r.crmId}
                            </Anchor>
                          ) : (
                            '-'
                          )}
                        </Table.Td>
                        <Table.Td>
                          <Text size="xs" ff="monospace">
                            {r.method} {r.endpoint}
                          </Text>
                        </Table.Td>
                        <Table.Td>{r.requestPage ?? '-'}</Table.Td>
                        <Table.Td>{r.attempt ?? '-'}</Table.Td>
                        <Table.Td>
                          <Result row={r} />
                        </Table.Td>
                        <Table.Td>{r.durationMs ?? '-'}</Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            )}
            {(total.total > data.limit || page > 1) && (
              <Group justify="center" mt="md">
                <Pagination total={Math.max(1, Math.ceil(total.total / data.limit))} value={page} onChange={setPage} />
              </Group>
            )}
          </Card>
        </>
      )}
    </Stack>
  );
}
