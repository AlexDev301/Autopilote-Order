import { Box, Group, SimpleGrid, Skeleton, Text, Tooltip } from '@mantine/core';
import { IconInfoCircle } from '@tabler/icons-react';
import type { OrderTotals as Amounts } from '@/api/types';
import { formatMoney } from '@/lib/format';

export function OrderTotals({ data, count }: { data?: Amounts; count?: number }) {
  const metrics = [
    {
      title: 'Сумма заказов',
      value: data?.sales,
      hint: 'Полная сумма заказов из CRM по всем страницам. Предоплата покупателя входит в эту сумму.'
    },
    {
      title: 'Закупка',
      value: data?.purchase,
      hint: 'Сохранённая закупочная цена каждой позиции × количество. Включены все выбранные статусы.'
    },
    {
      title: 'Плановая прибыль',
      value: data?.profit,
      color: data?.profit == null ? undefined : Number(data.profit) < 0 ? 'red' : 'teal',
      hint: 'Сумма из CRM минус закупка по заказам, где обе суммы известны. Доставка и комиссии не вычитаются.'
    },
    {
      title: 'Осталось оплатить',
      value: data?.payable,
      hint: 'Закупка за вычетом списаний по каждому заказу. Исключены отмены, отказы, возвраты, свой склад, заказы без оплаты поставщику и неподтверждённые оплаты.'
    },
    {
      title: 'Оплата не подтверждена',
      value: data?.unconfirmed,
      color: data?.unconfirmedCount ? 'orange' : undefined,
      hint: 'Закупка по оформленным или потенциально оформленным заказам без данных о списании. Баланс после заказа не подтверждает сумму платежа.'
    }
  ];

  return (
    <Box px="md" py="sm" style={{ borderBottom: '1px solid var(--mantine-color-default-border)' }} aria-live="polite">
      <Group gap="xs" mb="xs">
        <Text size="xs" fw={600} c="dimmed">
          По всей выборке · {count === undefined ? 'Обновление…' : `заказов ${count}`}
        </Text>
        {data && data.unconfirmedCount > 0 && (
          <Text c="orange" size="xs">
            Без подтверждения оплаты · {data.unconfirmedCount}
          </Text>
        )}
      </Group>
      <SimpleGrid type="container" cols={{ base: 2, '36rem': 3, '58rem': 5 }} spacing="md" verticalSpacing="xs">
        {metrics.map(m => (
          <Box key={m.title} miw={0}>
            <Tooltip label={m.hint} withArrow multiline w={270} events={{ hover: true, focus: true, touch: true }}>
              <Group
                gap={4}
                wrap="nowrap"
                tabIndex={0}
                w="fit-content"
                maw="100%"
                c="dimmed"
                style={{ cursor: 'help' }}
              >
                <Text size="xs">{m.title}</Text>
                <IconInfoCircle size={14} style={{ flexShrink: 0 }} />
              </Group>
            </Tooltip>
            {data ? (
              <Text fw={650} size="lg" c={m.color} className="tabular-nums" style={{ overflowWrap: 'anywhere' }}>
                {formatMoney(m.value)}
              </Text>
            ) : (
              <Skeleton height={21} width="70%" mt={5} />
            )}
          </Box>
        ))}
      </SimpleGrid>
      {data && (data.missingProfit > 0 || data.missingPayment > 0) && (
        <Text size="xs" c="orange" mt="xs">
          Неполные итоги. {data.missingSales > 0 && `Без суммы CRM — ${data.missingSales}. `}
          {data.missingPurchase > 0 && `Без полной закупочной цены — ${data.missingPurchase}. `}
          {data.missingProfit > 0 && `Исключено из прибыли — ${data.missingProfit}. `}
          {data.missingPayment > 0 && `Для ${data.missingPayment} заказов не определена сумма оплаты или поставщик.`}
        </Text>
      )}
    </Box>
  );
}
