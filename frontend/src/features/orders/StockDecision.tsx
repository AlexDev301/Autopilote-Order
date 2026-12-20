import { Alert, Badge, Button, Card, Group, Stack, Table, Text, ThemeIcon, Title } from '@mantine/core';
import { modals } from '@mantine/modals';
import {
  IconArrowsSplit,
  IconBan,
  IconBuildingStore,
  IconBuildingWarehouse,
  IconHomeCheck,
  IconPlayerPlay,
  IconRefresh,
  IconUserExclamation
} from '@tabler/icons-react';

import type { Order, SupplierCandidate } from '@/api/types';
import { formatDateTime, orDash } from '@/lib/format';

import { BuyerReportView } from './BuyerReport';
import { useOrderMutations } from './hooks';
import { orderModals } from './order-modals';

/**
 * Решение по заданию, которое ждёт оператора (AWAITING_DECISION): товар есть на нашем складе
 * и/или покупатель в чёрном списке BlackBox. Плюс плашки: отправка со своего склада (OWN_STOCK)
 * и покупатель из чёрного списка, по которому уже решили отправлять.
 */
export function StockDecision({ order }: { order: Order }) {
  if (order.taskStatus === 'AWAITING_DECISION') {
    const choice = order.decisionReasons.includes('SUPPLIER_CHOICE');
    // Ждёт ли решения ещё и по складу / BlackBox (пустой список - старые задания, это склад)
    const other = !choice || order.decisionReasons.some(r => r !== 'SUPPLIER_CHOICE');
    return (
      <>
        {choice && <SupplierChoice order={order} />}
        {other && <AwaitingDecision order={order} />}
      </>
    );
  }
  return (
    <>
      {order.taskStatus === 'OWN_STOCK' && <OwnStock order={order} />}
      {order.buyerRisk === 'FLAGGED' && <FlaggedBuyer order={order} />}
      {order.buyerRisk === 'NOTICE' && <NoticeBuyer order={order} />}
    </>
  );
}

