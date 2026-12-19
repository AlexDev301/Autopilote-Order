import {
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Code,
  Group,
  SimpleGrid,
  Skeleton,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title
} from '@mantine/core';
import { IconInfoCircle, IconMessageReport, IconPlayerPlay, IconSettings, IconUserSearch } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { qk } from '@/api/query-keys';
import { blackboxApi } from '@/api/services';
import type { BlackboxTestResult } from '@/api/types';
import { InfoGrid, QueryError, StatCard } from '@/components/ui';
import { useAuth } from '@/features/auth/auth-context';
import { formatDateTime, formatRelative, orDash } from '@/lib/format';

import { openBlackboxReport } from '../blackbox/report-modal';

/** BlackBox (blackbox.net.ua): состояние проверки покупателей и пробная проверка номера */
export function BlackboxTab() {
  const { hasRole } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey: qk.blackbox.status, queryFn: blackboxApi.status, refetchInterval: 15_000 });
  const run = useMutation({
    mutationFn: blackboxApi.run,
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: qk.blackbox.status }),
        queryClient.invalidateQueries({ queryKey: qk.orders.all })
      ]),
    meta: { successMessage: 'Проверка запущена' }
  });

  if (status.isPending) return <Skeleton h={320} radius="lg" />;
  if (status.isError) return <QueryError error={status.error} onRetry={() => void status.refetch()} />;
  const s = status.data;

  if (s.configured && !s.enabled) {
    return (
      <Stack gap="lg">
        <Alert
          variant="light"
          color="gray"
          icon={<IconInfoCircle size={18} />}
          title="Проверка BlackBox выключена в настройках"
        >
          <Group justify="space-between" gap="sm">
            <Text size="sm">
              Ключ API задан, но покупатели не проверяются - задания уходят исполнителю без проверки.
            </Text>
            <Button
              size="xs"
              variant="default"
              leftSection={<IconSettings size={14} />}
              onClick={() => navigate('/settings')}
            >
              Открыть настройки
            </Button>
          </Group>
        </Alert>
        {hasRole('ADMIN') && <PhoneTest />}
        <ReportsCard />
      </Stack>
    );
  }

  if (!s.enabled) {
    return (
      <Alert
        variant="light"
        color="gray"
        icon={<IconInfoCircle size={18} />}
        title="Проверка покупателей в BlackBox выключена"
      >
        <Stack gap="xs">
          <Text size="sm">
            BlackBox - база покупателей, которые не забрали посылку с наложенным платежом. Чтобы перед выдачей задания
            исполнителю проверять телефон покупателя, задайте на сервере <Code>BLACKBOX_API_KEY</Code> (ключ из кабинета
            blackbox.net.ua) и перезапустите сервис.
          </Text>
          <Text size="sm">
            Порог, период и кого проверять задаются в «Настройках». Как это работает - в README бэкенда, раздел
            «Проверка покупателя в BlackBox».
          </Text>
        </Stack>
      </Alert>
    );
  }

  const low = s.queriesLeft !== null && s.queriesLeft < 50;
  return (
    <Stack gap="lg">
      <SimpleGrid cols={{ base: 1, sm: 2, md: 4 }} spacing="md">
        <StatCard label="Ждут проверки" value={s.pending} hint="Исполнитель их пока не получает" />
        <StatCard
          label="Ждут решения по BlackBox"
          value={s.awaitingDecision}
          color="red"
          hint="покупатель в чёрном списке"
          onClick={s.awaitingDecision ? () => navigate('/orders?taskStatus=AWAITING_DECISION') : undefined}
        />
        <StatCard
          label="Найдено за 30 дней"
          value={s.flagged30d}
          color="dark"
          hint="заказов от покупателей из списка"
        />
        <StatCard
          label="Осталось запросов"
          value={s.queriesLeft ?? '-'}
          color={low ? 'red' : undefined}
          hint={
            s.queriesLeft === null
              ? 'узнаем после первого запроса'
              : low
                ? 'пополните пакет в BlackBox'
                : 'по данным BlackBox'
          }
        />
      </SimpleGrid>

      <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="lg">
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
              title={
                s.consecutiveFailures > 1 ? `Ошибка BlackBox (подряд: ${s.consecutiveFailures})` : 'Ошибка BlackBox'
              }
            >
              {s.lastError}
            </Alert>
          )}
          <InfoGrid
            items={[
              {
                label: 'Порог',
                value:
                  `от ${s.settings.holdMinTracks} невыкупов` +
                  (s.settings.holdMinLoss ? ` или от ${s.settings.holdMinLoss} грн` : '') +
                  (s.settings.lookbackMonths ? ` за ${s.settings.lookbackMonths} мес.` : ' за всё время')
              },
              {
                label: 'Порог достигнут',
                value: s.settings.action === 'HOLD' ? 'ждёт решения оператора' : 'только пометка и тикет'
              },
              {
                label: 'Когда проверяем',
                value:
                  s.settings.recheck === 'EVERY_ORDER'
                    ? 'каждый заказ заново'
                    : `телефон раз в ${s.settings.periodHours} ч`
              },
              {
                label: 'Кого проверяем',
                value: s.settings.scope === 'COD' ? 'только заказы с наложенным платежом' : 'всех покупателей'
              },
              { label: 'Проверка', value: `каждые ${s.intervalSec} с и сразу после синхронизации` },
              { label: 'Запросов / из кэша', value: `${s.requests} / ${s.cacheHits} (с запуска сервиса)` },
              { label: 'Последний запуск', value: formatRelative(s.lastRunAt) },
              { label: 'Последний успех', value: formatRelative(s.lastSuccessAt) },
              { label: 'Последний прогон', value: `заданий ${s.lastChecked}, найдено ${s.lastFlagged}` }
            ]}
          />
          <Group mt="lg" gap="xs">
            {hasRole('ADMIN') && (
              <Button leftSection={<IconPlayerPlay size={16} />} onClick={() => run.mutate()} loading={run.isPending}>
                Проверить ожидающие сейчас
              </Button>
            )}
            <Button variant="default" leftSection={<IconSettings size={16} />} onClick={() => navigate('/settings')}>
              Настройки проверки
            </Button>
          </Group>
        </Card>
        {hasRole('ADMIN') ? (
          <PhoneTest />
        ) : (
          <Card>
            <Text size="sm" c="dimmed">
              Пробная проверка номера тратит запрос BlackBox - доступна администратору.
            </Text>
          </Card>
        )}
      </SimpleGrid>
      <ReportsCard />
    </Stack>
  );
}

