import { Badge, Card, Group, Image, SimpleGrid, Stack, Text, Title, UnstyledButton } from '@mantine/core';
import { IconCamera } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { ordersApi } from '@/api/services';
import type { Order, OrderScreenshot } from '@/api/types';
import { ImageViewer } from '@/components/ImageViewer';
import { QueryError } from '@/components/ui';
import { formatBytes, formatDateTime } from '@/lib/format';

const PHASE: Record<NonNullable<OrderScreenshot['phase']>, { label: string; color: string }> = {
  BEFORE: { label: 'до шага', color: 'blue' },
  AFTER: { label: 'после шага', color: 'teal' },
  ERROR: { label: 'ошибка', color: 'red' },
  OTHER: { label: 'другое', color: 'gray' }
};

/** Скриншоты исполнителя по заданию: по настройке шагов шаблона и при ошибках */
export function OrderScreenshots({ order }: { order: Order }) {
  const shots = useQuery({
    queryKey: ['orders', order.id, 'screenshots', order.screenshotCount],
    queryFn: () => ordersApi.screenshots(order.id),
    enabled: order.screenshotCount > 0
  });
  // Открытый в окне просмотра скриншот
  const [viewing, setViewing] = useState<number | null>(null);
  if (order.screenshotCount === 0) return null;
  const list = shots.data ?? [];
  return (
    <Card>
      <Group gap="xs" mb="sm">
        <IconCamera size={18} />
        <Title order={4}>Скриншоты</Title>
        <Badge variant="light" color="gray">
          {order.screenshotCount}
        </Badge>
      </Group>
      {shots.isError ? (
        <QueryError error={shots.error} onRetry={() => void shots.refetch()} />
      ) : (
        <SimpleGrid cols={{ base: 1, xs: 2, md: 3, lg: 4 }} spacing="sm">
          {list.map((s, i) => (
            <Stack key={s.id} gap={4}>
              <UnstyledButton onClick={() => setViewing(i)} aria-label="Открыть скриншот" style={{ cursor: 'zoom-in' }}>
                <Image
                  src={s.url}
                  alt={s.step ?? 'Скриншот'}
                  h={140}
                  fit="cover"
                  radius="sm"
                  fallbackSrc="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"
                  style={{ border: '1px solid var(--mantine-color-default-border)' }}
                />
              </UnstyledButton>
              <Group gap={6} wrap="nowrap">
                {s.phase && (
                  <Badge size="xs" variant="light" color={PHASE[s.phase].color}>
                    {PHASE[s.phase].label}
                  </Badge>
                )}
                <Text size="xs" c="dimmed" className="tabular-nums">
                  {formatDateTime(s.createdAt)} · {formatBytes(s.size)}
                </Text>
              </Group>
              {s.step && (
                <Text size="xs" lineClamp={2}>
                  {s.step}
                </Text>
              )}
            </Stack>
          ))}
        </SimpleGrid>
      )}
      <ImageViewer
        images={list.map(s => ({
          url: s.url,
          title: s.step ?? 'Скриншот',
          meta: (
            <Group gap={6}>
              {s.phase && (
                <Badge size="xs" variant="light" color={PHASE[s.phase].color}>
                  {PHASE[s.phase].label}
                </Badge>
              )}
              {formatDateTime(s.createdAt)} · {formatBytes(s.size)}
            </Group>
          )
        }))}
        index={viewing}
        onIndex={setViewing}
        onClose={() => setViewing(null)}
      />
    </Card>
  );
}
