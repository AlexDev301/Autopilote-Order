import {
  ActionIcon,
  Alert,
  Button,
  Card,
  Group,
  MultiSelect,
  NumberInput,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  Title,
  Tooltip
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { modals } from '@mantine/modals';
import { IconInfoCircle, IconPlus, IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { filesApi } from '@/api/services';
import type { ScreenshotRotation, ScreenshotRotationRule, TaskStatus } from '@/api/types';
import { formatBytes } from '@/lib/format';
import { TASK_STATUS } from '@/lib/labels';

import { useSaveSettings } from './hooks';

// Ряд правила выровнен по верхнему краю (MultiSelect растёт вниз); кнопка удаления - вровень с полями
const LABEL_OFFSET = 'calc(var(--input-label-size, 14px) * 1.55 + 4px)';
const STATUS_OPTIONS = (Object.keys(TASK_STATUS) as TaskStatus[]).map(k => ({ value: k, label: TASK_STATUS[k].label }));

/**
 * Ротация скриншотов BAS: в шаблоне можно снимать скриншоты до/после шагов, их становится много.
 * Правила «задания в этих статусах - удалять скриншоты старше N дней»; раз в час удаляются из S3.
 */
export function ScreenshotRotationCard({ value, readOnly }: { value: ScreenshotRotation; readOnly: boolean }) {
  const queryClient = useQueryClient();
  const save = useSaveSettings('Ротация скриншотов сохранена');
  const [cfg, setCfg] = useState<ScreenshotRotation>(value);
  const dirty = JSON.stringify(cfg) !== JSON.stringify(value);
  const [debounced] = useDebouncedValue(cfg, 400);

  const errors = [
    ...cfg.rules.flatMap((r, i) => [
      !r.statuses.length ? `Правило ${i + 1}: выберите статусы` : null,
      !(r.afterDays >= 1) ? `Правило ${i + 1}: срок от 1 дня` : null
    ]),
    cfg.orphanDays !== null && !(cfg.orphanDays >= 1) ? 'Скриншоты без задания: срок от 1 дня' : null
  ].filter(Boolean) as string[];

  // Сколько удалит с текущими (в т.ч. несохранёнными) правилами
  const preview = useQuery({
    queryKey: ['files', 'rotation-preview', JSON.stringify(debounced)],
    queryFn: () => filesApi.rotationPreview(debounced),
    enabled: errors.length === 0
  });

  const run = useMutation({
    mutationFn: filesApi.rotationRun,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['files'] }),
    meta: { successMessage: 'Старые скриншоты удалены' }
  });

  const setRule = (i: number, patch: Partial<ScreenshotRotationRule>) =>
    setCfg(c => ({ ...c, rules: c.rules.map((r, j) => (j === i ? { ...r, ...patch } : r)) }));

  const confirmRun = () =>
    modals.openConfirmModal({
      title: 'Удалить старые скриншоты сейчас?',
      children: (
        <Text size="sm">
          По сохранённым правилам удалится {preview.data?.toDelete.count ?? 0} скриншотов (
          {formatBytes(preview.data?.toDelete.bytes ?? 0)}). Восстановить их будет нельзя.
        </Text>
      ),
      labels: { confirm: 'Удалить', cancel: 'Отмена' },
      confirmProps: { color: 'red' },
      onConfirm: () => run.mutate()
    });

  return (
    <Card>
      <Group justify="space-between" align="flex-start" mb={4}>
        <Title order={3}>Ротация скриншотов</Title>
        <Switch
          label="Включена"
          checked={cfg.enabled}
          disabled={readOnly}
          onChange={e => {
            const v = e.currentTarget.checked;
            setCfg(c => ({ ...c, enabled: v }));
          }}
        />
      </Group>
      <Text size="sm" c="dimmed" mb="md">
        Скриншоты, которые исполнитель снимает по шагам шаблона и при ошибках, удаляются автоматически раз в час: для
        заданий в выбранных статусах - когда скриншоту больше указанного числа дней. Если подходят несколько правил,
        действует самый короткий срок.
      </Text>

      <Stack gap="sm">
        {cfg.rules.map((r, i) => (
          <Group key={i} gap="xs" align="flex-start" wrap="nowrap">
            <MultiSelect
              label="Задания в статусах"
              data={STATUS_OPTIONS}
              value={r.statuses}
              onChange={v => setRule(i, { statuses: v as TaskStatus[] })}
              disabled={readOnly}
              searchable
              style={{ flex: 1 }}
            />
            <NumberInput
              label="Удалять старше, дней"
              min={1}
              max={3650}
              value={r.afterDays}
              onChange={v => setRule(i, { afterDays: typeof v === 'number' ? v : 0 })}
              disabled={readOnly}
              w={180}
            />
            {!readOnly && (
              <Tooltip label="Удалить правило">
                <ActionIcon
                  variant="subtle"
                  color="red"
                  size="lg"
                  mt={LABEL_OFFSET}
                  aria-label={`Удалить правило ${i + 1}`}
                  onClick={() => setCfg(c => ({ ...c, rules: c.rules.filter((_, j) => j !== i) }))}
                >
                  <IconTrash size={16} />
                </ActionIcon>
              </Tooltip>
            )}
          </Group>
        ))}
        {!readOnly && (
          <Group>
            <Button
              size="xs"
              variant="light"
              leftSection={<IconPlus size={14} />}
              onClick={() => setCfg(c => ({ ...c, rules: [...c.rules, { statuses: [], afterDays: 14 }] }))}
            >
              Правило
            </Button>
          </Group>
        )}

        <SimpleGrid cols={{ base: 1, md: 3 }} spacing="md" mt="xs">
          <Switch
            label="Удалять скриншоты без задания"
            description="Загружены без номера задания"
            checked={cfg.orphanDays !== null}
            disabled={readOnly}
            onChange={e => {
              const v = e.currentTarget.checked;
              setCfg(c => ({ ...c, orphanDays: v ? 30 : null }));
            }}
          />
          <Switch
            label="Не удалять скриншоты тикетов"
            description="Приложенные к тикетам об ошибках"
            checked={cfg.keepTicketShots}
            disabled={readOnly}
            onChange={e => {
              const v = e.currentTarget.checked;
              setCfg(c => ({ ...c, keepTicketShots: v }));
            }}
          />
          <Switch
            label="Не удалять скриншоты ошибок"
            description="Снятые исполнителем в момент ошибки"
            checked={cfg.keepErrorShots}
            disabled={readOnly}
            onChange={e => {
              const v = e.currentTarget.checked;
              setCfg(c => ({ ...c, keepErrorShots: v }));
            }}
          />
        </SimpleGrid>
        {cfg.orphanDays !== null && (
          <NumberInput
            label="Скриншоты без задания: удалять старше, дней"
            min={1}
            max={3650}
            value={cfg.orphanDays}
            onChange={v => setCfg(c => ({ ...c, orphanDays: typeof v === 'number' ? v : 0 }))}
            disabled={readOnly}
            maw={320}
          />
        )}

        {errors.length > 0 && (
          <Alert color="red" icon={<IconInfoCircle size={18} />}>
            {errors.join('. ')}
          </Alert>
        )}

        {preview.data && (
          <Alert color={cfg.enabled ? 'blue' : 'gray'} icon={<IconInfoCircle size={18} />}>
            Сейчас скриншотов: <b>{preview.data.total.count}</b> ({formatBytes(preview.data.total.bytes)}). По этим
            правилам удалится: <b>{preview.data.toDelete.count}</b> ({formatBytes(preview.data.toDelete.bytes)})
            {preview.data.keptForTickets > 0 && `; приложены к тикетам и останутся: ${preview.data.keptForTickets}`}.
            {!cfg.enabled && ' Ротация выключена - автоматически ничего не удаляется.'}
          </Alert>
        )}

        {!readOnly && (
          <Group justify="flex-end">
            <Tooltip label="Сначала сохраните изменения" disabled={!dirty}>
              <Button
                variant="default"
                color="red"
                disabled={dirty || !preview.data?.toDelete.count}
                loading={run.isPending}
                onClick={confirmRun}
              >
                Удалить сейчас
              </Button>
            </Tooltip>
            <Button
              disabled={!dirty || errors.length > 0}
              loading={save.isPending}
              onClick={() => save.mutate({ screenshotRotation: cfg })}
            >
              Сохранить
            </Button>
          </Group>
        )}
      </Stack>
    </Card>
  );
}
