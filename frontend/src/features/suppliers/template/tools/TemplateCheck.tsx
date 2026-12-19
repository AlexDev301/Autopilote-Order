import { Badge, Card, Code, Group, ScrollArea, Switch, Table, Text, Title, Tooltip } from '@mantine/core';
import { useMemo, useState } from 'react';

import { type CheckStatus, checkSelectors, collectSelectors, type SelectorType } from './selector-engine';

const CHECK_STATUS: Record<CheckStatus, { label: string; color: string }> = {
  ok: { label: 'найден', color: 'teal' },
  missing: { label: 'нет', color: 'red' },
  many: { label: 'несколько', color: 'yellow' },
  hidden: { label: 'скрыт', color: 'orange' },
  skip: { label: '{{…}}', color: 'gray' },
  error: { label: 'ошибка', color: 'red' }
};

/**
 * Все селекторы шаблона на вставленном HTML: что найдено, чего нет. Фрагмент - обычно одна страница,
 * поэтому «нет» для шагов других страниц - нормально; смотрите на шаги своей страницы.
 */
export function TemplateCheck({
  doc,
  json,
  fragmentLabel,
  onTest
}: {
  doc: Document;
  json: unknown;
  fragmentLabel: string;
  onTest: (t: { type: SelectorType; selector: string }) => void;
}) {
  const [onlyFound, setOnlyFound] = useState(false);
  const rows = useMemo(() => (json ? checkSelectors(doc, collectSelectors(json)) : []), [doc, json]);
  if (!json) return null;
  const pages = new Map<string, typeof rows>();
  for (const r of rows) {
    const page = r.where.split(' → ')[0] ?? '';
    pages.set(page, [...(pages.get(page) ?? []), r]);
  }
  // Страницы, у которых на этом фрагменте найдено больше половины селекторов - скорее всего это она
  const matching = [...pages.entries()]
    .filter(([, list]) => list.filter(r => r.status === 'ok').length * 2 >= list.length)
    .map(([p]) => p);
  const shown = onlyFound ? rows.filter(r => matching.includes(r.where.split(' → ')[0] ?? '')) : rows;

  return (
    <Card withBorder>
      <Group justify="space-between" mb={4}>
        <Title order={5}>Шаблон на этом HTML</Title>
        <Switch
          size="sm"
          label="Только страницы, похожие на этот фрагмент"
          checked={onlyFound}
          onChange={e => setOnlyFound(e.currentTarget.checked)}
        />
      </Group>
      <Text size="sm" c="dimmed" mb="sm">
        Все селекторы текущего шаблона (с несохранёнными правками) на фрагменте «{fragmentLabel}».
        {matching.length > 0 && ` Похоже на страницы: ${matching.join(', ')}.`} Шаги других страниц здесь не найдутся -
        это нормально.
      </Text>
      {rows.length === 0 ? (
        <Text size="sm" c="dimmed">
          В шаблоне нет селекторов
        </Text>
      ) : (
        <ScrollArea.Autosize mah={420}>
          <Table fz="sm" withTableBorder striped highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Шаг</Table.Th>
                <Table.Th>Селектор</Table.Th>
                <Table.Th w={120}>Результат</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {shown.map((r, i) => (
                <Table.Tr
                  key={i}
                  style={{ cursor: r.status === 'skip' ? undefined : 'pointer' }}
                  onClick={() => r.status !== 'skip' && onTest(r)}
                >
                  <Table.Td>
                    <Text size="sm">{r.where}</Text>
                    {r.action && (
                      <Text size="xs" c="dimmed">
                        {r.action}
                        {r.relative ? ' · внутри строки' : ''}
                      </Text>
                    )}
                  </Table.Td>
                  <Table.Td style={{ wordBreak: 'break-all' }}>
                    <Code>{r.selector}</Code>
                  </Table.Td>
                  <Table.Td>
                    <Tooltip label={r.message} withArrow>
                      <Badge color={CHECK_STATUS[r.status].color} variant="light">
                        {CHECK_STATUS[r.status].label}
                        {r.status === 'ok' && r.count > 1 ? ` ${r.count}` : ''}
                      </Badge>
                    </Tooltip>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </ScrollArea.Autosize>
      )}
      <Text size="xs" c="dimmed" mt={6}>
        Клик по строке - открыть селектор в тестере выше и подсветить в превью.
      </Text>
    </Card>
  );
}
