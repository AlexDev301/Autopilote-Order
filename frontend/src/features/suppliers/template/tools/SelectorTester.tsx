import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Code,
  CopyButton,
  Group,
  Input,
  ScrollArea,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title,
  Tooltip
} from '@mantine/core';
import { IconCheck, IconClick, IconCopy, IconInfoCircle, IconX } from '@tabler/icons-react';
import { useMemo, useState } from 'react';

import { FragmentsEditor } from './FragmentsEditor';
import { HtmlPreview } from './HtmlPreview';
import {
  type ExtractMode,
  parseHtml,
  runQuery,
  type SelectorSuggestion,
  type SelectorType,
  suggestSelectors
} from './selector-engine';
import { TemplateCheck } from './TemplateCheck';
import type { FragmentsState } from './use-fragments';

export interface TesterTarget {
  type: SelectorType;
  selector: string;
}

interface Props {
  fragments: FragmentsState;
  activeId: string;
  onActive: (id: string) => void;
  /** Шаблон для проверки целиком (черновик редактора или сохранённый) */
  templateJson: unknown;
  /** Селектор, присланный из помощника («Проверить в тестере») */
  initial?: TesterTarget | null;
}

const EXTRACT: { value: ExtractMode; label: string }[] = [
  { value: 'text', label: 'Текст (READ)' },
  { value: 'value', label: 'value поля' },
  { value: 'attr', label: 'Атрибут' },
  { value: 'html', label: 'HTML элемента' }
];

/**
 * Тестер селекторов: вставили HTML страницы поставщика - проверяем, что селектор находит ровно нужный элемент
 * и тянет нужные данные. Элемент можно выбрать мышью в превью - тестер предложит надёжные селекторы.
 */
