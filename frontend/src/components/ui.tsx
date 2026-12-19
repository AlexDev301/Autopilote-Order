/**
 * Небольшие переиспользуемые элементы интерфейса.
 * Всё, что повторяется на 2+ страницах, - здесь, чтобы страницы выглядели единообразно.
 */
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Code,
  CopyButton,
  Group,
  Paper,
  ScrollArea,
  SimpleGrid,
  Stack,
  Text,
  ThemeIcon,
  Title,
  Tooltip,
  type MantineSpacing
} from '@mantine/core';
import { IconAlertTriangle, IconCheck, IconCopy, IconRefresh } from '@tabler/icons-react';
import type { ComponentType, ReactNode } from 'react';

import { getErrorMessage } from '@/lib/errors';
import type { EnumMeta } from '@/lib/labels';

export function PageHeader({
  title,
  description,
  actions,
  icon: Icon
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  icon?: ComponentType<{ size?: number | string; stroke?: number }>;
}) {
  return (
    <Group justify="space-between" align="flex-start" mb="lg" wrap="wrap" gap="md">
      <Group gap="md" wrap="nowrap" align="center">
        {Icon && (
          <ThemeIcon size={42} radius="md" variant="default" c="dimmed" visibleFrom="xs">
            <Icon size={22} stroke={1.6} />
          </ThemeIcon>
        )}
        <div>
          <Title order={1}>{title}</Title>
          {description && (
            <Text c="dimmed" size="sm" mt={2}>
              {description}
            </Text>
          )}
        </div>
      </Group>
      {actions && <Group gap="xs">{actions}</Group>}
    </Group>
  );
}

/** Бейдж значения enum по словарю из lib/labels */
export function EnumBadge<K extends string>({
  value,
  map,
  size = 'sm'
}: {
  value: K;
  map: Record<K, EnumMeta>;
  size?: string;
}) {
  const meta = map[value] ?? { label: value, color: 'gray' };
  return (
    <Badge color={meta.color} size={size}>
      {meta.label}
    </Badge>
  );
}

/**
 * Ошибка запроса с кнопкой «Повторить». title - для действий («Не удалось проверить номер»),
 * mt/mb - отступ, когда блок стоит сразу после формы или перед таблицей.
 */
export function QueryError({
  error,
  onRetry,
  title = 'Не удалось загрузить данные',
  mt,
  mb
}: {
  error: unknown;
  onRetry?: () => void;
  title?: string;
  mt?: MantineSpacing;
  mb?: MantineSpacing;
}) {
  return (
    <Alert color="red" variant="light" icon={<IconAlertTriangle size={18} />} title={title} mt={mt} mb={mb}>
      <Stack gap="xs" align="flex-start">
        <Text size="sm">{getErrorMessage(error)}</Text>
        {onRetry && (
          <Button size="xs" variant="light" color="red" leftSection={<IconRefresh size={14} />} onClick={onRetry}>
            Повторить
          </Button>
        )}
      </Stack>
    </Alert>
  );
}

/** Значение + кнопка копирования (ключи, коды, ID) */
export function CopyValue({ value, label, mono = true }: { value: string; label?: string; mono?: boolean }) {
  return (
    <Group gap={4} wrap="nowrap">
      <Text size="sm" ff={mono ? 'monospace' : undefined} style={{ wordBreak: 'break-all' }}>
        {label ?? value}
      </Text>
      <CopyButton value={value} timeout={1500}>
        {({ copied, copy }) => (
          <Tooltip label={copied ? 'Скопировано' : 'Копировать'}>
            <ActionIcon size="sm" color={copied ? 'teal' : 'gray'} onClick={copy} aria-label="Копировать">
              {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
            </ActionIcon>
          </Tooltip>
        )}
      </CopyButton>
    </Group>
  );
}

/**
 * Кнопка «скопировать JSON» одним нажатием: план задания, сценарий шаблона.
 * Объект копируется с отступами, строка - как есть.
 */
export function CopyJsonButton({
  value,
  label = 'Копировать JSON',
  size = 'xs',
  variant = 'light'
}: {
  value: unknown;
  label?: string;
  size?: 'xs' | 'sm';
  variant?: 'light' | 'default' | 'subtle';
}) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return (
    <CopyButton value={text} timeout={1500}>
      {({ copied, copy }) => (
        <Button
          size={size}
          variant={variant}
          color={copied ? 'teal' : undefined}
          leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
          onClick={copy}
        >
          {copied ? 'Скопировано' : label}
        </Button>
      )}
    </CopyButton>
  );
}

/** Сетка «подпись - значение» для карточек сущностей */
export function InfoGrid({
  items,
  cols = 2
}: {
  items: { label: string; value: ReactNode; hidden?: boolean }[];
  cols?: number;
}) {
  return (
    <SimpleGrid cols={{ base: 1, sm: cols }} spacing="md" verticalSpacing="sm">
      {items
        .filter(i => !i.hidden)
        .map(i => (
          <div key={i.label}>
            <Text size="xs" c="dimmed" fw={500} tt="uppercase" lts={0.3}>
              {i.label}
            </Text>
            <div style={{ fontSize: 'var(--mantine-font-size-sm)', marginTop: 2 }}>{i.value}</div>
          </div>
        ))}
    </SimpleGrid>
  );
}

export function JsonView({ value, maxHeight = 360 }: { value: unknown; maxHeight?: number }) {
  return (
    <ScrollArea.Autosize mah={maxHeight} type="auto">
      <Code block style={{ fontSize: 12 }}>
        {JSON.stringify(value, null, 2)}
      </Code>
    </ScrollArea.Autosize>
  );
}

export function StatCard({
  label,
  value,
  hint,
  color = 'brand',
  icon: Icon,
  onClick
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  color?: string;
  icon?: ComponentType<{ size?: number | string; stroke?: number }>;
  onClick?: () => void;
}) {
  return (
    <Paper
      withBorder
      p="md"
      shadow="xs"
      onClick={onClick}
      style={{ cursor: onClick ? 'pointer' : undefined, transition: 'transform 120ms ease, box-shadow 120ms ease' }}
      className={onClick ? 'stat-card-clickable' : undefined}
    >
      <Group justify="space-between" align="flex-start" wrap="nowrap">
        <div>
          <Text size="xs" c="dimmed" fw={600} tt="uppercase" lts={0.4}>
            {label}
          </Text>
          <Text fz={28} fw={700} className="tabular-nums" lh={1.2} mt={4}>
            {value}
          </Text>
          {hint && (
            <Text size="xs" c="dimmed" mt={2}>
              {hint}
            </Text>
          )}
        </div>
        {Icon && (
          <ThemeIcon color={color} variant="light" size={38} radius="md">
            <Icon size={20} stroke={1.7} />
          </ThemeIcon>
        )}
      </Group>
    </Paper>
  );
}

/** Пустое состояние таблицы/раздела */
export function EmptyState({
  title,
  description,
  action
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <Stack align="center" gap={6} py="xl">
      <Text fw={600}>{title}</Text>
      {description && (
        <Text size="sm" c="dimmed" ta="center" maw={420}>
          {description}
        </Text>
      )}
      {action}
    </Stack>
  );
}
