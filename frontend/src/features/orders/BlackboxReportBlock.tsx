import { Alert, Button, Group, Text } from '@mantine/core';
import { IconMessageReport } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';

import { qk } from '@/api/query-keys';
import { blackboxApi } from '@/api/services';
import type { Order } from '@/api/types';
import { formatDateTime } from '@/lib/format';

import { openBlackboxReport } from '../blackbox/report-modal';

/**
 * Отзыв в BlackBox по заданию: если покупатель не забрал / отказался - предлагаем добавить отзыв;
 * если уже отправили - показываем когда и кто.
 */
export function BlackboxReportBlock({ order, configured }: { order: Order; configured: boolean }) {
  const reports = useQuery({
    queryKey: qk.blackbox.reports({ orderId: order.id }),
    queryFn: () => blackboxApi.reports({ orderId: order.id }),
    enabled: configured
  });
  if (!configured || !reports.data) return null;

  if (reports.data.length) {
    return (
      <Alert color="gray" variant="light" icon={<IconMessageReport size={20} />} title="Отзыв в BlackBox отправлен">
        {reports.data.map(r => (
          <Text key={r.id} size="sm">
            ТТН {r.ttn}
            {r.cost ? `, убытки ${Math.round(r.cost)} грн` : ''}
            {r.comment ? `, «${r.comment}»` : ''} - {r.createdBy.replace(/^user:/, '')}, {formatDateTime(r.createdAt)}
          </Text>
        ))}
      </Alert>
    );
  }

  const notPickedUp = order.outcome === 'RETURNED' || Boolean(order.refusedAt);
  if (!notPickedUp) return null;
  return (
    <Alert color="red" variant="light" icon={<IconMessageReport size={20} />} title="Покупатель не забрал заказ">
      <Group justify="space-between" gap="sm" wrap="wrap">
        <Text size="sm">Добавьте отзыв в BlackBox, чтобы другие продавцы видели этот невыкуп.</Text>
        <Button size="xs" color="red" variant="light" onClick={() => openBlackboxReport(order.id, order.originalId)}>
          Отзыв в BlackBox
        </Button>
      </Group>
    </Alert>
  );
}