/** Отзывы о покупателях, отправленные в BlackBox: последние 50 и кнопка «Добавить отзыв» */
function ReportsCard() {
  const reports = useQuery({
    queryKey: qk.blackbox.reports({ limit: 50 }),
    queryFn: () => blackboxApi.reports({ limit: 50 })
  });
  return (
    <Card>
      <Group justify="space-between" mb="sm" wrap="wrap" gap="xs">
        <div>
          <Title order={3}>Отзывы о покупателях</Title>
          <Text size="sm" c="dimmed">
            Невыкупы, которые мы добавили в BlackBox. Из задания отзыв удобнее: поля заполнятся из заказа.
          </Text>
        </div>
        <Button
          variant="light"
          color="red"
          leftSection={<IconMessageReport size={16} />}
          onClick={() => openBlackboxReport()}
        >
          Добавить отзыв
        </Button>
      </Group>
      {reports.isError ? (
        <QueryError error={reports.error} onRetry={() => void reports.refetch()} />
      ) : !reports.data?.length ? (
        <Text size="sm" c="dimmed">
          {reports.isPending ? 'Загрузка...' : 'Отзывов пока не было.'}
        </Text>
      ) : (
        <Table.ScrollContainer minWidth={720}>
          <Table fz="sm" highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Когда</Table.Th>
                <Table.Th>Заказ</Table.Th>
                <Table.Th>Покупатель</Table.Th>
                <Table.Th>ТТН</Table.Th>
                <Table.Th ta="right">Убытки</Table.Th>
                <Table.Th>Комментарий</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {reports.data.map(r => (
                <Table.Tr key={r.id}>
                  <Table.Td style={{ whiteSpace: 'nowrap' }}>
                    {formatDateTime(r.createdAt)}
                    <Text size="xs" c="dimmed">
                      {r.createdBy.replace(/^user:/, '')}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    {r.orderId ? (
                      <Anchor component={Link} to={`/orders/${r.orderId}`} size="sm">
                        #{r.originalId}
                      </Anchor>
                    ) : (
                      '-'
                    )}
                  </Table.Td>
                  <Table.Td>
                    {[r.lastName, r.firstName].filter(Boolean).join(' ') || '-'}
                    <Text size="xs" c="dimmed" ff="monospace">
                      {r.phone}
                    </Text>
                  </Table.Td>
                  <Table.Td ff="monospace" fz="xs">
                    {r.ttn}
                    <Text size="xs" c="dimmed" ff="inherit">
                      {r.typeTrack === 4 ? 'Delivery' : 'Нова пошта'}
                    </Text>
                  </Table.Td>
                  <Table.Td ta="right">{r.cost ? `${Math.round(r.cost)} грн` : '-'}</Table.Td>
                  <Table.Td>{r.comment ?? '-'}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
    </Card>
  );
}

/** Пробная проверка номера (тратит запрос BlackBox, если номера нет в кэше) */
function PhoneTest() {
  const queryClient = useQueryClient();
  const [phone, setPhone] = useState('');
  // Ошибку формата показываем после попытки проверить, а не пока номер ещё набирают
  const [tried, setTried] = useState(false);
  const digits = phone.replace(/\D/g, '').length;
  const phoneError = tried && digits < 9 ? 'Введите номер полностью: 050 123 45 67 или +380 50 123 45 67' : null;
  const [fresh, setFresh] = useState(false);
  const test = useMutation({
    mutationFn: () => blackboxApi.test(phone, !fresh),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: qk.blackbox.status }),
    meta: { silentError: true }
  });

  return (
    <Card>
      <Group gap="xs" mb={4}>
        <IconUserSearch size={18} />
        <Title order={3}>Проверить номер</Title>
      </Group>
      <Text size="sm" c="dimmed" mb="md">
        Украинский номер в любом формате. Запрос к BlackBox тратится, только если номера нет в кэше.
      </Text>
      <form
        onSubmit={e => {
          e.preventDefault();
          setTried(true);
          if (digits >= 9) test.mutate();
        }}
      >
        <Group align="flex-end" gap="sm">
          <TextInput
            label="Телефон"
            placeholder="050 123 45 67"
            value={phone}
            onChange={e => setPhone(e.currentTarget.value)}
            error={Boolean(phoneError)}
            style={{ flex: 1 }}
          />
          <Button
            type="submit"
            leftSection={<IconUserSearch size={16} />}
            loading={test.isPending}
            disabled={!phone.trim()}
          >
            Проверить
          </Button>
        </Group>
        {phoneError && (
          <Text size="xs" c="red" mt={4}>
            {phoneError}
          </Text>
        )}
        <Switch
          mt="sm"
          size="xs"
          label="Не брать из кэша (спросить BlackBox заново)"
          checked={fresh}
          onChange={e => setFresh(e.currentTarget.checked)}
        />
      </form>
      {test.isError && <QueryError mt="md" title="Не удалось проверить номер" error={test.error} />}
      {test.data && <TestResult r={test.data} />}
    </Card>
  );
}

function TestResult({ r }: { r: BlackboxTestResult }) {
  if (!r.found) {
    return (
      <Alert mt="md" color="teal" variant="light" title={`${r.phone}: в чёрном списке нет`}>
        {r.cached ? 'Ответ из кэша.' : `Осталось запросов: ${orDash(r.queriesLeft)}.`}
      </Alert>
    );
  }
  return (
    <Stack mt="md" gap="xs">
      <Alert
        color={r.flagged ? 'red' : 'yellow'}
        variant="light"
        title={`${r.phone}: в чёрном списке${r.flagged ? ' - порог достигнут' : ', ниже порога'}`}
      >
        Невыкупов: {r.tracksCount}
        {r.totalCost > 0 && `, убытки продавцов ${Math.round(r.totalCost)} грн`}
        {r.recentTracks !== r.tracksCount &&
          ` (за срок из настроек: ${r.recentTracks}, ${Math.round(r.recentCost)} грн)`}
        {r.names.length > 0 && `. ФИО: ${r.names.join('; ')}`}
        {r.flagged ? '. Порог из настроек достигнут.' : '. Ниже порога - заказ обработается как обычно, с пометкой.'}
        {r.cached && ' (из кэша)'}
      </Alert>
      {r.tracks.length > 0 && (
        <Table withTableBorder fz="xs">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Дата</Table.Th>
              <Table.Th>Доставка</Table.Th>
              <Table.Th ta="right">Убыток</Table.Th>
              <Table.Th>Комментарий</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {r.tracks.map((t, i) => (
              <Table.Tr key={i}>
                <Table.Td>{orDash(t.date)}</Table.Td>
                <Table.Td>{[t.type, t.city, t.warehouse].filter(Boolean).join(', ') || '-'}</Table.Td>
                <Table.Td ta="right">{t.cost !== null ? `${Math.round(t.cost)} грн` : '-'}</Table.Td>
                <Table.Td>{orDash(t.comment)}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
    </Stack>
  );
}
