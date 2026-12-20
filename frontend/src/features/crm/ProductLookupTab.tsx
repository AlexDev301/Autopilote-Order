import {
  Alert,
  Badge,
  Button,
  Card,
  Code,
  Group,
  SimpleGrid,
  Skeleton,
  Stack,
  Table,
  Text,
  Textarea,
  Title,
  Tooltip
} from '@mantine/core';
import { IconDatabaseSearch, IconInfoCircle, IconPlayerPlay, IconSearch } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { qk } from '@/api/query-keys';
import { productLookupApi } from '@/api/services';
import type { ProductLookupTestRow } from '@/api/types';
import { EnumBadge, InfoGrid, QueryError, StatCard } from '@/components/ui';
import { useAuth } from '@/features/auth/auth-context';
import { formatMoney, formatRelative, orDash } from '@/lib/format';
import { BASE_STATUS } from '@/lib/labels';

/** База товаров (плагин OpenCart): состояние проверки заданий и пробный поиск артикулов */
export function ProductLookupTab() {
  const { hasRole } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: qk.productLookup.status,
    queryFn: productLookupApi.status,
    refetchInterval: 15_000
  });
  const run = useMutation({
    mutationFn: productLookupApi.run,
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: qk.productLookup.status }),
        queryClient.invalidateQueries({ queryKey: qk.orders.all })
      ]),
    meta: { successMessage: 'Проверка запущена' }
  });

  if (status.isPending) return <Skeleton h={320} radius="lg" />;
  if (status.isError) return <QueryError error={status.error} onRetry={() => void status.refetch()} />;
  const s = status.data;

  if (!s.enabled) {
    return (
      <Alert
        variant="light"
        color="gray"
        icon={<IconInfoCircle size={18} />}
        title="Проверка по базе товаров выключена"
      >
        <Stack gap="xs">
          <Text size="sm">
            Задания уходят исполнителю с артикулом из CRM и без проверки остатков на нашем складе. Чтобы включить,
            задайте на сервере переменные <Code>PRODUCT_LOOKUP_URL</Code> (адрес эндпоинта плагина вместе с{' '}
            <Code>route</Code>) и <Code>PRODUCT_LOOKUP_TOKEN</Code> (токен из настроек плагина) и перезапустите сервис.
          </Text>
          <Text size="sm">
            Как работает проверка - в README бэкенда, раздел «База товаров и остатки нашего склада».
          </Text>
        </Stack>
      </Alert>
    );
  }

  return (
    <Stack gap="lg">
      <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="md">
        <StatCard label="Ждут проверки" value={s.pending} hint="Исполнитель их пока не получает" />
        <StatCard
          label="Ждут решения"
          value={s.awaiting}
          color="orange"
          hint="по любой причине (склад, BlackBox)"
          onClick={s.awaiting ? () => navigate('/orders?taskStatus=AWAITING_DECISION') : undefined}
        />
        <StatCard label="Со своего склада" value={s.ownStock} color="indigo" hint="Исполнитель не участвует" />
      </SimpleGrid>

      <Card>
        <Group justify="space-between" mb="md">
          <Title order={3}>Подключение</Title>
          <Badge color={s.lastError ? 'red' : 'teal'}>{s.lastError ? 'Ошибка' : 'Работает'}</Badge>
        </Group>
        {s.lastError && (
          <Alert
            color="red"
            variant="light"
            mb="md"
            title={`Не удалось обратиться к базе (подряд: ${s.consecutiveFailures})`}
          >
            {s.lastError}
          </Alert>
        )}
        <InfoGrid
          items={[
            { label: 'База', value: orDash(s.url) },
            {
              label: 'Поиск',
              value: s.by === 'auto' ? 'артикул или модель' : s.by === 'sku' ? 'только артикул' : 'только модель'
            },
            { label: 'Поле остатка', value: <Code>{s.stockField}</Code> },
            { label: 'Наличие у поставщика', value: <Code>{s.supplierField}</Code> },
            {
              label: 'На решение, если',
              value: s.stockRule === 'enough' ? 'остатка хватает на заказ' : 'на складе есть хоть 1 шт.'
            },
            { label: 'Проверка', value: `каждые ${s.intervalSec} с и сразу после синхронизации` },
            { label: 'Последний запуск', value: formatRelative(s.lastRunAt) },
            { label: 'Последний успех', value: formatRelative(s.lastSuccessAt) },
            { label: 'Последний прогон', value: `заданий ${s.lastChecked}, на решение ${s.lastAwaiting}` }
          ]}
        />
        {hasRole('ADMIN') && (
          <Button
            mt="lg"
            leftSection={<IconPlayerPlay size={16} />}
            onClick={() => run.mutate()}
            loading={run.isPending}
          >
            Проверить ожидающие сейчас
          </Button>
        )}
      </Card>
      {/* Во всю ширину: в таблице результатов 5 колонок */}
      <LookupTest />
    </Stack>
  );
}

