import { ActionIcon, Button, Group, Text, Textarea, TextInput, Tooltip } from '@mantine/core';
import { IconPlus, IconTrash } from '@tabler/icons-react';

import { formatBytes } from '@/lib/format';

import type { FragmentsState } from './use-fragments';

/** Вкладки фрагментов HTML (страницы сайта поставщика) и поле для вставки разметки */
export function FragmentsEditor({
  state,
  activeId,
  onActive,
  minRows = 6
}: {
  state: FragmentsState;
  activeId: string;
  onActive: (id: string) => void;
  minRows?: number;
}) {
  const active = state.fragments.find(f => f.id === activeId) ?? state.fragments[0]!;
  return (
    <div>
      <Group gap={6} mb="xs" wrap="wrap">
        {state.fragments.map(f => (
          <Button
            key={f.id}
            size="compact-sm"
            variant={f.id === active.id ? 'filled' : 'default'}
            onClick={() => onActive(f.id)}
          >
            {f.label || 'Без названия'}
            {f.content ? '' : ' (пусто)'}
          </Button>
        ))}
        <Tooltip label="Ещё страница (корзина, оформление…)">
          <ActionIcon variant="light" aria-label="Добавить фрагмент" onClick={() => onActive(state.add())}>
            <IconPlus size={16} />
          </ActionIcon>
        </Tooltip>
      </Group>
      <Group gap="xs" wrap="nowrap" mb="xs">
        <TextInput
          aria-label="Название фрагмента"
          placeholder="Название: корзина, оформление…"
          value={active.label}
          onChange={e => state.update(active.id, { label: e.currentTarget.value })}
          w={260}
        />
        <Text size="xs" c="dimmed" style={{ flex: 1 }}>
          {active.content ? `${formatBytes(new Blob([active.content]).size)} разметки` : 'Пусто'} · хранится только в
          этой вкладке браузера
        </Text>
        <Tooltip label="Удалить фрагмент">
          <ActionIcon
            variant="subtle"
            color="red"
            size="lg"
            aria-label="Удалить фрагмент"
            onClick={() => state.remove(active.id)}
          >
            <IconTrash size={16} />
          </ActionIcon>
        </Tooltip>
      </Group>
      <Textarea
        label="HTML страницы поставщика"
        description="В браузере на сайте поставщика: правый клик по форме → «Просмотреть код» → правый клик по нужному блоку → Copy → Copy outerHTML. Можно всю страницу (Ctrl+U)."
        placeholder='<form class="checkout">…</form>'
        autosize
        minRows={minRows}
        maxRows={14}
        value={active.content}
        onChange={e => state.update(active.id, { content: e.currentTarget.value })}
        styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)', fontSize: 12 } }}
        spellCheck={false}
      />
    </div>
  );
}
