import { ActionIcon, Badge, Button, Card, Group, NumberInput, Stack, Text, Tooltip } from '@mantine/core';
import { modals } from '@mantine/modals';
import { IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DataTable } from 'mantine-datatable';
import { useState } from 'react';

import { qk } from '@/api/query-keys';
import { templatesApi } from '@/api/services';
import type { TemplateSlot, TemplateVersion } from '@/api/types';
import { QueryError } from '@/components/ui';
import { useAuth } from '@/features/auth/auth-context';
import { formatDateTime } from '@/lib/format';
import { TEMPLATE_VARIANT } from '@/lib/labels';

/** Окно «Очистить старые»: сколько последних неактивных версий оставить */
function CleanupForm({ onSubmit, total }: { onSubmit: (keepLast: number) => void; total: number }) {
  const [keep, setKeep] = useState<number>(3);
  return (
    <Stack>
      <Text size="sm">
        Активная версия остаётся всегда. Из неактивных ({total}) останутся самые новые, остальные удалятся без
        возможности восстановления.
      </Text>
      <NumberInput
        label="Сколько последних неактивных версий оставить"
        min={0}
        max={100}
        value={keep}
        onChange={v => setKeep(typeof v === 'number' ? v : 0)}
        data-autofocus
      />
      <Group justify="flex-end">
        <Button variant="default" onClick={() => modals.closeAll()}>
          Отмена
        </Button>
        <Button
          color="red"
          disabled={total <= keep}
          onClick={() => {
            modals.closeAll();
            onSubmit(keep);
          }}
        >
          Удалить {Math.max(0, total - keep)}
        </Button>
      </Group>
    </Stack>
  );
}

/** История версий одного варианта; откат и удаление затрагивают только этот вариант */
export function TemplateVersions({ supplierId, variant }: { supplierId: number; variant: TemplateSlot }) {
  const { hasRole } = useAuth();
  const isAdmin = hasRole('ADMIN');
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<TemplateVersion[]>([]);
  const versions = useQuery({
    queryKey: qk.suppliers.versions(supplierId, variant),
    queryFn: () => templatesApi.versions(supplierId, variant)
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: qk.suppliers.templates(supplierId) });
  const activate = useMutation({
    mutationFn: (templateId: number) => templatesApi.activate(supplierId, templateId),
    onSuccess: refresh,
    meta: { successMessage: 'Версия активирована' }
  });
  const remove = useMutation({
    mutationFn: (ids: number[]) => templatesApi.deleteVersions(supplierId, ids),
    onSuccess: () => {
      setSelected([]);
      return refresh();
    },
    meta: { successMessage: 'Версии удалены' }
  });
  const cleanup = useMutation({
    mutationFn: (keepLast: number) => templatesApi.cleanupVersions(supplierId, keepLast, variant),
    onSuccess: () => {
      setSelected([]);
      return refresh();
    },
    meta: { successMessage: 'Старые версии удалены' }
  });

  const inactive = (versions.data ?? []).filter(v => !v.isActive);

  const confirmActivate = (v: TemplateVersion) =>
    modals.openConfirmModal({
      title: `Активировать версию ${v.version}?`,
      children: (
        <Text size="sm">
          Задания варианта «{TEMPLATE_VARIANT[variant].label}» исполнитель начнёт оформлять по этой версии. Другие
          варианты не изменятся.
        </Text>
      ),
      labels: { confirm: 'Активировать', cancel: 'Отмена' },
      onConfirm: () => activate.mutate(v.id)
    });

  const confirmDelete = (list: TemplateVersion[]) =>
    modals.openConfirmModal({
      title: list.length === 1 ? `Удалить версию ${list[0]?.version}?` : `Удалить версии: ${list.length}?`,
      children: (
        <Text size="sm">
          {list.map(v => `v${v.version}`).join(', ')} удалятся вместе со страницами, шагами и окнами. Восстановить их
          будет нельзя.
        </Text>
      ),
      labels: { confirm: 'Удалить', cancel: 'Отмена' },
      confirmProps: { color: 'red' },
      onConfirm: () => remove.mutate(list.map(v => v.id))
    });

  const openCleanup = () =>
    modals.open({
      title: 'Очистить старые версии',
      children: <CleanupForm total={inactive.length} onSubmit={keep => cleanup.mutate(keep)} />
    });

  if (versions.isError) return <QueryError error={versions.error} onRetry={() => void versions.refetch()} />;
  return (
    <Stack gap="sm">
      {isAdmin && inactive.length > 0 && (
        <Group justify="space-between">
          <Text size="sm" c="dimmed">
            Версий: {versions.data?.length ?? 0}, неактивных: {inactive.length}. Отметьте ненужные или очистите старые
            разом.
          </Text>
          <Group gap="xs">
            <Button
              size="xs"
              color="red"
              variant="light"
              leftSection={<IconTrash size={14} />}
              disabled={!selected.length}
              loading={remove.isPending}
              onClick={() => confirmDelete(selected)}
            >
              Удалить выбранные{selected.length ? ` (${selected.length})` : ''}
            </Button>
            <Button size="xs" variant="default" loading={cleanup.isPending} onClick={openCleanup}>
              Очистить старые
            </Button>
          </Group>
        </Group>
      )}
      <Card p={0}>
        <DataTable<TemplateVersion>
          minHeight={160}
          records={versions.data ?? []}
          fetching={versions.isFetching}
          noRecordsText="Версий ещё нет"
          horizontalSpacing="md"
          {...(isAdmin && {
            selectedRecords: selected,
            onSelectedRecordsChange: setSelected,
            isRecordSelectable: (v: TemplateVersion) => !v.isActive
          })}
          columns={[
            { accessor: 'version', title: 'Версия', render: v => <Text fw={600}>v{v.version}</Text> },
            { accessor: 'name', title: 'Название' },
            {
              accessor: 'content',
              title: 'Состав',
              render: v => `${v._count.supplierForms} стр. · ${v._count.popups} окон`
            },
            { accessor: 'createdAt', title: 'Создана', render: v => formatDateTime(v.createdAt) },
            {
              accessor: 'isActive',
              title: '',
              textAlign: 'right',
              render: v =>
                v.isActive ? (
                  <Badge color="teal">Активна</Badge>
                ) : (
                  isAdmin && (
                    <Group gap={6} justify="flex-end" wrap="nowrap">
                      <Button
                        size="xs"
                        variant="light"
                        onClick={() => confirmActivate(v)}
                        loading={activate.isPending && activate.variables === v.id}
                      >
                        Активировать
                      </Button>
                      <Tooltip label="Удалить версию">
                        <ActionIcon
                          variant="subtle"
                          color="red"
                          aria-label={`Удалить версию ${v.version}`}
                          onClick={() => confirmDelete([v])}
                        >
                          <IconTrash size={16} />
                        </ActionIcon>
                      </Tooltip>
                    </Group>
                  )
                )
            }
          ]}
        />
      </Card>
    </Stack>
  );
}
