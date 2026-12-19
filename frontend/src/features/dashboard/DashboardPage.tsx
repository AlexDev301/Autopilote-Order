import {
  Alert,
  Anchor,
  Button,
  Badge,
  Card,
  Group,
  List,
  Progress,
  RingProgress,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
  ThemeIcon,
  Title
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconBuildingWarehouse,
  IconCircleCheck,
  IconCircleDashed,
  IconClockHour4,
  IconLayoutDashboard,
  IconLoader,
  IconTruckDelivery,
  IconX
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';

import { qk } from '@/api/query-keys';
import { crmApi, ordersApi, settingsApi, ticketsApi } from '@/api/services';
import type { ChecklistStatus, TaskStatus } from '@/api/types';
import { EnumBadge, PageHeader, QueryError, StatCard } from '@/components/ui';
import { formatRelative } from '@/lib/format';
import { SEVERITY, TASK_STATUS } from '@/lib/labels';

const STAT_CARDS: { status: TaskStatus; icon: typeof IconLoader }[] = [
  { status: 'NEW', icon: IconCircleDashed },
  { status: 'PROCESSING', icon: IconLoader },
  { status: 'WAITING_TTN', icon: IconClockHour4 },
  { status: 'TTN_RECEIVED', icon: IconTruckDelivery },
  { status: 'COMPLETED', icon: IconCircleCheck },
  { status: 'FAILED', icon: IconX }
];

const CHECK_COLOR: Record<ChecklistStatus, string> = { ok: 'teal', warn: 'yellow', error: 'red', off: 'gray' };

export default function DashboardPage() {
  return (
    <>
      <PageHeader title="Обзор" description="Состояние очереди, интеграций и настройки" icon={IconLayoutDashboard} />
      <Stack gap="lg">
        <AwaitingDecisionBanner />
        <OrderStats />
        <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="lg">
          <SetupChecklist />
          <Stack gap="lg">
            <CrmSummary />
            <RecentTickets />
          </Stack>
        </SimpleGrid>
      </Stack>
    </>
  );
}

/** Задания ждут решения оператора (товар на складе / покупатель в BlackBox) - самое срочное */
function AwaitingDecisionBanner() {
  const navigate = useNavigate();
  const stats = useQuery({ queryKey: qk.orders.stats, queryFn: ordersApi.stats, refetchInterval: 30_000 });
  const n = stats.data?.AWAITING_DECISION ?? 0;
  if (!n) return null;
  return (
    <Alert
      color="orange"
      variant="light"
      icon={<IconBuildingWarehouse size={20} />}
      title={`${n} ${n === 1 ? 'задание ждёт' : 'заданий ждут'} вашего решения`}
    >
      <Group justify="space-between" gap="sm">
        <Text size="sm">
          Товар есть на нашем складе или покупатель в чёрном списке BlackBox - решите, как отправлять. Пока решения нет,
          исполнитель эти задания не получает.
        </Text>
        <Button size="xs" color="orange" onClick={() => navigate('/orders?taskStatus=AWAITING_DECISION')}>
          Открыть
        </Button>
      </Group>
    </Alert>
  );
}

function OrderStats() {
  const navigate = useNavigate();
  const stats = useQuery({ queryKey: qk.orders.stats, queryFn: ordersApi.stats, refetchInterval: 30_000 });

  if (stats.isError) return <QueryError error={stats.error} onRetry={() => void stats.refetch()} />;
  return (
    <SimpleGrid cols={{ base: 2, sm: 3, xl: 6 }} spacing="md">
      {STAT_CARDS.map(({ status, icon }) =>
        stats.isPending ? (
          <Skeleton key={status} h={96} radius="lg" />
        ) : (
          <StatCard
            key={status}
            label={TASK_STATUS[status].label}
            value={stats.data[status] ?? 0}
            color={TASK_STATUS[status].color}
            icon={icon}
            onClick={() => navigate(`/orders?taskStatus=${status}`)}
          />
        )
      )}
    </SimpleGrid>
  );
}

function SetupChecklist() {
  const q = useQuery({ queryKey: qk.settings.checklist, queryFn: settingsApi.checklist });

  return (
    <Card>
      <Group justify="space-between" mb="md" wrap="nowrap">
        <div>
          <Title order={3}>Готовность к работе</Title>
          <Text size="sm" c="dimmed">
            Что настроено, а что ещё нет
          </Text>
        </div>
        {q.data && (
          <RingProgress
            size={72}
            thickness={7}
            roundCaps
            sections={[{ value: (q.data.done / Math.max(q.data.total, 1)) * 100, color: 'brand' }]}
            label={
              <Text ta="center" size="sm" fw={700}>
                {q.data.done}/{q.data.total}
              </Text>
            }
          />
        )}
      </Group>
      {q.isPending && <Skeleton h={240} />}
      {q.isError && <QueryError error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && (
        <Stack gap="sm">
          {q.data.items.map(item => (
            <Group key={item.key} align="flex-start" wrap="nowrap" gap="sm">
              <ThemeIcon size={24} radius="xl" variant="light" color={CHECK_COLOR[item.status] ?? 'gray'} mt={2}>
                {item.status === 'ok' ? <IconCircleCheck size={15} /> : <IconAlertTriangle size={15} />}
              </ThemeIcon>
              <div style={{ minWidth: 0 }}>
                <Text size="sm" fw={600}>
                  {item.title}
                </Text>
                {item.todo && (
                  <Text size="xs" c="yellow.8">
                    {item.todo}
                  </Text>
                )}
                {item.details.length > 0 && (
                  <List size="xs" c="dimmed" spacing={0} mt={2}>
                    {item.details.map(d => (
                      <List.Item key={d}>{d}</List.Item>
                    ))}
                  </List>
                )}
              </div>
            </Group>
          ))}
        </Stack>
      )}
    </Card>
  );
}

function CrmSummary() {
  const q = useQuery({ queryKey: qk.crm.syncStatus, queryFn: crmApi.syncStatus, refetchInterval: 30_000 });

  return (
    <Card>
      <Group justify="space-between" mb="sm">
        <Title order={3}>SalesDrive</Title>
        <Anchor component={Link} to="/crm" size="sm">
          Подробнее
        </Anchor>
      </Group>
      {q.isPending && <Skeleton h={120} />}
      {q.isError && <QueryError error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && (
        <Stack gap="sm">
          <Group gap="xs">
            <Badge color={q.data.enabled ? 'teal' : 'gray'}>
              {q.data.enabled ? 'Опрос включён' : 'Опрос выключен'}
            </Badge>
            {q.data.isRunning && <Badge color="violet">Идёт синхронизация</Badge>}
            {q.data.lastError && <Badge color="red">Ошибка</Badge>}
          </Group>
          <Text size="sm">
            Последняя успешная синхронизация: <b>{formatRelative(q.data.lastSuccessAt)}</b>
          </Text>
          {q.data.lastError && (
            <Text size="sm" c="red">
              {q.data.lastError}
            </Text>
          )}
          {(['minute', 'hour', 'day'] as const).map(w => {
            const r = q.data.rateLimit[w];
            const pct = (r.used / Math.max(r.limit, 1)) * 100;
            return (
              <div key={w}>
                <Group justify="space-between">
                  <Text size="xs" c="dimmed">
                    Лимит запросов за {w === 'minute' ? 'минуту' : w === 'hour' ? 'час' : 'сутки'}
                  </Text>
                  <Text size="xs" className="tabular-nums">
                    {r.used} / {r.limit}
                  </Text>
                </Group>
                <Progress value={pct} size="sm" color={pct > 85 ? 'red' : pct > 60 ? 'yellow' : 'brand'} />
              </div>
            );
          })}
        </Stack>
      )}
    </Card>
  );
}

function RecentTickets() {
  const query = { status: 'OPEN' as const, limit: 5 };
  const q = useQuery({ queryKey: qk.tickets.list(query), queryFn: () => ticketsApi.list(query) });

  return (
    <Card>
      <Group justify="space-between" mb="sm">
        <Title order={3}>Открытые тикеты</Title>
        <Anchor component={Link} to="/tickets" size="sm">
          Все тикеты
        </Anchor>
      </Group>
      {q.isPending && <Skeleton h={120} />}
      {q.isError && <QueryError error={q.error} onRetry={() => void q.refetch()} />}
      {q.data?.items.length === 0 && (
        <Text size="sm" c="dimmed">
          Всё спокойно - открытых тикетов нет
        </Text>
      )}
      <Stack gap="xs">
        {q.data?.items.map(t => (
          <Group key={t.id} justify="space-between" wrap="nowrap" gap="sm">
            <div style={{ minWidth: 0 }}>
              <Text size="sm" fw={500} truncate>
                {t.title}
              </Text>
              <Text size="xs" c="dimmed">
                {formatRelative(t.createdAt)}
                {t.order && (
                  <>
                    {' · '}
                    <Anchor component={Link} to={`/orders/${t.order.id}`} size="xs">
                      CRM #{t.order.originalId}
                    </Anchor>
                  </>
                )}
              </Text>
            </div>
            <EnumBadge value={t.severity} map={SEVERITY} size="xs" />
          </Group>
        ))}
      </Stack>
    </Card>
  );
}
