import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Group,
  Progress,
  Select,
  SegmentedControl,
  SimpleGrid,
  Skeleton,
  Stack,
  Table,
  Tabs,
  Text,
  Title,
  Tooltip
} from '@mantine/core';
import { DatePickerInput } from '@mantine/dates';
import {
  IconChartBar,
  IconChevronLeft,
  IconChevronRight,
  IconPhoneCall,
  IconPackageOff,
  IconTruckDelivery,
  IconInfoCircle,
  IconInbox
} from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router';

import { qk } from '@/api/query-keys';
import { analyticsApi } from '@/api/services';
import type { AnalyticsSummary } from '@/api/types';
import { PageHeader, QueryError, StatCard } from '@/components/ui';
import { dayjs, formatMoney } from '@/lib/format';
import { useUrlParams } from '@/lib/use-url-params';

import { useSupplierOptions } from '../suppliers/hooks';
import { CallsTab } from './CallsTab';
import { DailyBars } from './DailyBars';
import { browserTz, isCurrent, periodLabel, periodOf, shift, type Period, type PeriodKind } from './period';

type Param = 'tab' | 'period' | 'date' | 'from' | 'to' | 'supplierId' | 'callStatus' | 'reason' | 'q' | 'all' | 'page';

/**
 * Аналитика: что пришло из CRM за день / неделю / месяц, сколько оформлено, чего не было в наличии,
 * по поставщикам и по дням. Вкладка «Обзвон» - покупатели, которым нужно позвонить (нет товара, другая цена).
 * Период и фильтры живут в адресе страницы - ссылку можно отправить коллеге.
 */
