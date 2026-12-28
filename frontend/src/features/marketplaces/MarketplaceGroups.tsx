import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  MultiSelect,
  Stack,
  Text,
  TextInput,
  Tooltip
} from '@mantine/core';
import { modals } from '@mantine/modals';
import { IconPencil, IconPlus, IconTrash } from '@tabler/icons-react';
import { useState } from 'react';
import { http } from '@/api/http';
import { getErrorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';

import type { Directory, MarketGroup } from './groups';
const endpoint = '/marketplaces/groups';
const palette = ['blue', 'violet', 'teal', 'orange', 'grape', 'cyan', 'indigo'] as const;
const color = (id: number) => palette[(id - 1) % palette.length];

export function GroupBadge({ group }: { group: MarketGroup }) {
  return (
    <Badge variant="light" tt="none" title={group.name} color={color(group.id)} maw="100%">
      {group.name}
    </Badge>
  );
}

export function GroupFilter({
  data,
  active,
  onSelect
}: {
  data: Directory;
  active: string;
  onSelect: (value: string) => void;
}) {
  const counts = new Map<number | null, number>();
  for (const a of data.items) counts.set(a.groupId, (counts.get(a.groupId) ?? 0) + 1);
  const choices = [
    { id: 'all', name: 'Все группы', count: data.items.length, color: 'gray' },
    ...data.groups.map(g => ({ id: String(g.id), name: g.name, count: counts.get(g.id) ?? 0, color: color(g.id) })),
    { id: 'none', name: 'Без группы', count: counts.get(null) ?? 0, color: 'gray' }
  ];
  return (
    <Group gap="xs" mb="md" role="group" aria-label="Фильтр по группе">
      {choices.map(c => (
        <Button
          key={c.id}
          size="xs"
          radius="xl"
          variant={active === c.id ? 'filled' : 'default'}
          color={c.color}
          aria-pressed={active === c.id}
          onClick={() => onSelect(c.id)}
          title={c.name}
          maw="100%"
          rightSection={
            <Text span size="xs" opacity={0.75}>
              {c.count}
            </Text>
          }
        >
          {c.name}
        </Button>
      ))}
    </Group>
  );
}

function GroupForm({
  data,
  group,
  inline,
  onSave,
  onClose
}: {
  data: Directory;
  group?: MarketGroup;
  inline: boolean;
  onSave: (group: MarketGroup) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(group?.name ?? '');
  const [initial] = useState(() =>
    group ? data.items.filter(a => a.groupId === group.id).map(a => String(a.id)) : []
  );
  const [selected, setSelected] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const options = data.items
    .filter(a => a.groupId === null || initial.includes(String(a.id)))
    .map(a => ({ value: String(a.id), label: a.name + ' · #' + a.id }));
  async function save() {
    setError('');
    setBusy(true);
    try {
      const addIds = selected.filter(i => !initial.includes(i)).map(Number);
      const removeIds = initial.filter(i => !selected.includes(i)).map(Number);
      const result = group
        ? await http.put<MarketGroup>(endpoint + '/' + group.id, { name, previousName: group.name, addIds, removeIds })
        : await http.post<MarketGroup>(endpoint, { name, addIds });
      notify.success(group ? 'Группа сохранена' : 'Группа создана');
      onSave(result.data);
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      opened
      title={group ? 'Изменить группу' : 'Создать группу'}
      onClose={() => {
        if (!busy) onClose();
      }}
      size="md"
    >
      <form
        onSubmit={e => {
          e.preventDefault();
          e.stopPropagation();
          void save();
        }}
      >
        <Stack>
          <TextInput
            label="Название группы"
            placeholder="Например, Prom или Rozetka"
            value={name}
            required
            maxLength={60}
            data-autofocus
            onChange={e => setName(e.currentTarget.value)}
          />
          {!inline && (
            <MultiSelect
              label="Кабинеты в группе"
              description="Выберите свободные кабинеты. Перенести кабинет из другой группы можно в его настройках."
              searchable
              clearable
              hidePickedOptions
              placeholder={!selected.length ? 'Можно добавить позже' : undefined}
              nothingFoundMessage="Нет доступных кабинетов"
              data={options}
              value={selected}
              onChange={setSelected}
            />
          )}
          {error && <Alert color="red">{error}</Alert>}
          <Group justify="end">
            <Button variant="default" disabled={busy} onClick={onClose}>
              Отмена
            </Button>
            <Button type="submit" loading={busy} disabled={!name.trim()}>
              {group ? 'Сохранить группу' : 'Создать группу'}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

export function GroupsDialog({
  data,
  onClose,
  refresh,
  onCreated
}: {
  data: Directory;
  onClose: () => void;
  refresh: () => void;
  onCreated?: (group: MarketGroup) => void;
}) {
  const [editing, setEditing] = useState<MarketGroup | 'new' | null>(onCreated || !data.groups.length ? 'new' : null);
  async function remove(group: MarketGroup) {
    try {
      await http.delete(endpoint + '/' + group.id, { params: { previousName: group.name } });
      notify.success('Группа удалена. Кабинеты сохранены.');
      refresh();
    } catch (e) {
      notify.error(e);
      refresh();
    }
  }
  if (editing)
    return (
      <GroupForm
        data={data}
        group={editing === 'new' ? undefined : editing}
        inline={!!onCreated}
        onSave={group => {
          refresh();
          if (onCreated) {
            onCreated(group);
            onClose();
          } else setEditing(null);
        }}
        onClose={() => {
          if (onCreated || !data.groups.length) onClose();
          else setEditing(null);
        }}
      />
    );
  return (
    <Modal opened title="Группы маркетплейсов" onClose={onClose} size="lg">
      <Stack>
        <Group justify="space-between">
          <Text c="dimmed" size="sm">
            Один кабинет может входить в одну группу.
          </Text>
          <Button size="xs" leftSection={<IconPlus size={14} />} onClick={() => setEditing('new')}>
            Создать группу
          </Button>
        </Group>
        {data.groups.map(g => (
          <Group justify="space-between" key={g.id} wrap="nowrap">
            <Stack gap={2} miw={0}>
              <GroupBadge group={g} />
              <Text size="xs" c="dimmed">
                Кабинетов в группе {data.items.filter(a => a.groupId === g.id).length}
              </Text>
            </Stack>
            <Group gap="xs" wrap="nowrap">
              <Tooltip label="Изменить название и состав">
                <ActionIcon aria-label={'Изменить группу ' + g.name} variant="default" onClick={() => setEditing(g)}>
                  <IconPencil size={16} />
                </ActionIcon>
              </Tooltip>
              <Tooltip label="Удалить группу">
                <ActionIcon
                  aria-label={'Удалить группу ' + g.name}
                  variant="subtle"
                  color="red"
                  onClick={() =>
                    modals.openConfirmModal({
                      title: 'Удалить группу «' + g.name + '»?',
                      children: (
                        <Text size="sm">
                          Кабинеты перейдут в «Без группы». Шаблоны, история и расписание проверок сохранятся.
                        </Text>
                      ),
                      labels: { confirm: 'Удалить группу', cancel: 'Отмена' },
                      confirmProps: { color: 'red' },
                      onConfirm: () => void remove(g)
                    })
                  }
                >
                  <IconTrash size={16} />
                </ActionIcon>
              </Tooltip>
            </Group>
          </Group>
        ))}
        {!data.groups.length && (
          <Text size="sm" c="dimmed">
            Групп пока нет.
          </Text>
        )}
      </Stack>
    </Modal>
  );
}
