import { Alert, Button, Group, Text } from '@mantine/core';
import { IconPhoneCall } from '@tabler/icons-react';

import type { Order } from '@/api/types';
import { EnumBadge } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { CALL_REASON, CALL_STATUS } from '@/lib/labels';

import { openCallModal } from '../analytics/call-hooks';

/** Обзвон по заданию: почему нужен звонок, статус и заметка оператора */
export function CallBlock({ order }: { order: Order }) {
  if (!order.callStatus) return null;
  const open = order.callStatus === 'TO_CALL' || order.callStatus === 'NO_ANSWER';
  return (
    <Alert
      color={open ? 'red' : 'gray'}
      variant="light"
      icon={<IconPhoneCall size={20} />}
      title={
        <Group gap="xs">
          <span>Обзвон покупателя</span>
          <EnumBadge value={order.callStatus} map={CALL_STATUS} size="sm" />
        </Group>
      }
    >
      <Group justify="space-between" align="flex-end" wrap="wrap" gap="sm">
        <div>
          <Text size="sm">
            {order.callReason ? CALL_REASON[order.callReason] : 'Отметил оператор'}
            {order.callMarkedAt && (
              <Text span size="xs" c="dimmed">
                {' '}
                · с {formatDateTime(order.callMarkedAt)}
              </Text>
            )}
          </Text>
          {order.callNote && (
            <Text size="sm" mt={4} style={{ whiteSpace: 'pre-line' }}>
              {order.callNote}
            </Text>
          )}
          {order.callUpdatedAt && (
            <Text size="xs" c="dimmed" mt={4}>
              Обновил {order.callUpdatedBy?.replace(/^user:/, '')}, {formatDateTime(order.callUpdatedAt)}
            </Text>
          )}
        </div>
        <Button
          size="xs"
          variant="default"
          onClick={() =>
            openCallModal({
              id: order.id,
              title: `Обзвон: заказ #${order.originalId}`,
              status: order.callStatus,
              note: order.callNote
            })
          }
        >
          Изменить
        </Button>
      </Group>
    </Alert>
  );
}