export function SelectorTester({ fragments, activeId, onActive, templateJson, initial }: Props) {
  const active = fragments.fragments.find(f => f.id === activeId) ?? fragments.fragments[0]!;
  const [type, setType] = useState<SelectorType>(initial?.type ?? 'CSS');
  const [selector, setSelector] = useState(initial?.selector ?? '');
  const [mode, setMode] = useState<ExtractMode>('text');
  const [attr, setAttr] = useState('href');
  const [expected, setExpected] = useState('');
  const [picking, setPicking] = useState(false);
  const [suggestions, setSuggestions] = useState<SelectorSuggestion[]>([]);
  const [preview, setPreview] = useState(true);

  const doc = useMemo(() => parseHtml(active.content), [active.content]);
  const result = useMemo(
    () => (selector.trim() ? runQuery(doc, type, selector, mode, attr) : null),
    [doc, type, selector, mode, attr]
  );

  const first = result?.matches.find(m => !m.hidden) ?? result?.matches[0];
  const expectOk = expected.trim() ? (first?.value ?? '').trim() === expected.trim() : null;
  const color = !result
    ? 'gray'
    : !result.ok
      ? 'red'
      : result.visible === 1
        ? 'teal'
        : result.visible === 0
          ? 'red'
          : 'yellow';

  const pick = (el: Element) => {
    setPicking(false);
    // Предложения считаем по разобранному документу (тот же HTML): количество совпадений - как у BAS
    const list = suggestSelectors(el);
    setSuggestions(list);
    const best = list.find(s => s.count === 1) ?? list[0];
    if (best) {
      setType(best.type);
      setSelector(best.selector);
    }
  };

  return (
    <Stack gap="md">
      <Card withBorder>
        <FragmentsEditor state={fragments} activeId={active.id} onActive={onActive} />
      </Card>

      {!active.content.trim() ? (
        <Alert icon={<IconInfoCircle size={18} />} color="blue">
          Вставьте HTML страницы поставщика - здесь появятся превью, проверка селекторов и проверка шаблона на этой
          разметке. Скрипты страницы не выполняются, на сайт поставщика ничего не отправляется.
        </Alert>
      ) : (
        <>
          <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md">
            <Card withBorder>
              <Group justify="space-between" mb="xs">
                <Title order={5}>Превью</Title>
                <Group gap="xs">
                  <Switch
                    size="sm"
                    label="Показывать"
                    checked={preview}
                    onChange={e => setPreview(e.currentTarget.checked)}
                  />
                  <Button
                    size="xs"
                    variant={picking ? 'filled' : 'light'}
                    leftSection={<IconClick size={14} />}
                    onClick={() => {
                      setPreview(true);
                      setPicking(p => !p);
                    }}
                  >
                    {picking ? 'Кликните по элементу…' : 'Выбрать элемент'}
                  </Button>
                </Group>
              </Group>
              {preview ? (
                <HtmlPreview
                  html={active.content}
                  highlight={result?.ok ? { type, selector } : null}
                  picking={picking}
                  onPick={pick}
                />
              ) : (
                <Text size="sm" c="dimmed">
                  Превью скрыто
                </Text>
              )}
              <Text size="xs" c="dimmed" mt={6}>
                Стили и картинки сайта не загружаются - вид может отличаться, структура та же. Найденное подсвечено
                красным.
              </Text>
            </Card>

            <Card withBorder>
              <Title order={5} mb="xs">
                Селектор
              </Title>
              <Stack gap="sm">
                <Group gap="xs" align="flex-start" wrap="nowrap">
                  {/* Обёртка с подписью - чтобы переключатель стоял вровень с полем */}
                  <Input.Wrapper label="Тип">
                    <SegmentedControl
                      data={['CSS', 'XPATH']}
                      value={type}
                      onChange={v => setType(v as SelectorType)}
                      display="flex"
                    />
                  </Input.Wrapper>
                  <TextInput
                    label="Селектор"
                    placeholder={type === 'CSS' ? 'input[name="phone"]' : "//button[normalize-space()='Оформить']"}
                    value={selector}
                    onChange={e => setSelector(e.currentTarget.value)}
                    styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)' } }}
                    style={{ flex: 1 }}
                    spellCheck={false}
                  />
                </Group>
                <Group gap="xs" align="flex-start" wrap="nowrap">
                  <Select
                    label="Что извлечь"
                    data={EXTRACT}
                    value={mode}
                    onChange={v => setMode((v as ExtractMode) ?? 'text')}
                    allowDeselect={false}
                    w={180}
                  />
                  {mode === 'attr' && (
                    <TextInput label="Атрибут" value={attr} onChange={e => setAttr(e.currentTarget.value)} w={140} />
                  )}
                  <TextInput
                    label="Ожидаемое значение"
                    placeholder="Необязательно: что должен вытянуть"
                    value={expected}
                    onChange={e => setExpected(e.currentTarget.value)}
                    style={{ flex: 1 }}
                  />
                </Group>

                {result && (
                  <Group gap="xs">
                    <Badge color={color} size="lg" variant="light">
                      {result.ok
                        ? `Найдено: ${result.count}${result.count !== result.visible ? `, видимых ${result.visible}` : ''}`
                        : 'Ошибка'}
                    </Badge>
                    {result.ok && result.visible === 1 && (
                      <Text size="sm" c="teal">
                        ровно один видимый элемент - то, что нужно исполнителю
                      </Text>
                    )}
                    {result.ok && result.visible > 1 && (
                      <Text size="sm" c="yellow.8">
                        несколько - исполнитель возьмёт первый; для шага нужен один
                      </Text>
                    )}
                    {result.ok && result.count === 0 && (
                      <Text size="sm" c="red">
                        ничего не найдено
                      </Text>
                    )}
                    {expectOk !== null && (
                      <Badge
                        color={expectOk ? 'teal' : 'red'}
                        leftSection={expectOk ? <IconCheck size={12} /> : <IconX size={12} />}
                      >
                        {expectOk ? 'значение совпало' : 'значение другое'}
                      </Badge>
                    )}
                  </Group>
                )}
                {result && !result.ok && (
                  <Text size="sm" c="red">
                    {result.error}
                  </Text>
                )}
                {result?.ok && result.matches.length > 0 && (
                  <ScrollArea.Autosize mah={240}>
                    <Table fz="xs" withTableBorder striped>
                      <Table.Thead>
                        <Table.Tr>
                          <Table.Th w={30}>#</Table.Th>
                          <Table.Th>Элемент</Table.Th>
                          <Table.Th>Значение</Table.Th>
                        </Table.Tr>
                      </Table.Thead>
                      <Table.Tbody>
                        {result.matches.slice(0, 50).map((m, i) => (
                          <Table.Tr key={i} c={m.hidden ? 'dimmed' : undefined}>
                            <Table.Td>{i + 1}</Table.Td>
                            <Table.Td>
                              <Code>{m.label}</Code>{' '}
                              {m.hidden && (
                                <Badge size="xs" color="gray">
                                  скрыт
                                </Badge>
                              )}
                            </Table.Td>
                            <Table.Td style={{ wordBreak: 'break-word' }}>
                              {m.value || (
                                <Text span c="dimmed" size="xs">
                                  пусто
                                </Text>
                              )}
                            </Table.Td>
                          </Table.Tr>
                        ))}
                      </Table.Tbody>
                    </Table>
                  </ScrollArea.Autosize>
                )}
              </Stack>

              {suggestions.length > 0 && (
                <>
                  <Title order={6} mt="md" mb={6}>
                    Варианты для выбранного элемента
                  </Title>
                  <Stack gap={6}>
                    {suggestions.map(s => (
                      <Group key={s.type + s.selector} gap={6} wrap="nowrap">
                        <Badge
                          size="sm"
                          variant="light"
                          color={s.count === 1 ? 'teal' : s.count === 0 ? 'red' : 'yellow'}
                          w={56}
                        >
                          {s.count === 1 ? '1' : s.count < 0 ? 'ошибка' : s.count}
                        </Badge>
                        <Badge size="sm" variant="outline" color="gray" w={60}>
                          {s.type}
                        </Badge>
                        <Tooltip label={s.note} withArrow>
                          <Code
                            style={{
                              flex: 1,
                              cursor: 'pointer',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap'
                            }}
                            onClick={() => {
                              setType(s.type);
                              setSelector(s.selector);
                            }}
                          >
                            {s.selector}
                          </Code>
                        </Tooltip>
                        <CopyButton value={s.selector}>
                          {({ copied, copy }) => (
                            <ActionIcon
                              variant="subtle"
                              color={copied ? 'teal' : 'gray'}
                              onClick={copy}
                              aria-label="Копировать селектор"
                            >
                              {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                            </ActionIcon>
                          )}
                        </CopyButton>
                      </Group>
                    ))}
                  </Stack>
                  <Text size="xs" c="dimmed" mt={6}>
                    Число слева - сколько элементов находит селектор (нужен 1). Клик по селектору - проверить его.
                  </Text>
                </>
              )}
            </Card>
          </SimpleGrid>

          <TemplateCheck
            doc={doc}
            json={templateJson}
            fragmentLabel={active.label}
            onTest={t => {
              setType(t.type);
              setSelector(t.selector);
            }}
          />
        </>
      )}
    </Stack>
  );
}
