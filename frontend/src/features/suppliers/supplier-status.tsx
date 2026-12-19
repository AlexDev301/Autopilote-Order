import { Badge, ColorSwatch, Group, Select, Text, Tooltip } from '@mantine/core';

import { SUPPLIER_STATUS_COLORS, type SupplierStatusColor } from '@/api/types';

import { STATUS_COLOR_LABEL } from './supplier-status-color';

/** Статус заказа у поставщика - цветной значок (отмена видна сразу) */
export function SupplierStatusBadge({
  status,
  color,
  at,
  size = 'sm'
}: {
  status: string;
  color: string | null | undefined;
  at?: string | null;
  size?: 'xs' | 'sm';
}) {
  const badge = (
    <Badge
      size={size}
      variant={color === 'red' ? 'filled' : 'light'}
      color={color ?? 'gray'}
      radius="sm"
      styles={{ label: { textTransform: 'none', whiteSpace: 'normal', overflow: 'visible' }, root: { height: 'auto' } }}
      py={2}
    >
      {status}
    </Badge>
  );
  return at ? (
    <Tooltip label={`Статус у поставщика с ${at}`} withArrow>
      {badge}
    </Tooltip>
  ) : (
    badge
  );
}

/** Выбор цвета статуса: «Авто» + цвета с образцом */
export function StatusColorSelect({
  value,
  auto,
  onChange,
  disabled,
  label
}: {
  value: SupplierStatusColor | null;
  auto: SupplierStatusColor;
  onChange: (v: SupplierStatusColor | null) => void;
  disabled?: boolean;
  label: string;
}) {
  const data = [
    { value: 'auto', label: `Авто (${STATUS_COLOR_LABEL[auto].toLowerCase()})` },
    ...SUPPLIER_STATUS_COLORS.map(c => ({ value: c, label: STATUS_COLOR_LABEL[c] }))
  ];
  const current = value ?? auto;
  return (
    <Select
      size="xs"
      data={data}
      value={value ?? 'auto'}
      onChange={v => onChange(!v || v === 'auto' ? null : (v as SupplierStatusColor))}
      allowDeselect={false}
      disabled={disabled}
      aria-label={label}
      leftSection={<ColorSwatch size={12} color={`var(--mantine-color-${current}-6)`} />}
      renderOption={({ option }) => (
        <Group gap={8} wrap="nowrap">
          <ColorSwatch size={12} color={`var(--mantine-color-${option.value === 'auto' ? auto : option.value}-6)`} />
          <Text size="xs">{option.label}</Text>
        </Group>
      )}
    />
  );
}