export default function AnalyticsPage() {
  const url = useUrlParams<Param>();
  const tab = url.get('tab') === 'calls' ? 'calls' : 'summary';
  const kind = (
    ['day', 'week', 'month', 'custom'].includes(url.get('period') ?? '') ? url.get('period') : 'week'
  ) as PeriodKind;
  const dateParam = url.get('date');
  const customFrom = url.get('from');
  const customTo = url.get('to');
  const period = useMemo<Period>(() => {
    const anchor = dateParam ? dayjs(dateParam) : dayjs();
    return periodOf(
      kind,
      anchor.isValid() ? anchor : dayjs(),
      customFrom && customTo ? [dayjs(customFrom), dayjs(customTo)] : undefined
    );
  }, [kind, dateParam, customFrom, customTo]);
  const supplierId = url.getNumber('supplierId');
  const suppliers = useSupplierOptions();
  const query = { from: period.from.toISOString(), to: period.to.toISOString(), tz: browserTz(), supplierId };

  const summary = useQuery({
    queryKey: qk.analytics.summary(query),
    queryFn: () => analyticsApi.summary(query),
    placeholderData: keepPreviousData,
    refetchInterval: isCurrent(period) ? 60_000 : false
  });

  const go = (p: Period) =>
    url.set({
      date: p.from.format('YYYY-MM-DD'),
      ...(p.kind === 'custom' && {
        from: p.from.format('YYYY-MM-DD'),
        to: p.to.subtract(1, 'day').format('YYYY-MM-DD')
      })
    });

  return (
    <>
      <PageHeader
        title="Аналитика"
        description="Заказы из CRM за период: оформлено, нет товара, по поставщикам и по дням. Обзвон покупателей - на второй вкладке"
        icon={IconChartBar}
      />

      {/* Период и фильтры - одной строкой над всеми данными */}
      <Card mb="lg" p="sm">
        <Group gap="sm" wrap="wrap">
          <SegmentedControl
            value={kind}
            onChange={v => url.set({ period: v === 'week' ? null : v, date: null, from: null, to: null })}
            data={[
              { value: 'day', label: 'День' },
              { value: 'week', label: 'Неделя' },
              { value: 'month', label: 'Месяц' },
              { value: 'custom', label: 'Свой период' }
            ]}
          />
          {kind === 'custom' ? (
            <DatePickerInput
              type="range"
              placeholder="Выберите даты"
              valueFormat="DD.MM.YYYY"
              maxDate={new Date()}
              w={240}
              value={[period.from.format('YYYY-MM-DD'), period.to.subtract(1, 'day').format('YYYY-MM-DD')]}
              onChange={([a, b]) =>
                a && b && url.set({ from: dayjs(a).format('YYYY-MM-DD'), to: dayjs(b).format('YYYY-MM-DD') })
              }
            />
          ) : (
            <Group gap={4} wrap="nowrap">
              <ActionIcon
                variant="default"
                size="lg"
                aria-label="Предыдущий период"
                onClick={() => go(shift(period, -1))}
              >
                <IconChevronLeft size={16} />
              </ActionIcon>
              <Text fw={600} miw={150} ta="center" className="tabular-nums">
                {periodLabel(period)}
              </Text>
              <ActionIcon
                variant="default"
                size="lg"
                aria-label="Следующий период"
                disabled={isCurrent(period)}
                onClick={() => go(shift(period, 1))}
              >
                <IconChevronRight size={16} />
              </ActionIcon>
              {!isCurrent(period) && (
                <Button variant="subtle" size="xs" onClick={() => url.set({ date: null })}>
                  {kind === 'day' ? 'Сегодня' : kind === 'week' ? 'Эта неделя' : 'Этот месяц'}
                </Button>
              )}
            </Group>
          )}
          <Select
            placeholder="Все поставщики"
            clearable
            searchable
            w={220}
            data={suppliers.data ?? []}
            value={supplierId ? String(supplierId) : null}
            onChange={v => url.set({ supplierId: v })}
          />
        </Group>
      </Card>

      <Tabs value={tab} onChange={v => url.set({ tab: v === 'calls' ? 'calls' : null })} keepMounted={false}>
        <Tabs.List mb="lg">
          <Tabs.Tab value="summary" leftSection={<IconChartBar size={16} />}>
            Сводка
          </Tabs.Tab>
          <Tabs.Tab
            value="calls"
            leftSection={<IconPhoneCall size={16} />}
            rightSection={
              summary.data?.calls.openTotal ? (
                <Badge size="sm" color="red" variant="filled" circle={summary.data.calls.openTotal < 10}>
                  {summary.data.calls.openTotal}
                </Badge>
              ) : null
            }
          >
            Обзвон
          </Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="summary">
          {summary.isPending ? (
            <Skeleton h={420} radius="lg" />
          ) : summary.isError ? (
            <QueryError error={summary.error} onRetry={() => void summary.refetch()} />
          ) : (
            <Summary data={summary.data} period={period} onCalls={() => url.set({ tab: 'calls' })} />
          )}
        </Tabs.Panel>
        <Tabs.Panel value="calls">
          <CallsTab period={period} supplierId={supplierId} />
        </Tabs.Panel>
      </Tabs>
    </>
  );
}

const pct = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : '-');

