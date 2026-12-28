import { Button, Center, Checkbox, Group, Menu, Text } from '@mantine/core';
import { IconChevronDown, IconChecks, IconX } from '@tabler/icons-react';
import { useState } from 'react';
import { ordersApi, type OrderSelection } from '@/api/services';
import type { Order, OrdersQuery } from '@/api/types';
import { useAuth } from '@/features/auth/auth-context';
import { notify } from '@/lib/notify';
import { BulkDialog } from './BulkOrders';
import { titles, type Choice } from './bulk-labels';

const snapshot = ({
  id,
  originalId,
  taskStatus,
  supplierId,
  updatedAt,
  supplierTtnReview,
  ttnChange
}: Order): OrderSelection => ({
  id,
  originalId,
  taskStatus,
  supplierId,
  updatedAt,
  supplierTtnReview: ttnChange === 'PENDING' ? null : supplierTtnReview
});
export function useBulkOrders(query: OrdersQuery, items: Order[], total: number, disabled: boolean) {
  const admin = useAuth().hasRole('ADMIN');
  const key = JSON.stringify({ ...query, page: undefined, limit: undefined, includeTotals: undefined });
  const [active, setActive] = useState(false);
  const [selection, setSelection] = useState({ key, rows: new Map<number, OrderSelection>() });
  const [loading, setLoading] = useState(false);
  const [choice, setChoice] = useState<Choice | null>(null);
  if (selection.key !== key) setSelection({ key, rows: new Map() });
  const selected = selection.rows;
  const count = selected.size;
  const checked = items.filter(o => selected.has(o.id)).length;
  const locked = disabled || loading || !!choice;
  function toggle(orders: Order[], value: boolean) {
    const rows = new Map(selected);
    for (const o of orders) {
      if (!value) rows.delete(o.id);
      else if (!rows.has(o.id)) rows.set(o.id, snapshot(o));
    }
    setSelection({ key, rows });
  }
  async function all() {
    setLoading(true);
    try {
      const list = await ordersApi.selection(query);
      setSelection(prev => (prev.key === key ? { key, rows: new Map(list.map(o => [o.id, o])) } : prev));
    } catch (err) {
      notify.error(err);
    } finally {
      setLoading(false);
    }
  }
  const clear = () => setSelection({ key, rows: new Map() });
  return {
    active,
    isSelected: (o: Order) => active && selected.has(o.id),
    toggleRow: (o: Order) => {
      if (active && !locked) toggle([o], !selected.has(o.id));
    },
    toggleMode: (
      <Button
        variant={active ? 'light' : 'default'}
        leftSection={active ? <IconX size={16} /> : <IconChecks size={16} />}
        aria-pressed={active}
        disabled={loading || !!choice}
        onClick={() => {
          clear();
          setActive(!active);
        }}
      >
        {active ? 'Выйти из режима выбора' : 'Массовые действия'}
      </Button>
    ),
    column: {
      accessor: 'selection',
      width: 56,
      titleStyle: { paddingInline: 12 },
      cellsStyle: () => ({ paddingInline: 12 }),
      title: (
        <Center miw={20}>
          <Checkbox
            size="sm"
            aria-label="Выбрать страницу"
            checked={!!items.length && checked === items.length}
            indeterminate={checked > 0 && checked < items.length}
            disabled={locked || !items.length}
            onChange={e => toggle(items, e.currentTarget.checked)}
          />
        </Center>
      ),
      render: (o: Order) => (
        <Center miw={20} onClick={e => e.stopPropagation()}>
          <Checkbox
            size="sm"
            aria-label={'Выбрать заявку #' + o.originalId}
            checked={selected.has(o.id)}
            disabled={locked}
            onChange={e => toggle([o], e.currentTarget.checked)}
          />
        </Center>
      )
    },
    toolbar: active && (
      <Group gap="sm" px="md" py="xs" bg="var(--mantine-primary-color-light)">
        <Text size="sm" fw={600}>
          Выбрано {count}
        </Text>
        <Menu position="bottom-start" withinPortal>
          <Menu.Target>
            <Button size="xs" disabled={locked || !count} rightSection={<IconChevronDown size={14} />}>
              Действия с выбранными
            </Button>
          </Menu.Target>
          <Menu.Dropdown>
            {(Object.keys(titles) as Choice[]).map(c =>
              !admin && (c === 'STATUS' || c === 'CONFIRM') ? null : (
                <Menu.Item key={c} color={c === 'CANCEL' ? 'red' : undefined} onClick={() => setChoice(c)}>
                  {titles[c]}
                </Menu.Item>
              )
            )}
          </Menu.Dropdown>
        </Menu>
        {count < total && (
          <Button size="xs" variant="subtle" loading={loading} disabled={locked} onClick={all}>
            Выбрать все по фильтрам ({total})
          </Button>
        )}
        <Button size="xs" variant="subtle" color="gray" disabled={locked || !count} onClick={clear}>
          Снять выделение
        </Button>
      </Group>
    ),
    dialog: choice && (
      <BulkDialog
        choice={choice}
        selected={selected}
        onClose={finished => {
          setChoice(null);
          if (finished) clear();
        }}
      />
    )
  };
}
