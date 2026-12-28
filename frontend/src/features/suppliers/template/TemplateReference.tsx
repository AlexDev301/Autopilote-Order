import { Badge, Card, Group, Stack, Table, Text, TextInput } from '@mantine/core';
import { IconSearch } from '@tabler/icons-react';
import { useState } from 'react';

import type { TemplatesMeta } from '@/api/types';
import { CopyValue } from '@/components/ui';

/** Справочник конструктора: какие значения можно подставлять, типы страниц, действия, условия */
export function TemplateReference({ meta }: { meta: TemplatesMeta }) {
  const [filter, setFilter] = useState('');
  const sources = meta.valueSources.filter(
    s => !filter || `${s.key} ${s.label}`.toLowerCase().includes(filter.toLowerCase())
  );

  return (
    <Stack gap="md">
      <Card>
        <Group justify="space-between" mb="sm">
          <Text fw={600}>Источники значений (valueSource)</Text>
          <TextInput
            size="xs"
            placeholder="Фильтр"
            leftSection={<IconSearch size={14} />}
            value={filter}
            onChange={e => setFilter(e.currentTarget.value)}
          />
        </Group>
        <Table.ScrollContainer minWidth={640} type="native">
          <Table>
            <Table.Thead>
              <Table.Tr>
                <Table.Th w={260}>Ключ</Table.Th>
                <Table.Th>Что это</Table.Th>
                <Table.Th w="28%">Пример</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {sources.map(s => (
                <Table.Tr key={s.key}>
                  <Table.Td style={{ whiteSpace: 'nowrap' }}>
                    <CopyValue value={s.key} />
                  </Table.Td>
                  <Table.Td style={{ overflowWrap: 'anywhere' }}>{s.label}</Table.Td>
                  <Table.Td c="dimmed" style={{ overflowWrap: 'anywhere' }}>
                    {s.example ?? '-'}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      </Card>
      {(
        [
          ['Типы страниц (pageType)', meta.pageTypes],
          ['Действия (action)', meta.actions],
          ['Условия (condition)', meta.conditions],
          ['Скриншот шага (screenshot)', meta.screenshots ?? []]
        ] as const
      ).map(([title, list]) => (
        <Card key={title}>
          <Text fw={600} mb="sm">
            {title}
          </Text>
          <Stack gap={6}>
            {list.map(i => (
              <Group key={i.key} gap="sm" wrap="nowrap" align="flex-start">
                <Badge variant="light" miw={110}>
                  {i.key}
                </Badge>
                <Text size="sm">{i.label}</Text>
              </Group>
            ))}
          </Stack>
        </Card>
      ))}
      <Card>
        <Text size="sm">
          Селекторы: <code>{meta.selectorTypes.join(' / ')}</code> · клавиши закрытия окон:{' '}
          <code>{meta.popupCloseKeys.join(', ')}</code>
          {meta.phoneFormats.length > 0 && (
            <>
              {' '}
              · форматы телефона: <code>{meta.phoneFormats.join(', ')}</code>
            </>
          )}
        </Text>
      </Card>
    </Stack>
  );
}