function Summary({ data, period, onCalls }: { data: AnalyticsSummary; period: Period; onCalls: () => void }) {
  const navigate = useNavigate();
  const t = data.totals;
  const shipped = t.placed + t.ownStock;

  const tracked = data.outcomeTracking.deliveredConfigured || data.outcomeTracking.returnedConfigured;
  const finished = t.delivered + t.returned;

  return (
    <Stack gap="lg">
      {/* Воронка: что стало с заказами, поступившими за период */}
      <Card>
        <Group justify="space-between" mb="md" wrap="wrap" gap="xs">
          <Title order={3}>Заказы за период</Title>
          <Text size="xs" c="dimmed">
            % - от поступивших
          </Text>
        </Group>
        <SimpleGrid cols={{ base: 2, md: 4 }} spacing="md">
          <FunnelStep
            label="Поступило из CRM"
            value={t.received}
            total={t.received}
            hint={t.amountReceived ? formatMoney(t.amountReceived) : undefined}
          />
          <FunnelStep
            label="Оформлено"
            value={shipped}
            total={t.received}
            hint={`у поставщика ${t.placed}, со склада ${t.ownStock}`}
          />
          <FunnelStep label="Отправлено (есть ТТН)" value={t.sent} total={t.received} hint={`в пути ${t.inTransit}`} />
          <FunnelStep
            label="Забрано покупателем"
            value={tracked ? t.delivered : null}
            total={t.received}
            hint={tracked && t.amountDelivered ? formatMoney(t.amountDelivered) : undefined}
            color="teal"
          />
        </SimpleGrid>
        {tracked ? (
          <Group gap="xl" mt="md" wrap="wrap">
            <Text size="sm">
              Возврат: <b className="tabular-nums">{t.returned}</b>
            </Text>
            <Text size="sm">
              Выкуп: <b className="tabular-nums">{finished ? `${Math.round((t.delivered / finished) * 100)}%` : '-'}</b>
              <Text span size="xs" c="dimmed">
                {' '}
                (забрано из получивших исход)
              </Text>
            </Text>
            <Text size="sm">
              Отказы покупателей: <b className="tabular-nums">{t.refused}</b>
            </Text>
          </Group>
        ) : (
          <Alert mt="md" variant="light" color="gray" icon={<IconInfoCircle size={18} />} p="sm">
            <Text size="sm">
              Чтобы видеть «забрано» и «возврат», в{' '}
              <Anchor component={Link} to="/settings" size="sm">
                Настройках
              </Anchor>{' '}
              в справочнике «Статусы CRM» отметьте статусы заявки ролями «Покупатель забрал» и «Возврат» (с ID из
              SalesDrive). Сервис будет узнавать исход раз в {Math.round(data.outcomeTracking.intervalSec / 60)} мин.
            </Text>
          </Alert>
        )}
        {data.outcomeTracking.lastError && (
          <Text size="xs" c="red" mt="xs">
            Не удалось узнать исходы из CRM: {data.outcomeTracking.lastError}
          </Text>
        )}
      </Card>

      {/* Что пошло не так и что ждёт людей */}
      <SimpleGrid cols={{ base: 1, xs: 2, md: 4 }} spacing="md">
        <StatCard
          label="Нет товара"
          value={t.noStock}
          hint={`${pct(t.noStock, t.received)}${t.amountNoStock ? ` · на ${formatMoney(t.amountNoStock)}` : ''}`}
          icon={IconPackageOff}
          color="orange"
        />
        <StatCard
          label="Ждут звонка"
          value={data.calls.openTotal}
          hint="за всё время: позвонить и не дозвонились"
          icon={IconPhoneCall}
          color="red"
          onClick={onCalls}
        />
        <StatCard
          label="Ждут решения / в очереди"
          value={`${t.awaitingDecision} / ${t.inQueue}`}
          hint="решение оператора / исполнитель ещё не оформил"
          icon={IconInbox}
          onClick={t.awaitingDecision ? () => navigate('/orders?taskStatus=AWAITING_DECISION') : undefined}
        />
        <StatCard label="Ждут ТТН от поставщика" value={t.waitingTtn} icon={IconTruckDelivery} />
      </SimpleGrid>

      <SimpleGrid cols={{ base: 2, sm: 3, lg: 5 }} spacing="xs">
        <MiniStat label="Другая цена" value={t.priceChanged} />
        <MiniStat label="Ошибки (всего)" value={t.failed} />
        <MiniStat label="Снято" value={t.canceled} />
        <MiniStat label="Покупатель в BlackBox" value={t.buyerFlagged} />
        <MiniStat
          label="Среднее время оформления"
          value={
            t.avgPlaceMinutes === null
              ? '-'
              : t.avgPlaceMinutes < 120
                ? `${t.avgPlaceMinutes} мин`
                : `${Math.round(t.avgPlaceMinutes / 60)} ч`
          }
        />
      </SimpleGrid>

      {period.kind !== 'day' && data.byDay.length > 1 && (
        <Card>
          <Title order={3} mb="sm">
            Заказы по дням
          </Title>
          <DailyBars days={data.byDay} />
        </Card>
      )}

      <SimpleGrid cols={1} spacing="lg">
        <Card>
          <Title order={3} mb="sm">
            По поставщикам
          </Title>
          {data.bySupplier.length === 0 ? (
            <Text size="sm" c="dimmed">
              За период заказов нет.
            </Text>
          ) : (
            <Table.ScrollContainer minWidth={760}>
              <Table fz="sm" highlightOnHover>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Поставщик</Table.Th>
                    <Table.Th ta="right">Пришло</Table.Th>
                    <Table.Th ta="right">Оформлено</Table.Th>
                    <Table.Th ta="right">Отправлено</Table.Th>
                    <Table.Th ta="right">Забрано</Table.Th>
                    <Table.Th ta="right">Возврат</Table.Th>
                    <Table.Th ta="right">Нет товара</Table.Th>
                    <Table.Th ta="right">Цена</Table.Th>
                    <Table.Th ta="right">Ошибки</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {data.bySupplier.map(r => (
                    <Table.Tr
                      key={r.supplierId ?? 0}
                      style={{ cursor: r.supplierId ? 'pointer' : undefined }}
                      onClick={() => r.supplierId && navigate(`/orders?supplierId=${r.supplierId}`)}
                    >
                      <Table.Td>
                        {r.name ?? (
                          <Text span c="dimmed">
                            Не определён
                          </Text>
                        )}
                      </Table.Td>
                      <Table.Td ta="right">{r.received}</Table.Td>
                      <Table.Td ta="right">
                        {r.placed + r.ownStock}
                        {r.ownStock > 0 && (
                          <Text span size="xs" c="dimmed">
                            {' '}
                            (склад {r.ownStock})
                          </Text>
                        )}
                      </Table.Td>
                      <Table.Td ta="right">{r.sent}</Table.Td>
                      <Table.Td ta="right">{tracked ? r.delivered : '-'}</Table.Td>
                      <Table.Td ta="right">{tracked ? r.returned : '-'}</Table.Td>
                      <Table.Td ta="right">
                        {r.noStock > 0 ? (
                          <Tooltip label={`${pct(r.noStock, r.received)} заказов этого поставщика`}>
                            <Badge color="orange" variant="light">
                              {r.noStock}
                            </Badge>
                          </Tooltip>
                        ) : (
                          0
                        )}
                      </Table.Td>
                      <Table.Td ta="right">{r.priceChanged}</Table.Td>
                      <Table.Td ta="right">{r.failed}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          )}
        </Card>

        <Card>
          <Title order={3}>Чего нет чаще всего</Title>
          <Text size="xs" c="dimmed" mb="sm">
            Товары, которых не нашёл исполнитель у поставщика, или которых по базе нет ни у нас, ни у поставщика
          </Text>
          {data.topMissing.length === 0 ? (
            <Text size="sm" c="dimmed">
              За период всё было в наличии.
            </Text>
          ) : (
            <Table fz="sm">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Товар</Table.Th>
                  <Table.Th>Артикул</Table.Th>
                  <Table.Th ta="right">Заказов</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {data.topMissing.map((m, i) => (
                  <Table.Tr key={`${m.sku}-${i}`}>
                    <Table.Td>{m.name ?? '-'}</Table.Td>
                    <Table.Td ff="monospace" fz="xs">
                      {m.sku ?? '-'}
                    </Table.Td>
                    <Table.Td ta="right">{m.orders}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}
        </Card>
      </SimpleGrid>
    </Stack>
  );
}

function MiniStat({ label, value }: { label: string; value: string | number }) {
  return (
    <Card p="sm">
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      <Text fw={700} fz="lg" className="tabular-nums">
        {value}
      </Text>
    </Card>
  );
}

/** Шаг воронки: число, доля от поступивших и полоска той же доли */
function FunnelStep({
  label,
  value,
  total,
  hint,
  color = 'brand'
}: {
  label: string;
  value: number | null;
  total: number;
  hint?: string;
  color?: string;
}) {
  const share = value !== null && total ? value / total : 0;
  return (
    <Stack gap={4}>
      <Text size="xs" c="dimmed" fw={600} tt="uppercase" lts={0.4}>
        {label}
      </Text>
      <Group gap="xs" align="baseline">
        <Text fz={28} fw={700} lh={1.1} className="tabular-nums">
          {value ?? '-'}
        </Text>
        {value !== null && total > 0 && (
          <Text size="sm" c="dimmed" className="tabular-nums">
            {pct(value, total)}
          </Text>
        )}
      </Group>
      <Progress value={share * 100} size="sm" radius="xl" color={color} aria-hidden />
      <Text size="xs" c="dimmed" mih={18}>
        {value === null ? 'статусы не настроены' : hint}
      </Text>
    </Stack>
  );
}
