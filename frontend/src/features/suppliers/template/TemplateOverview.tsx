import { Accordion, Badge, Card, Group, Stack, Table, Text } from '@mantine/core';

import type { SaveTemplateDto, TemplatesMeta } from '@/api/types';

/** Структура шаблона в читаемом виде: параметры поиска, страницы с шагами, всплывающие окна */
/** Миллисекунды → «1,5 с» */
const sec = (ms?: number) => `${((ms ?? 0) / 1000).toLocaleString('ru')} с`;

export function TemplateOverview({
  dto,
  meta,
  balance = false
}: {
  dto: SaveTemplateDto;
  meta?: TemplatesMeta;
  balance?: boolean;
}) {
  const label = (list: { key: string; label: string }[] | undefined, key: string) =>
    list?.find(i => i.key === key)?.label ?? key;

  return (
    <Stack gap="md">
      {!balance && (
        <Card>
          <Table variant="vertical" layout="fixed" withTableBorder={false}>
            <Table.Tbody>
              {dto.requiresBalance !== undefined && (
                <Table.Tr>
                  <Table.Th>Оплата с баланса</Table.Th>
                  <Table.Td>{dto.requiresBalance ? 'По настройкам поставщика' : 'Не требуется'}</Table.Td>
                </Table.Tr>
              )}
              <Table.Tr>
                <Table.Th w={220}>Комментарий поставщику</Table.Th>
                <Table.Td ff="monospace">{dto.commentTemplate ?? '-'}</Table.Td>
              </Table.Tr>
              <Table.Tr>
                <Table.Th>Старт поиска</Table.Th>
                <Table.Td>{dto.searchStartUrl ?? '-'}</Table.Td>
              </Table.Tr>
              <Table.Tr>
                <Table.Th>URL поиска</Table.Th>
                <Table.Td ff="monospace">{dto.searchUrlTemplate ?? '-'}</Table.Td>
              </Table.Tr>
              <Table.Tr>
                <Table.Th>Что искать</Table.Th>
                <Table.Td ff="monospace">{dto.searchQueryTemplate ?? '{{item.sku}}'}</Table.Td>
              </Table.Tr>
            </Table.Tbody>
          </Table>
        </Card>
      )}

      <Accordion variant="separated" radius="lg" multiple defaultValue={['0']}>
        {dto.forms.map((form, i) => (
          <Accordion.Item key={`${form.name}-${i}`} value={String(i)}>
            <Accordion.Control>
              <Group gap="sm">
                <Badge variant="light">{form.pageType}</Badge>
                <Text fw={600}>{form.name}</Text>
                <Text size="xs" c="dimmed">
                  {form.steps.length} шаг(ов)
                  {form.condition !== 'ALWAYS' && ` · ${label(meta?.conditions, form.condition)}`}
                </Text>
              </Group>
            </Accordion.Control>
            <Accordion.Panel>
              <Text size="xs" c="dimmed" mb="xs">
                {label(meta?.pageTypes, form.pageType)}
                {form.urlPattern && ` · ${form.urlPattern}`}
              </Text>
              <Table.ScrollContainer minWidth={640}>
                <Table striped>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>#</Table.Th>
                      <Table.Th>Шаг</Table.Th>
                      <Table.Th>Действие</Table.Th>
                      <Table.Th>Селектор</Table.Th>
                      <Table.Th>Значение</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {form.steps.map((s, j) => (
                      <Table.Tr key={j}>
                        <Table.Td c="dimmed">{j + 1}</Table.Td>
                        <Table.Td>
                          {s.name}
                          {!s.required && (
                            <Badge size="xs" color="gray" ml={6}>
                              необяз.
                            </Badge>
                          )}
                          {(s.attempts ?? 1) > 1 && (
                            <Badge size="xs" color="blue" variant="light" ml={6}>
                              {s.attempts} попыт. / {sec(s.retryDelayMs ?? 1000)}
                            </Badge>
                          )}
                          {(s.waitBeforeMs ?? 0) > 0 && (
                            <Badge size="xs" color="gray" variant="light" ml={6}>
                              пауза до {sec(s.waitBeforeMs)}
                            </Badge>
                          )}
                          {(s.waitAfterMs ?? 0) > 0 && (
                            <Badge size="xs" color="gray" variant="light" ml={6}>
                              пауза после {sec(s.waitAfterMs)}
                            </Badge>
                          )}
                          {Boolean((s.options as { expect?: unknown } | undefined)?.expect) && (
                            <Badge size="xs" color="teal" variant="light" ml={6}>
                              с проверкой
                            </Badge>
                          )}
                        </Table.Td>
                        <Table.Td>{label(meta?.actions, s.action)}</Table.Td>
                        <Table.Td ff="monospace" fz="xs" style={{ wordBreak: 'break-all' }}>
                          {s.selectorType === 'XPATH' && (
                            <Badge size="xs" mr={4}>
                              XPath
                            </Badge>
                          )}
                          {s.selector}
                        </Table.Td>
                        <Table.Td ff="monospace" fz="xs">
                          {s.valueSource ?? s.value ?? (s.fieldKey ? `→ ${s.fieldKey}` : '-')}
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            </Accordion.Panel>
          </Accordion.Item>
        ))}
      </Accordion>

      <Card>
        <Text fw={600} mb="xs">
          Всплывающие окна ({dto.popups.length})
        </Text>
        {dto.popups.length === 0 ? (
          <Text size="sm" c="dimmed">
            Не описаны. Если на сайте бывают баннеры, cookies-окна или подписки - добавьте их в редакторе, исполнитель
            будет закрывать их сам.
          </Text>
        ) : (
          <Stack gap={6}>
            {dto.popups.map((p, i) => (
              <Text key={i} size="sm">
                <b>{p.name}</b> - <code>{p.selector}</code> → закрыть{' '}
                {p.closeSelector ? <code>{p.closeSelector}</code> : `клавишей ${p.closeKey ?? '-'}`}
                {(p.appearTimeoutMs ?? 0) > 0 && (
                  <Badge size="xs" color="blue" variant="light" ml={6}>
                    ждать появления до {sec(p.appearTimeoutMs)}
                  </Badge>
                )}
                {p.waitAfterMs > 0 && (
                  <Badge size="xs" color="gray" variant="light" ml={6}>
                    пауза после {sec(p.waitAfterMs)}
                  </Badge>
                )}
              </Text>
            ))}
          </Stack>
        )}
      </Card>
    </Stack>
  );
}