/** Пробный поиск: как сервис увидит эти артикулы из CRM */
function LookupTest() {
  const [text, setText] = useState('');
  const test = useMutation({ mutationFn: productLookupApi.test, meta: { silentError: true } });
  const values = text
    .split(/\n/)
    .map(v => v.trim())
    .filter(Boolean)
    .slice(0, 20);

  return (
    <Card>
      <Group gap="xs" mb={4}>
        <IconDatabaseSearch size={18} />
        <Title order={3}>Проверить артикулы</Title>
      </Group>
      <Text size="sm" c="dimmed" mb="md">
        По одному на строку, как они записаны в CRM (до 20). Покажет верный артикул, по которому исполнитель будет
        искать у поставщика, остаток на нашем складе и наличие у поставщика.
      </Text>
      <Textarea
        autosize
        minRows={3}
        maxRows={8}
        placeholder={'002 (OD)\nMODEL-1'}
        value={text}
        onChange={e => setText(e.currentTarget.value)}
        ff="monospace"
      />
      <Group mt="sm">
        <Button
          leftSection={<IconSearch size={16} />}
          disabled={!values.length}
          loading={test.isPending}
          onClick={() => test.mutate(values)}
        >
          Найти
        </Button>
      </Group>
      {test.isError && <QueryError mt="md" title="Не удалось выполнить поиск" error={test.error} />}
      {test.data && <TestResults rows={test.data} />}
    </Card>
  );
}

function TestResults({ rows }: { rows: ProductLookupTestRow[] }) {
  return (
    <Table.ScrollContainer minWidth={480} mt="md">
      <Table withTableBorder fz="sm">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Из CRM</Table.Th>
            <Table.Th>В базе</Table.Th>
            <Table.Th>Артикул для поставщика</Table.Th>
            <Table.Th ta="right">
              <Tooltip label="Первая положительная цена из price_cost, price_rrc, price">
                <span>Для проверки баланса</span>
              </Tooltip>
            </Table.Th>
            <Table.Th ta="right">Наш склад</Table.Th>
            <Table.Th ta="right">У поставщика</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map(r => (
            <Table.Tr key={r.query}>
              <Table.Td ff="monospace">{r.query}</Table.Td>
              <Table.Td>
                {!r.searchable ? (
                  <Tooltip label="Плагин делит запрос по запятой и точке с запятой - такой артикул найти нельзя">
                    <Badge size="sm" color="red">
                      нельзя искать
                    </Badge>
                  </Tooltip>
                ) : r.status === 'AMBIGUOUS' ? (
                  <Tooltip
                    multiline
                    maw={360}
                    style={{ whiteSpace: 'pre-line' }}
                    label={r.products.map(p => `${p.sku ?? '-'} / ${p.model ?? '-'} - ${p.name ?? ''}`).join('\n')}
                  >
                    <Badge size="sm" color="yellow">
                      несколько: {r.products.length}
                    </Badge>
                  </Tooltip>
                ) : (
                  <EnumBadge value={r.status} map={BASE_STATUS} />
                )}
              </Table.Td>
              <Table.Td ff="monospace">
                {r.sku ?? (
                  <Text span size="xs" c="dimmed">
                    как в CRM
                  </Text>
                )}
              </Table.Td>
              <Table.Td ta="right">{r.purchasePrice ? formatMoney(r.purchasePrice) : '—'}</Table.Td>
              <Table.Td ta="right">
                {(r.ownStock ?? 0) > 0 ? (
                  <Badge color="orange" variant="filled">
                    {r.ownStock}
                  </Badge>
                ) : (
                  orDash(r.ownStock)
                )}
              </Table.Td>
              <Table.Td ta="right">
                {r.supplierStock === null ? (
                  '-'
                ) : r.supplierStock > 0 ? (
                  <Badge color="teal" variant="light">
                    {r.supplierStock}
                  </Badge>
                ) : (
                  <Badge color="red" variant="light">
                    нет
                  </Badge>
                )}
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      <Text size="xs" c="dimmed" mt="xs">
        Решение оператора нужно, только если товар есть на <b>нашем</b> складе - такие задания ждут в разделе{' '}
        <Link to="/orders?taskStatus=AWAITING_DECISION">«Задания»</Link>. Наличие у поставщика - для информации: на
        сайте поставщика исполнитель проверяет его сам.
      </Text>
    </Table.ScrollContainer>
  );
}
