import { SupplierCheck, SupplierCheckDetails, SupplierTtnAlert, SupplierTtnHistory } from './SupplierCheck';
import {
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Grid,
  Group,
  Menu,
  Skeleton,
  Stack,
  Table,
  Text,
  Title,
  Tooltip
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconBan,
  IconBuildingStore,
  IconDatabaseSearch,
  IconDots,
  IconDownload,
  IconFileDownload,
  IconHomeCheck,
  IconHourglass,
  IconListDetails,
  IconPlayerSkipForward,
  IconMessageReport,
  IconPhoneCall,
  IconUserSearch,
  IconRefresh,
  IconRotateClockwise,
  IconTicket,
  IconTruck
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { modals } from '@mantine/modals';
import { Link, useParams } from 'react-router';

import { LinkSupplierOrder } from './LinkSupplierOrder';
import { RefusalBadge, ManualMenu, OrderStatusNotice } from './OrderStatus';
import { qk } from '@/api/query-keys';
import { blackboxApi, ordersApi, productLookupApi } from '@/api/services';
import type { Order } from '@/api/types';
import { CopyValue, EnumBadge, InfoGrid, QueryError } from '@/components/ui';
import { formatDateTime, formatMoney, formatRelative, orDash } from '@/lib/format';
import { BASE_STATUS, BUYER_RISK, FAIL_REASON, ORDER_TTN_MODE, REFUSAL_STAGE, TASK_STATUS } from '@/lib/labels';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { getHttpStatus } from '@/lib/errors';

import { useOrderMutations } from './hooks';
import { openCallModal } from '../analytics/call-hooks';
import { openBlackboxReport } from '../blackbox/report-modal';
import { SupplierStatusBadge } from '@/features/suppliers/supplier-status';

import { BasProgress } from './BasProgress';
import { OrderScreenshots } from './OrderScreenshots';
import { BlackboxReportBlock } from './BlackboxReportBlock';
import { CallBlock } from './CallBlock';
import { StockDecision } from './StockDecision';
import { orderModals } from './order-modals';

/** Вид доставки из заявки */
const DELIVERY_KIND: Record<'BRANCH' | 'DOORS' | 'POSTOMAT', string> = {
  BRANCH: 'Отделение',
  DOORS: 'Адресная (курьер)',
  POSTOMAT: 'Почтомат'
};

/** Те же правила переходов, что на сервере (orders.service: MANUAL_TRANSITIONS, LOCKED_STATUSES) */
const RETRYABLE = new Set<Order['taskStatus']>(['FAILED', 'CANCELED']);
const CANCELABLE = new Set<Order['taskStatus']>(['NEW', 'FAILED', 'WAITING_TTN', 'AWAITING_DECISION', 'OWN_STOCK']);
/** Отправить со своего склада можно, пока заказ не ушёл поставщику */
const OWN_STOCK_FROM = new Set<Order['taskStatus']>(['NEW', 'FAILED', 'CANCELED']);
/** Пока BAS работает с заданием, поставщика и ТТН менять нельзя */
/** Для этих статусов причину показывает блок решения по складу */
const DECISION = new Set<Order['taskStatus']>(['AWAITING_DECISION', 'OWN_STOCK']);
const LOCKED = new Set<Order['taskStatus']>(['PROCESSING']);

function crmColumnStatus(order: Order) {
  const name = order.crmStatusName?.trim() || (order.crmStatusId ? `ID ${order.crmStatusId}` : '');
  const code = order.crmTaskStatus?.trim() || order.autoOrderStatusCode;
  if (!name) return orDash(code);
  return code ? `${name} (${code})` : name;
}

export default function OrderPage() {
  const id = Number(useParams().id);
  const order = useQuery({
    queryKey: qk.orders.detail(id),
    queryFn: () => ordersApi.get(id),
    enabled: Number.isInteger(id) && id > 0,
    refetchInterval: q => {
      const o = q.state.data;
      return o?.manualTtnCheck || o?.manualStatusCheck || o?.supplierCheck?.busy || o?.ttnWriteState === 'PENDING' || o?.autoTtnWrite?.status === 'PENDING' ? 3000 : 15000;
    }
  });

  if (!Number.isInteger(id) || getHttpStatus(order.error) === 404) return <NotFoundPage />;

  return (
    <Stack gap="lg">
      <Anchor component={Link} to="/orders" size="sm" c="dimmed">
        <Group gap={4}>
          <IconArrowLeft size={14} /> Все задания
        </Group>
      </Anchor>
      {order.isPending && <Skeleton h={400} radius="lg" />}
      {order.isError && <QueryError error={order.error} onRetry={() => void order.refetch()} />}
      {order.data && <OrderView order={order.data} />}
    </Stack>
  );
}

function OrderView({ order }: { order: Order }) {
  const {
    fetchTtnFile,
    recheckStock,
    skipStockCheck,
    recheckBuyer,
    skipBuyerCheck,
    resyncFromCrm,
    retry: retryNow
  } = useOrderMutations(order.id);
  // Включены ли проверка по базе товаров и BlackBox - от этого зависят пункты меню
  const lookup = useQuery({ queryKey: qk.productLookup.status, queryFn: productLookupApi.status, staleTime: 60_000 });
  const blackbox = useQuery({ queryKey: qk.blackbox.status, queryFn: blackboxApi.status, staleTime: 60_000 });
  const checkable = order.taskStatus === 'NEW' || order.taskStatus === 'AWAITING_DECISION';
  const status = TASK_STATUS[order.taskStatus];
  const recipient =
    order.recipientName ?? ([order.customer?.last_name, order.customer?.first_name].filter(Boolean).join(' ') || null);

  return (
    <>
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="md">
        <div>
          <Group gap="sm">
            <Title order={1}>Заявка #{order.originalId}</Title>
            <RefusalBadge order={order} />
            {(order.refusedAt || order.crmRefusal) ? <Badge color="gray">Задание · {status.label}</Badge> : order.balanceWait ? (
              <Badge color="orange" size="lg">{order.balanceWait}</Badge>
            ) : <EnumBadge value={order.taskStatus} map={TASK_STATUS} size="lg" />}
            {order.buyerRisk && order.buyerRisk !== 'SKIPPED' && (
              <EnumBadge value={order.buyerRisk} map={BUYER_RISK} size="lg" />
            )}
          </Group>
          <Text c="dimmed" size="sm" mt={4}>
            {order.refusedAt || order.crmRefusal ? 'Отказ покупателя' : order.balanceWait ? 'Задание в очереди, попытки не расходуются' : status.hint} · обновлено {formatRelative(order.updatedAt)}
          </Text>
        </div>
        <Group gap="xs">
          <SupplierCheck order={order} />
          {!order.refusedAt && !order.crmRefusal && order.taskStatus === 'FAILED' && order.failReason === 'TTN_TIMEOUT' && (
            <Button leftSection={<IconHourglass size={16} />} onClick={() => orderModals.ttnWait(order)}>
              Снова ждать ТТН
            </Button>
          )}
          {!order.refusedAt && !order.crmRefusal && order.taskStatus === 'NEW' && !order.placementUncertain && order.retryAt && new Date(order.retryAt) > new Date() && (
            <Button
              leftSection={<IconRotateClockwise size={16} />}
              loading={retryNow.isPending}
              onClick={() => retryNow.mutate({ force: false })}
            >
              Повторить сейчас
            </Button>
          )}
          {!order.refusedAt && !order.crmRefusal && (RETRYABLE.has(order.taskStatus) || (order.taskStatus === 'NEW' && order.placementUncertain)) && (
            <Button leftSection={<IconRotateClockwise size={16} />} onClick={() => orderModals.retry(order)}>
              Повторить
            </Button>
          )}
          <Button
            variant="default"
            leftSection={<IconRefresh size={16} />}
            loading={resyncFromCrm.isPending}
            onClick={() => resyncFromCrm.mutate()}
          >
            Обновить из CRM
          </Button>
          <Button variant="default" leftSection={<IconListDetails size={16} />} onClick={() => orderModals.plan(order)}>
            План для исполнителя
          </Button>
          <Button
            variant="default"
            component={Link}
            to={`/tickets?order=${encodeURIComponent(order.originalId)}`}
            leftSection={<IconTicket size={16} />}
          >
            Тикеты
          </Button>
          <Menu position="bottom-end">
            <Menu.Target>
              <Button variant="default" px="xs" aria-label="Ещё действия">
                <IconDots size={18} />
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              <LinkSupplierOrder order={order} menu />
              <ManualMenu order={order} />
              {LOCKED.has(order.taskStatus) && (
                <Menu.Label>Исполнитель работает с заданием - правка недоступна</Menu.Label>
              )}
              <Menu.Item
                leftSection={<IconBuildingStore size={16} />}
                disabled={LOCKED.has(order.taskStatus)}
                onClick={() => orderModals.supplier(order)}
              >
                Сменить поставщика
              </Menu.Item>
              <Menu.Item
                leftSection={<IconTruck size={16} />}
                disabled={LOCKED.has(order.taskStatus)}
                onClick={() => orderModals.ttn(order)}
              >
                ТТН и режим отправки
              </Menu.Item>
              {order.deliveryNumber && order.ttnFileRequired && (
                <Menu.Item
                  leftSection={<IconFileDownload size={16} />}
                  disabled={fetchTtnFile.isPending}
                  onClick={() => fetchTtnFile.mutate()}
                >
                  Загрузить PDF ТТН из Новой почты
                </Menu.Item>
              )}
              {OWN_STOCK_FROM.has(order.taskStatus) && !order.supplierOrderId && !order.placedAt && (
                <Menu.Item leftSection={<IconHomeCheck size={16} />} onClick={() => orderModals.ownStock(order)}>
                  Отправить со своего склада
                </Menu.Item>
              )}
              {lookup.data?.enabled && (checkable || order.taskStatus === 'FAILED') && (
                <Menu.Item
                  leftSection={<IconDatabaseSearch size={16} />}
                  disabled={recheckStock.isPending}
                  onClick={() => recheckStock.mutate()}
                >
                  Перепроверить по базе товаров
                </Menu.Item>
              )}
              {lookup.data?.enabled && order.taskStatus === 'NEW' && !order.stockCheckedAt && (
                <Menu.Item
                  leftSection={<IconPlayerSkipForward size={16} />}
                  onClick={() =>
                    modals.openConfirmModal({
                      title: 'Пропустить проверку по базе?',
                      children: (
                        <Text size="sm">
                          Задание сразу уйдёт исполнителю без проверки артикула и остатков на складе. Используйте, если
                          база товаров недоступна, а заказ срочный.
                        </Text>
                      ),
                      labels: { confirm: 'Пропустить', cancel: 'Отмена' },
                      onConfirm: () => skipStockCheck.mutate()
                    })
                  }
                >
                  Пропустить проверку по базе
                </Menu.Item>
              )}
              {blackbox.data?.enabled && checkable && (
                <Menu.Item
                  leftSection={<IconUserSearch size={16} />}
                  disabled={recheckBuyer.isPending}
                  onClick={() => recheckBuyer.mutate()}
                >
                  Перепроверить покупателя в BlackBox
                </Menu.Item>
              )}
              {blackbox.data?.enabled && checkable && !order.buyerCheckedAt && (
                <Menu.Item
                  leftSection={<IconPlayerSkipForward size={16} />}
                  onClick={() =>
                    modals.openConfirmModal({
                      title: 'Пропустить проверку BlackBox?',
                      children: (
                        <Text size="sm">
                          Покупатель не будет проверен по чёрному списку. Используйте, если BlackBox недоступен или
                          закончились запросы, а заказ срочный.
                        </Text>
                      ),
                      labels: { confirm: 'Пропустить', cancel: 'Отмена' },
                      onConfirm: () => skipBuyerCheck.mutate()
                    })
                  }
                >
                  Пропустить проверку BlackBox
                </Menu.Item>
              )}
              {blackbox.data?.configured && (
                <Menu.Item
                  leftSection={<IconMessageReport size={16} />}
                  onClick={() => openBlackboxReport(order.id, order.originalId)}
                >
                  Отзыв о покупателе в BlackBox
                </Menu.Item>
              )}
              {!order.callStatus && (
                <Menu.Item
                  leftSection={<IconPhoneCall size={16} />}
                  onClick={() =>
                    openCallModal({
                      id: order.id,
                      title: `Обзвон: заказ #${order.originalId}`,
                      status: null,
                      note: order.callNote
                    })
                  }
                >
                  Добавить в обзвон
                </Menu.Item>
              )}
              {CANCELABLE.has(order.taskStatus) && (
                <>
                  <Menu.Divider />
                  <Menu.Item color="red" leftSection={<IconBan size={16} />} onClick={() => orderModals.cancel(order)}>
                    Снять задание
                  </Menu.Item>
                </>
              )}
            </Menu.Dropdown>
          </Menu>
        </Group>
      </Group>

      <SupplierTtnAlert order={order} />
      <OrderStatusNotice order={order} />
      <StockDecision order={order} />
      <CallBlock order={order} />
      <BasProgress order={order} />
      <OrderScreenshots key={order.id} order={order} />
      <BlackboxReportBlock order={order} configured={Boolean(blackbox.data?.configured)} />

      {(order.errorMessage ||
        order.failReason ||
        order.dataIssue ||
        (order.blockedReason && !DECISION.has(order.taskStatus))) && (
        <Alert
          color={order.taskStatus === 'FAILED' ? 'red' : 'yellow'}
          variant="light"
          icon={<IconAlertTriangle size={18} />}
          title={order.failReason ? FAIL_REASON[order.failReason] : 'Внимание'}
        >
          <Stack gap={4}>
            {order.errorMessage && <Text size="sm">{order.errorMessage}</Text>}
            {order.dataIssue && <Text size="sm">Данные заявки: {order.dataIssue}</Text>}
            {order.blockedReason && !DECISION.has(order.taskStatus) && <Text size="sm">{order.blockedReason}</Text>}
          </Stack>
        </Alert>
      )}

      <Grid gap="lg">
        <Grid.Col span={{ base: 12, lg: 8 }}>
          <Stack gap="lg">
            <Card>
              <Title order={3} mb="md">
                Товары
              </Title>
              <Table.ScrollContainer minWidth={520}>
                <Table>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Товар</Table.Th>
                      <Table.Th>Артикул</Table.Th>
                      <Table.Th ta="right">Кол-во</Table.Th>
                      <Table.Th ta="right">Цена</Table.Th>
                      <Table.Th ta="right">Скидка</Table.Th>
                      <Table.Th ta="right">Сумма со скидкой</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {order.items.map(item => (
                      <Table.Tr key={item.id}>
                        <Table.Td>
                          <Text size="sm" fw={500}>
                            {item.name ?? item.product?.name ?? 'Товар'}
                          </Text>
                          {item.variant && (
                            <Text size="xs" c="dimmed">
                              {item.variant}
                            </Text>
                          )}
                          <Group gap={4} mt={2}>
                            {item.skipTtn && (
                              <Badge size="xs" color="gray">
                                без ТТН
                              </Badge>
                            )}
                            {item.supplierIssue && (
                              <Badge size="xs" color="red">
                                {item.supplierIssue}
                              </Badge>
                            )}
                            <BaseBadges item={item} />
                          </Group>
                        </Table.Td>
                        <Table.Td ff="monospace" fz="sm">
                          {/* Верный артикул из базы - по нему исполнитель ищет у поставщика; из CRM - зачёркнут */}
                          {item.baseSku && item.baseSku !== item.sku ? (
                            <Tooltip label="Артикул из базы товаров - по нему исполнитель ищет у поставщика. Зачёркнут - как в CRM">
                              <div>
                                <div>{item.baseSku}</div>
                                <Text span size="xs" c="dimmed" td="line-through" ff="monospace">
                                  {orDash(item.sku)}
                                </Text>
                              </div>
                            </Tooltip>
                          ) : (
                            orDash(item.sku)
                          )}
                        </Table.Td>
                        <Table.Td ta="right" className="tabular-nums">
                          {item.quantity}
                        </Table.Td>
                        <Table.Td ta="right" className="tabular-nums">
                          {formatMoney(item.price)}
                          {order.balanceWait && (
                            <Text size="xs" c={item.purchasePrice ? 'dimmed' : 'orange'}>
                              Закупка {item.purchasePrice ? formatMoney(item.purchasePrice) : '— нет цены'}
                            </Text>
                          )}
                          {item.supplierPrice && item.supplierPrice !== item.price && (
                            <Tooltip label="Цена у поставщика">
                              <Text size="xs" c="orange">
                                {formatMoney(item.supplierPrice)}
                              </Text>
                            </Tooltip>
                          )}
                        </Table.Td>
                        <Table.Td ta="right" className="tabular-nums">
                          {item.discount && Number(item.discount) !== 0 ? (
                            <Text size="sm" c={Number(item.discount) < 0 ? 'orange' : undefined}>
                              {Number(item.discount) < 0
                                ? `+${formatMoney(-Number(item.discount))}`
                                : `−${formatMoney(item.discount)}`}
                            </Text>
                          ) : (
                            <Text size="sm" c="dimmed">
                              -
                            </Text>
                          )}
                        </Table.Td>
                        <Table.Td ta="right" className="tabular-nums" fw={500}>
                          {formatMoney(item.lineTotal ?? Number(item.price ?? 0) * item.quantity)}
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            </Card>

            <Card>
              <Title order={3} mb="md">
                Получатель и доставка
              </Title>
              <InfoGrid
                items={[
                  { label: 'Получатель', value: orDash(recipient) },
                  { label: 'Телефон', value: order.recipientPhone ? <CopyValue value={order.recipientPhone} /> : '-' },
                  { label: 'Служба доставки', value: order.deliveryMethod?.name ?? orDash(order.deliveryProvider) },
                  { label: 'Город', value: orDash(order.deliveryCity) },
                  {
                    label: 'Вид доставки',
                    value: order.deliveryKind ? DELIVERY_KIND[order.deliveryKind] : '-',
                    hidden: !order.deliveryKind
                  },
                  { label: 'Отделение', value: orDash(order.deliveryBranch), hidden: order.deliveryKind === 'DOORS' },
                  { label: 'Адрес', value: orDash(order.deliveryAddress), hidden: !order.deliveryAddress },
                  { label: 'Оплата', value: order.paymentMethod?.name ?? '-' },
                  { label: 'Сумма', value: formatMoney(order.paymentAmount) },
                  { label: 'Предоплата', value: formatMoney(order.prepaymentAmount), hidden: !order.prepaymentAmount },
                  { label: 'Комментарий', value: orDash(order.comment), hidden: !order.comment },
                  {
                    label: 'Комментарий для поставщика',
                    value: orDash(order.supplierComment),
                    hidden: !order.supplierComment
                  }
                ]}
              />
            </Card>
          </Stack>
        </Grid.Col>

        <Grid.Col span={{ base: 12, lg: 4 }}>
          <Stack gap="lg">
            <Card>
              <Title order={3} mb="md">
                Поставщик
              </Title>
              <SupplierCheckDetails order={order} />
              <InfoGrid
                cols={1}
                items={[
                  {
                    label: 'Поставщик',
                    value: order.supplier ? (
                      <Group gap={6}>
                        <span>{order.supplier.name}</span>
                        {order.supplierManual && (
                          <Badge size="xs" variant="outline" color="gray">
                            вручную
                          </Badge>
                        )}
                      </Group>
                    ) : (
                      <Text c="orange" size="sm">
                        не определён
                      </Text>
                    )
                  },
                  {
                    label: '№ заказа у поставщика',
                    value: order.supplierOrderId?.trim() ? (
                      <Group gap={6}>
                        <CopyValue value={order.supplierOrderId} />
                        {order.manualTaskChange?.action === 'LINK' && (
                          <Badge size="xs" variant="outline" color="blue">Привязан вручную</Badge>
                        )}
                      </Group>
                    ) : <LinkSupplierOrder order={order} />
                  },
                  { label: 'Размещён', value: formatDateTime(order.placedAt) },
                  {
                    // Мониторинг у поставщика (шаблон «Статус заказа»)
                    label: 'Статус у поставщика',
                    hidden: !order.supplierStatus && !order.supplierCanceledAt && !order.statusMonitor,
                    value: (
                      <Group gap={6} wrap="wrap">
                        {order.supplierStatus ? (
                          <SupplierStatusBadge status={order.supplierStatus} color={order.supplierStatusColor} />
                        ) : (
                          <Text size="sm">{order.statusMonitor ? 'ещё не проверялся' : '-'}</Text>
                        )}
                        {order.supplierCanceledAt && (
                          <Badge color="red" variant="light">
                            Отменён поставщиком {formatDateTime(order.supplierCanceledAt)}
                          </Badge>
                        )}
                        {!order.supplierCanceledAt && order.supplierStatusAt && (
                          <Text size="xs" c="dimmed">
                            с {formatDateTime(order.supplierStatusAt)}
                          </Text>
                        )}
                        {order.statusMonitor?.state === 'PLANNED' && (
                          <Text size="xs" c="dimmed">
                            · следующая проверка {order.statusMonitor.via === 'API' ? 'через API' : 'шаблоном'}{' '}
                            {order.statusMonitor.dueNow
                              ? order.statusMonitor.via === 'API'
                                ? 'в ближайшую минуту'
                                : 'уже в очереди'
                              : formatDateTime(order.statusMonitor.nextAt)}
                          </Text>
                        )}
                        {order.statusMonitor && order.statusMonitor.state !== 'PLANNED' && (
                          <Text size="xs" c={order.statusMonitor.state === 'OFF' ? 'orange' : 'dimmed'}>
                            · {order.statusMonitor.reason}
                          </Text>
                        )}
                      </Group>
                    )
                  },
                  { label: 'Попыток', value: order.attempts },
                  {
                    label: 'Работает',
                    value: order.lockedBy ? `${order.lockedBy}, ${formatRelative(order.lockedAt)}` : '-',
                    hidden: !order.lockedBy
                  }
                ]}
              />
            </Card>

            <Card>
              <Title order={3} mb="md">
                ТТН
              </Title>
              <SupplierTtnHistory order={order} />
              <InfoGrid
                cols={1}
                items={[
                  { label: 'Режим', value: order.ttnMode ? ORDER_TTN_MODE[order.ttnMode] : '-' },
                  { label: 'Номер', value: order.deliveryNumber ? <CopyValue value={order.deliveryNumber} /> : '-' },
                  { label: 'Ждём до', value: formatDateTime(order.ttnDeadline), hidden: !order.ttnDeadline },
                  {
                    label: 'PDF',
                    value: order.ttnFileDownloadUrl ? (
                      <Anchor href={order.ttnFileDownloadUrl} target="_blank" rel="noreferrer" size="sm">
                        <Group gap={4}>
                          <IconDownload size={14} /> Скачать
                        </Group>
                      </Anchor>
                    ) : order.ttnFileRequired ? (
                      'ещё нет'
                    ) : (
                      'не требуется'
                    )
                  },
                  { label: 'Ошибка загрузки PDF', value: order.ttnPdfLastError, hidden: !order.ttnPdfLastError }
                ]}
              />
            </Card>

            <Card>
              <Title order={3} mb="md">
                CRM
              </Title>
              <InfoGrid
                cols={1}
                items={[
                  { label: 'Статус в колонке CRM', value: crmColumnStatus(order) },
                  { label: 'Последняя ручная правка задания', hidden: !order.manualTaskChange,
                    value: order.manualTaskChange ? `${TASK_STATUS[order.manualTaskChange.from].label} → ${TASK_STATUS[order.manualTaskChange.to].label}, пользователь #${order.manualTaskChange.userId}, ${formatDateTime(order.manualTaskChange.at)}` : '-' },
                  { label: 'Автозаказ', value: order.autoOrder ? 'включён' : 'выключен' },
                  {
                    label: 'Отказ покупателя',
                    value: order.refusalStage
                      ? `${REFUSAL_STAGE[order.refusalStage]}, ${formatDateTime(order.refusedAt)}`
                      : '-',
                    hidden: !order.refusalStage
                  },
                  { label: 'Создана в CRM', value: formatDateTime(order.crmOrderTime) },
                  { label: 'Синхронизирована', value: formatRelative(order.syncedAt) }
                ]}
              />
            </Card>
          </Stack>
        </Grid.Col>
      </Grid>
    </>
  );
}

/** Что нашлось по позиции в базе товаров и остаток нашего склада */
function BaseBadges({ item }: { item: Order['items'][number] }) {
  if (!item.baseStatus) return null;
  const candidates = item.baseCandidates ?? [];
  return (
    <>
      {item.baseStatus === 'AMBIGUOUS' ? (
        <Tooltip
          multiline
          maw={360}
          label={candidates
            .map(
              c =>
                `${c.sku ?? '-'} / ${c.model ?? '-'}${c.ownStock ? ` · склад ${c.ownStock}` : ''}` +
                `${c.supplierStock != null ? ` · у поставщика ${c.supplierStock}` : ''} - ${c.name ?? ''}`
            )
            .join('\n')}
          style={{ whiteSpace: 'pre-line' }}
        >
          <Badge size="xs" color={BASE_STATUS.AMBIGUOUS.color}>
            {BASE_STATUS.AMBIGUOUS.label}: {candidates.length}
          </Badge>
        </Tooltip>
      ) : (
        <EnumBadge value={item.baseStatus} map={BASE_STATUS} size="xs" />
      )}
      {(item.ownStockQty ?? 0) > 0 && (
        <Badge size="xs" color="orange" variant="filled">
          на складе {item.ownStockQty}
        </Badge>
      )}
      {item.supplierStockQty !== null && (
        <Tooltip label="Наличие у поставщика по базе товаров (на сайте поставщика исполнитель проверяет сам)">
          <Badge size="xs" color={item.supplierStockQty > 0 ? 'teal' : 'red'} variant="light">
            {item.supplierStockQty > 0 ? `у поставщика ${item.supplierStockQty}` : 'у поставщика нет'}
          </Badge>
        </Tooltip>
      )}
    </>
  );
}
