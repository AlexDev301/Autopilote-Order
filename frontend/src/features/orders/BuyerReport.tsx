import { Badge, Group, Stack, Table, Text } from '@mantine/core';

import type { BlackboxTrack, Order } from '@/api/types';
import { formatDateTime } from '@/lib/format';

const ROLE: Record<'recipient' | 'customer', string> = { recipient: 'Получатель', customer: 'Покупатель' };

/** Отчёт BlackBox по заданию: сколько невыкупов, на какие ФИО, где и на какую сумму */
export function BuyerReportView({ order }: { order: Order }) {
  const report = order.buyerReport;
  if (!report) {
    return (
      <Text size="sm" c="dimmed">
        Подробности BlackBox недоступны - откройте задание заново.
      </Text>
    );
  }
  return (
    <Stack gap="xs">
      <Group gap="xs">
        <Badge color="dark" variant="filled">
          Невыкупов: {report.tracks}
          {report.allTracks !== undefined && report.allTracks !== report.tracks && ` из ${report.allTracks}`}
        </Badge>
        {report.totalCost > 0 && (
          <Badge color="red" variant="light">
            Убытки продавцов: {Math.round(report.totalCost)} грн
          </Badge>
        )}
        {report.rule && (
          <Text size="xs" c="dimmed">
            порог: от {report.rule.holdMinTracks} невыкупов
            {report.rule.holdMinLoss > 0 && ` или от ${report.rule.holdMinLoss} грн`}
            {report.rule.lookbackMonths > 0 ? `, считаются за ${report.rule.lookbackMonths} мес.` : ', за всё время'}
          </Text>
        )}
      </Group>
      {report.phones.map(p => (
        <Stack key={p.phone} gap={4}>
          <Text size="sm">
            <b>{ROLE[p.role]}</b> · {formatPhone(p.phone)} ·{' '}
            {p.found ? (
              <>в базе{p.names.length > 0 && <> как «{p.names.join('», «')}»</>}</>
            ) : (
              <Text span c="teal.7">
                не найден
              </Text>
            )}
            <Text span size="xs" c="dimmed">
              {' '}
              · проверено {formatDateTime(p.checkedAt)}
              {p.cached && ' (из кэша)'}
            </Text>
          </Text>
          {p.tracks.length > 0 && <TracksTable tracks={p.tracks} />}
        </Stack>
      ))}
    </Stack>
  );
}

function TracksTable({ tracks }: { tracks: BlackboxTrack[] }) {
  return (
    <Table withTableBorder fz="xs" maw={760} verticalSpacing={4}>
      <Table.Thead>
        <Table.Tr>
          <Table.Th>Дата</Table.Th>
          <Table.Th>Доставка</Table.Th>
          <Table.Th ta="right">Убыток</Table.Th>
          <Table.Th>Комментарий продавца</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {tracks.map((t, i) => (
          <Table.Tr key={i}>
            <Table.Td style={{ whiteSpace: 'nowrap' }}>{t.date ?? '-'}</Table.Td>
            <Table.Td>{[t.type, t.city, t.warehouse].filter(Boolean).join(', ') || '-'}</Table.Td>
            <Table.Td ta="right" style={{ whiteSpace: 'nowrap' }}>
              {t.cost !== null ? `${Math.round(t.cost)} грн` : '-'}
            </Table.Td>
            <Table.Td>{t.comment ?? '-'}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

/** 0501234567 → 050 123 45 67 */
function formatPhone(p: string) {
  return /^\d{10}$/.test(p) ? `${p.slice(0, 3)} ${p.slice(3, 6)} ${p.slice(6, 8)} ${p.slice(8)}` : p;
}
