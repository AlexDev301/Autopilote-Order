import { Card, Code, Group, Table, Text, Title } from '@mantine/core';
import { IconRobot } from '@tabler/icons-react';

import type { Order } from '@/api/types';
import { formatDateTime, formatMoney } from '@/lib/format';

/** Что BAS делает сейчас и какие значения передал (READ / COUNT с report=true в шаблоне) */
export function BasProgress({ order }: { order: Order }) {
  const vars = Object.entries(order.basVars ?? {});
  const working = order.taskStatus === 'PROCESSING' && order.basStep;
  const money = order.supplierCharged !== null || order.supplierBalance !== null;
  if (!working && vars.length === 0 && !money) return null;
  return (
    <Card>
      <Group gap="xs" mb="xs">
        <IconRobot size={18} />
        <Title order={4}>Исполнитель</Title>
      </Group>
      {working && (
        <Text size="sm" mb={vars.length ? 'sm' : 0}>
          Сейчас: <b>{order.basStep}</b>
          <Text span size="xs" c="dimmed">
            {' '}
            · {formatDateTime(order.basStepAt)}
          </Text>
        </Text>
      )}
      {money && (
        <Group gap="xl" mb={vars.length ? 'sm' : 0}>
          <div>
            <Text size="xs" c="dimmed">
              Списано у поставщика
            </Text>
            <Text fw={600} c="red.7" className="tabular-nums">
              {order.supplierCharged !== null ? `−${formatMoney(order.supplierCharged)}` : '-'}
            </Text>
          </div>
          <div>
            <Text size="xs" c="dimmed">
              Баланс после
            </Text>
            <Text fw={600} className="tabular-nums">
              {formatMoney(order.supplierBalance)}
            </Text>
          </div>
        </Group>
      )}
      {vars.length > 0 && (
        <Table fz="sm" withTableBorder maw={640}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th w={200}>Переменная</Table.Th>
              <Table.Th>Значение от исполнителя</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {vars.map(([k, v]) => (
              <Table.Tr key={k}>
                <Table.Td>
                  <Code>{k}</Code>
                </Table.Td>
                <Table.Td style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {v === null ? '-' : String(v)}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
    </Card>
  );
}
