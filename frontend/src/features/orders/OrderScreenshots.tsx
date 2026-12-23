import {
  ActionIcon,
  Badge,
  Button,
  Card,
  Checkbox,
  Group,
  Image,
  SimpleGrid,
  Stack,
  Text,
  Title,
  Tooltip,
  UnstyledButton
} from '@mantine/core';
import { modals } from '@mantine/modals';
import { IconCamera, IconTrash, IconSelectAll } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { qk } from '@/api/query-keys';
import { ordersApi } from '@/api/services';
import type { Order, OrderScreenshot } from '@/api/types';
import { ImageViewer } from '@/components/ImageViewer';
import { QueryError } from '@/components/ui';
import { useAuth } from '@/features/auth/auth-context';
import { notify } from '@/lib/notify';
import { formatBytes, formatDateTime } from '@/lib/format';

const PHASE: Record<NonNullable<OrderScreenshot['phase']>, { label: string; color: string }> = {
  BEFORE: { label: 'до шага', color: 'blue' },
  AFTER: { label: 'после шага', color: 'teal' },
  ERROR: { label: 'ошибка', color: 'red' },
  OTHER: { label: 'другое', color: 'gray' }
};

/** Скриншоты исполнителя по заданию: по настройке шагов шаблона и при ошибках */
export function OrderScreenshots({ order }: { order: Order }) {
  const { hasRole } = useAuth();
  const admin = hasRole('ADMIN');
  const queryClient = useQueryClient();
  const shots = useQuery({
    refetchOnMount: 'always',
    queryKey: ['orders', order.id, 'screenshots', order.screenshotCount],
    queryFn: () => ordersApi.screenshots(order.id),
    enabled: order.screenshotCount > 0
  });
  const [viewing, setViewing] = useState<number | null>(null);
  // null — обычный просмотр. Храним ID, чтобы обновление галереи не меняло выбор.
  const [selection, setSelection] = useState<Set<number> | null>(null);
  const list = shots.data ?? [];
  const selected = list.filter(s => selection?.has(s.id));
  const bulk = admin && selection !== null;
  const toggle = (id: number) =>
    setSelection(prev => {
      if (!prev) return null;
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const remove = useMutation({
    mutationFn: async (ids: number[]) => {
      const result = { deleted: 0, detached: 0, failed: [] as number[] };
      for (let i = 0; i < ids.length; i += 50) {
        const batch = await ordersApi.removeScreenshots(order.id, ids.slice(i, i + 50));
        result.deleted += batch.deleted;
        result.detached += batch.detached;
        result.failed.push(...batch.failed);
      }
      return result;
    },
    onSuccess: ({ deleted, detached, failed }) => {
      setSelection(bulk && failed.length ? new Set(failed) : null);
      const total = deleted + detached;
      const detail = detached ? ` Вложения тикетов сохранены (${detached}).` : '';
      if (failed.length) {
        notify.error(
          new Error(
            `Убрано из задания — ${total}. Осталось из выбранных — ${failed.length}.${detail} Проверьте хранилище и привязку к ТТН.`
          ),
          'Не все скриншоты удалены'
        );
      } else {
        notify.success(`Удалено из задания — ${total}.${detail}`);
      }
    },
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: qk.orders.all }),
        queryClient.invalidateQueries({ queryKey: qk.files.all })
      ]);
    }
  });

  const confirmRemove = (items: OrderScreenshot[]) => {
    const first = items[0];
    if (!first || remove.isPending) return;
    const ids = items.map(s => s.id);
    modals.openConfirmModal({
      title: ids.length === 1 ? 'Удалить скриншот?' : `Удалить выбранные скриншоты (${ids.length})?`,
      children: (
        <Stack gap="xs">
          <Text size="sm">
            Задание №{order.id} · Заказ CRM №{order.originalId}
          </Text>
          {ids.length === 1 && (
            <Text size="sm" fw={500}>
              {first.step ?? 'Скриншот'} · {formatDateTime(first.createdAt)}
            </Text>
          )}
          <Text size="sm">
            Вложения тикетов останутся в тикетах. Остальные выбранные снимки будут безвозвратно удалены из хранилища.
          </Text>
        </Stack>
      ),
      labels: { confirm: 'Удалить', cancel: 'Отмена' },
      confirmProps: { color: 'red' },
      onConfirm: () => remove.mutate(ids)
    });
  };

  const viewingIndex = list.findIndex(s => s.id === viewing);
  if (order.screenshotCount === 0) return null;
  return (
    <Card>
      <Group gap="xs" mb="sm" justify="space-between">
        <Group gap="xs">
          <IconCamera size={18} />
          <Title order={4}>Скриншоты</Title>
          <Badge variant="light" color="gray">
            {shots.data?.length ?? order.screenshotCount}
          </Badge>
        </Group>
        {admin &&
          list.length > 0 &&
          (bulk ? (
            <Group gap="xs">
              <Button size="xs" variant="default" disabled={remove.isPending} onClick={() => setSelection(null)}>
                Отмена
              </Button>
              <Button
                size="xs"
                color="red"
                leftSection={<IconTrash size={15} />}
                loading={remove.isPending}
                disabled={!selected.length}
                onClick={() => confirmRemove(selected)}
              >
                Удалить выбранные ({selected.length})
              </Button>
            </Group>
          ) : (
            <Button
              size="xs"
              variant="default"
              leftSection={<IconSelectAll size={15} />}
              disabled={remove.isPending}
              onClick={() => setSelection(new Set())}
            >
              Массовое удаление
            </Button>
          ))}
      </Group>
      {bulk && list.length > 0 && (
        <Group mb="sm" gap="sm">
          <Checkbox
            label="Выбрать все"
            checked={selected.length === list.length}
            indeterminate={selected.length > 0 && selected.length < list.length}
            disabled={remove.isPending}
            onChange={() => setSelection(new Set(selected.length === list.length ? [] : list.map(s => s.id)))}
          />
          <Text size="xs" c="dimmed">
            Выбрано {selected.length} из {list.length}
          </Text>
        </Group>
      )}
      {shots.isError ? (
        <QueryError error={shots.error} onRetry={() => void shots.refetch()} />
      ) : (
        <SimpleGrid cols={{ base: 1, xs: 2, md: 3, lg: 4 }} spacing="sm">
          {list.map((s, i) => {
            const checked = selection?.has(s.id) ?? false;
            const image = (
              <Image
                src={s.url}
                alt={s.step ?? 'Скриншот'}
                h={140}
                fit="cover"
                radius="sm"
                fallbackSrc="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"
                style={{
                  border: '1px solid var(--mantine-color-default-border)',
                  outline: checked ? '2px solid var(--mantine-primary-color-filled)' : undefined
                }}
              />
            );
            return (
              <Stack key={s.id} gap={4} style={{ minWidth: 0 }}>
                {bulk ? (
                  <label style={{ position: 'relative', cursor: 'pointer' }}>
                    {image}
                    <Checkbox
                      pos="absolute"
                      top={8}
                      left={8}
                      checked={checked}
                      disabled={remove.isPending}
                      aria-label={`Выбрать скриншот ${i + 1}`}
                      onChange={() => toggle(s.id)}
                    />
                  </label>
                ) : (
                  <UnstyledButton
                    onClick={() => setViewing(s.id)}
                    aria-label={`Открыть скриншот ${i + 1}`}
                    style={{ cursor: 'zoom-in' }}
                  >
                    {image}
                  </UnstyledButton>
                )}
                <Group gap={6} wrap="nowrap">
                  {s.phase && (
                    <Badge size="xs" variant="light" color={PHASE[s.phase].color}>
                      {PHASE[s.phase].label}
                    </Badge>
                  )}
                  <Text size="xs" c="dimmed" className="tabular-nums">
                    {formatDateTime(s.createdAt)} · {formatBytes(s.size)}
                  </Text>
                  {admin && !bulk && (
                    <Tooltip label="Удалить скриншот">
                      <ActionIcon
                        size="sm"
                        variant="subtle"
                        color="red"
                        ml="auto"
                        disabled={remove.isPending}
                        aria-label={`Удалить скриншот ${i + 1}`}
                        onClick={() => confirmRemove([s])}
                      >
                        <IconTrash size={15} />
                      </ActionIcon>
                    </Tooltip>
                  )}
                </Group>
                {s.step && (
                  <Text size="xs" lineClamp={2}>
                    {s.step}
                  </Text>
                )}
              </Stack>
            );
          })}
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
        index={viewingIndex < 0 ? null : viewingIndex}
        onIndex={i => setViewing(list[i]?.id ?? null)}
        onClose={() => setViewing(null)}
      />
    </Card>
  );
}