function AwaitingDecision({ order }: { order: Order }) {
  const { decide, recheckStock, recheckBuyer } = useOrderMutations(order.id);
  const inStock = order.items.filter(i => (i.ownStockQty ?? 0) > 0);
  // Задания, вставшие на решение до появления причин, - это склад
  const hasStock = order.decisionReasons.includes('OWN_STOCK') || order.decisionReasons.length === 0;
  const hasBuyer = order.decisionReasons.includes('BUYER_RISK');

  const title =
    hasStock && hasBuyer
      ? 'Нужно решение: товар на складе, а покупатель в чёрном списке'
      : hasBuyer
        ? 'Покупатель в чёрном списке BlackBox'
        : 'Товар есть на нашем складе';
  const subtitle = hasBuyer
    ? 'Покупатель уже не забирал посылки с наложенным платежом. Решите: отправить всё равно, со своего склада или снять задание. Пока решения нет, исполнитель задание не получает.'
    : 'Выберите, откуда отправлять заказ. Пока решения нет, исполнитель это задание не получает.';

  const confirmSupplier = () =>
    modals.openConfirmModal({
      title: hasBuyer ? 'Отправить, несмотря на BlackBox?' : 'Отправка от поставщика',
      children: (
        <Text size="sm">
          {order.placementUncertain && (
            <Text component="span" display="block" c="red" fw={600} mb="sm">
              Проверьте кабинет поставщика. Подтверждайте только если заказа там нет.
            </Text>
          )}
          Задание уйдёт исполнителю: заказ оформится у поставщика{order.supplier ? ` «${order.supplier.name}»` : ''},
          как обычно.
          {hasBuyer && ' Риск невыкупа остаётся - при необходимости запросите предоплату у покупателя в CRM.'}
        </Text>
      ),
      labels: { confirm: order.placementUncertain ? 'Проверил, заказа нет. Передать поставщику' : hasBuyer ? 'Всё равно отправить' : 'Передать поставщику', cancel: 'Отмена' },
      onConfirm: () => decide.mutate({ source: 'SUPPLIER', confirmNoOrder: order.placementUncertain })
    });

  return (
    <Card style={{ borderColor: `var(--mantine-color-${hasBuyer ? 'red' : 'orange'}-5)`, borderWidth: 2 }}>
      <Group align="flex-start" gap="md" wrap="nowrap">
        <ThemeIcon size={44} radius="md" color={hasBuyer ? 'red' : 'orange'} variant="light">
          {hasBuyer ? <IconUserExclamation size={24} /> : <IconBuildingWarehouse size={24} />}
        </ThemeIcon>
        <Stack gap="sm" style={{ flex: 1, minWidth: 0 }}>
          <div>
            <Title order={3}>{title}</Title>
            <Text size="sm" c="dimmed">
              {subtitle}
            </Text>
          </div>

          {hasBuyer && <BuyerReportView order={order} />}

          {hasStock && inStock.length > 0 && (
            <>
              {hasBuyer && (
                <Text fw={600} size="sm">
                  Товар на нашем складе
                </Text>
              )}
              <Table withTableBorder fz="sm" maw={760}>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Товар</Table.Th>
                    <Table.Th ta="right">В заказе</Table.Th>
                    <Table.Th ta="right">На складе</Table.Th>
                    <Table.Th ta="right">У поставщика</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {inStock.map(i => (
                    <Table.Tr key={i.id}>
                      <Table.Td>
                        {i.name ?? i.baseName ?? i.product?.name}
                        {i.variant && (
                          <Text span size="xs" c="dimmed">
                            {' '}
                            - {i.variant}
                          </Text>
                        )}
                      </Table.Td>
                      <Table.Td ta="right">{i.quantity}</Table.Td>
                      <Table.Td ta="right">
                        <Badge color={(i.ownStockQty ?? 0) >= i.quantity ? 'teal' : 'yellow'}>
                          {i.ownStockQty} шт.
                        </Badge>
                      </Table.Td>
                      <Table.Td ta="right">
                        <SupplierStock qty={i.supplierStockQty} />
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
              {inStock.some(i => (i.ownStockQty ?? 0) < i.quantity) && (
                <Text size="xs" c="yellow.8">
                  Остатка хватает не на всё количество - проверьте склад перед отправкой.
                </Text>
              )}
            </>
          )}

          <Group gap="xs">
            {hasStock && (
              <Button
                color="orange"
                leftSection={<IconHomeCheck size={16} />}
                onClick={() => orderModals.ownStock(order)}
              >
                Со своего склада
              </Button>
            )}
            <Button
              variant="default"
              leftSection={hasBuyer ? <IconPlayerPlay size={16} /> : <IconBuildingStore size={16} />}
              onClick={confirmSupplier}
              loading={decide.isPending}
            >
              {hasBuyer ? 'Всё равно отправить' : 'От поставщика'}
            </Button>
            {hasBuyer && (
              <Button
                variant="light"
                color="red"
                leftSection={<IconBan size={16} />}
                onClick={() => orderModals.cancel(order)}
              >
                Снять задание
              </Button>
            )}
            {hasBuyer && !hasStock && (
              <Button
                variant="subtle"
                color="gray"
                leftSection={<IconHomeCheck size={16} />}
                onClick={() => orderModals.ownStock(order)}
              >
                Со своего склада
              </Button>
            )}
            {hasStock && (
              <Button
                variant="subtle"
                color="gray"
                leftSection={<IconRefresh size={16} />}
                onClick={() => recheckStock.mutate()}
                loading={recheckStock.isPending}
              >
                Перепроверить остатки
              </Button>
            )}
            {hasBuyer && (
              <Button
                variant="subtle"
                color="gray"
                leftSection={<IconRefresh size={16} />}
                onClick={() => recheckBuyer.mutate()}
                loading={recheckBuyer.isPending}
              >
                Перепроверить в BlackBox
              </Button>
            )}
          </Group>
        </Stack>
      </Group>
    </Card>
  );
}

/**
 * Товары заявки по базе товаров у разных поставщиков: оператор выбирает, кому отдать всю заявку
 * (или другого поставщика, или снимает задание). Пока выбора нет, исполнитель задание не получает.
 */
function SupplierChoice({ order }: { order: Order }) {
  const { update } = useOrderMutations(order.id);
  const candidates = order.supplierCandidates ?? [];

  const choose = (c: SupplierCandidate) =>
    modals.openConfirmModal({
      title: `Отдать заявку «${c.name}»?`,
      children: (
        <Text size="sm">
          Весь заказ оформится у поставщика «{c.name}», включая товары других поставщиков. Проверьте, что у него есть
          все позиции.
        </Text>
      ),
      labels: { confirm: 'Отдать заявку', cancel: 'Отмена' },
      onConfirm: () => update.mutate({ supplierId: c.supplierId })
    });

  return (
    <Card style={{ borderColor: 'var(--mantine-color-orange-5)', borderWidth: 2 }}>
      <Group align="flex-start" gap="md" wrap="nowrap">
        <ThemeIcon size={44} radius="md" color="orange" variant="light">
          <IconArrowsSplit size={24} />
        </ThemeIcon>
        <Stack gap="sm" style={{ flex: 1, minWidth: 0 }}>
          <div>
            <Title order={3}>Товары у разных поставщиков</Title>
            <Text size="sm" c="dimmed">
              По базе товаров позиции заявки относятся к разным поставщикам. Выберите, кому отдать заявку. Пока выбора
              нет, исполнитель задание не получает.
            </Text>
          </div>

          {candidates.length > 0 && (
            <Table withTableBorder fz="sm" maw={760}>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Поставщик</Table.Th>
                  <Table.Th>Товары</Table.Th>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {candidates.map(c => (
                  <Table.Tr key={c.supplierId}>
                    <Table.Td fw={600} style={{ whiteSpace: 'nowrap' }}>
                      {c.name}
                    </Table.Td>
                    <Table.Td>
                      {c.items.map((name, i) => (
                        <Text key={i} size="sm">
                          {name}
                        </Text>
                      ))}
                    </Table.Td>
                    <Table.Td ta="right">
                      <Button
                        size="xs"
                        variant="light"
                        leftSection={<IconBuildingStore size={14} />}
                        onClick={() => choose(c)}
                        loading={update.isPending && update.variables?.supplierId === c.supplierId}
                      >
                        Выбрать
                      </Button>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}

          <Group gap="xs">
            <Button
              variant="default"
              leftSection={<IconBuildingStore size={16} />}
              onClick={() => orderModals.supplier(order)}
            >
              Другой поставщик
            </Button>
            <Button
              variant="light"
              color="red"
              leftSection={<IconBan size={16} />}
              onClick={() => orderModals.cancel(order)}
            >
              Снять задание
            </Button>
          </Group>
        </Stack>
      </Group>
    </Card>
  );
}

/** Наличие у поставщика по базе товаров: помогает решить, откуда отправлять */
function SupplierStock({ qty }: { qty: number | null }) {
  if (qty === null)
    return (
      <Text span size="xs" c="dimmed">
        -
      </Text>
    );
  return qty > 0 ? (
    <Badge color="teal" variant="light">
      {qty} шт.
    </Badge>
  ) : (
    <Badge color="red" variant="light">
      нет
    </Badge>
  );
}

/** Покупатель есть в BlackBox, но ниже порога из настроек - задание не задерживается */
function NoticeBuyer({ order }: { order: Order }) {
  return (
    <Alert
      color="gray"
      variant="light"
      icon={<IconUserExclamation size={20} />}
      title="Есть записи в BlackBox - ниже порога"
    >
      <Stack gap="xs">
        <Text size="sm">Порог из настроек не достигнут, заказ обрабатывается как обычно.</Text>
        <BuyerReportView order={order} />
      </Stack>
    </Alert>
  );
}

/** Покупатель в чёрном списке, но задание идёт дальше (решили отправлять или режим «только пометка») */
function FlaggedBuyer({ order }: { order: Order }) {
  return (
    <Alert
      color="dark"
      variant="light"
      icon={<IconUserExclamation size={20} />}
      title="Покупатель в чёрном списке BlackBox"
    >
      <Stack gap="xs">
        <BuyerReportView order={order} />
        <Text size="xs" c="dimmed">
          {order.decidedAt
            ? `Решили отправлять: ${orDash(order.decidedBy?.replace(/^user:/, ''))}, ${formatDateTime(order.decidedAt)}`
            : 'Задание не задерживается: в настройках выбрано «только пометка».'}
        </Text>
      </Stack>
    </Alert>
  );
}

function OwnStock({ order }: { order: Order }) {
  const { decide } = useOrderMutations(order.id);
  const toSupplier = () =>
    modals.openConfirmModal({
      title: 'Передать поставщику?',
      children: (
        <Text size="sm">
          {order.placementUncertain && (
            <Text component="span" display="block" c="red" fw={600} mb="sm">
              Проверьте кабинет поставщика. Подтверждайте только если заказа там нет.
            </Text>
          )}
          Задание вернётся в очередь исполнителя, заказ оформится у поставщика.
          {order.deliveryNumber && ` ТТН ${order.deliveryNumber} останется в задании - если она не нужна, уберите её.`}
        </Text>
      ),
      labels: { confirm: order.placementUncertain ? 'Проверил, заказа нет. Передать поставщику' : 'Передать поставщику', cancel: 'Отмена' },
      onConfirm: () => decide.mutate({ source: 'SUPPLIER', confirmNoOrder: order.placementUncertain })
    });

  return (
    <Alert color="indigo" variant="light" icon={<IconHomeCheck size={20} />} title="Отправка со своего склада">
      <Stack gap="xs">
        <Text size="sm">
          Исполнитель это задание не выполняет.{' '}
          {order.deliveryNumber ? (
            <>
              ТТН: <b>{order.deliveryNumber}</b> - записана в заявку CRM.
            </>
          ) : (
            'ТТН ещё нет: укажите её в CRM или здесь - «Ещё» → «ТТН и режим отправки».'
          )}
        </Text>
        <Text size="xs" c="dimmed">
          Решение: {orDash(order.decidedBy?.replace(/^user:/, ''))}, {formatDateTime(order.decidedAt)}
        </Text>
        <Group>
          <Button
            size="xs"
            variant="light"
            color="indigo"
            leftSection={<IconBuildingStore size={14} />}
            onClick={toSupplier}
          >
            Передать поставщику
          </Button>
        </Group>
      </Stack>
    </Alert>
  );
}
