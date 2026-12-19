import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Button,
  Card,
  Code,
  Collapse,
  CopyButton,
  Group,
  List,
  Loader,
  Menu,
  Paper,
  ScrollArea,
  Stack,
  Switch,
  Table,
  Text,
  Textarea,
  Tooltip
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconArrowBackUp,
  IconCheck,
  IconCopy,
  IconFileImport,
  IconInfoCircle,
  IconPlaylistAdd,
  IconSend,
  IconSparkles,
  IconTarget,
  IconTrash
} from '@tabler/icons-react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';

import { aiApi } from '@/api/services';
import type { AiAssistResponse, AiBlockKind, AiChatMessage, AiJsonBlock, TemplateVariant } from '@/api/types';
import { getErrorMessage } from '@/lib/errors';
import { formatBytes } from '@/lib/format';

import { type CheckStatus, checkSelectors, collectSelectors, parseHtml, type SelectorType } from './selector-engine';
import type { FragmentsState } from './use-fragments';

interface Entry extends AiChatMessage {
  response?: AiAssistResponse;
}

const KIND: Record<AiBlockKind, string> = {
  template: 'Шаблон целиком',
  steps: 'Шаги',
  step: 'Шаг',
  popups: 'Всплывающие окна',
  selector: 'Селектор',
  other: 'JSON'
};

const QUICK = [
  'Сделай шаблон целиком по приложенному HTML: вход, поиск, корзина, оформление, номер заказа',
  'Подбери надёжные селекторы для всех полей формы оформления',
  'Добавь в корзину очистку перед заказом и сверку корзины',
  'Проверь мой шаблон: что сломается, какие селекторы ненадёжные'
];

const FENCE = /```([a-zA-Z]*)\s*\n([\s\S]*?)```/g;

/** Текст ответа: абзацы и `код`; блоки ```json - на месте карточек */
function ReplyText({ text }: { text: string }) {
  return (
    <Text size="sm" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
      {text
        .split(/(`[^`\n]+`)/)
        .map((p, i) =>
          p.startsWith('`') && p.endsWith('`') && p.length > 2 ? (
            <Code key={i}>{p.slice(1, -1)}</Code>
          ) : (
            <Fragment key={i}>{p}</Fragment>
          )
        )}
    </Text>
  );
}

const ORDER: CheckStatus[] = ['ok', 'many', 'hidden', 'missing', 'error', 'skip'];

interface Actions {
  templateJson: unknown;
  onOpenInEditor: (json: string) => void;
  onTest: (t: { type: SelectorType; selector: string }) => void;
}

function BlockCard({ block, docs, actions }: { block: AiJsonBlock; docs: Document[]; actions: Actions }) {
  const [open, setOpen] = useState(block.kind !== 'template');
  const [showChecks, setShowChecks] = useState(false);
  const parsed = useMemo(() => {
    try {
      return JSON.parse(block.json) as unknown;
    } catch {
      return null;
    }
  }, [block.json]);

  // Селекторы ответа на вставленном HTML: лучший результат по всем фрагментам
  const checks = useMemo(() => {
    if (!parsed || !docs.length) return [];
    const refs = collectSelectors(parsed);
    const per = docs.map(d => checkSelectors(d, refs));
    return refs.map(
      (_, i) => per.map(p => p[i]!).sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status))[0]!
    );
  }, [parsed, docs]);
  const found = checks.filter(c => c.status === 'ok').length;
  const bad = checks.filter(c => ['missing', 'error', 'hidden', 'many'].includes(c.status));

  const tpl = actions.templateJson as { forms?: { name?: string; steps?: unknown[] }[]; popups?: unknown[] } | null;
  const forms = tpl?.forms ?? [];
  const addSteps = (formIndex: number) => {
    const steps = Array.isArray(parsed) ? parsed : [parsed];
    const next = structuredClone(tpl) as { forms: { steps?: unknown[] }[] };
    next.forms[formIndex]!.steps = [...(next.forms[formIndex]!.steps ?? []), ...steps];
    actions.onOpenInEditor(JSON.stringify(next, null, 2));
  };
  const addPopups = () => {
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const next = structuredClone(tpl) as { popups?: unknown[] };
    next.popups = [...(next.popups ?? []), ...list];
    actions.onOpenInEditor(JSON.stringify(next, null, 2));
  };

  return (
    <Paper withBorder p="sm" radius="sm" my="xs">
      <Group justify="space-between" gap="xs" wrap="wrap">
        <Group gap={6}>
          <Badge variant="light">{KIND[block.kind]}</Badge>
          {block.valid ? (
            <Badge color="teal" variant="light" leftSection={<IconCheck size={12} />}>
              проверено сервером
            </Badge>
          ) : (
            <Badge color="red" variant="light" leftSection={<IconAlertTriangle size={12} />}>
              есть ошибки
            </Badge>
          )}
          {checks.length > 0 && (
            <Tooltip label="Селекторы ответа на вставленном HTML - нажмите, чтобы посмотреть" withArrow>
              <Badge
                color={bad.length ? 'yellow' : 'teal'}
                variant="outline"
                style={{ cursor: 'pointer' }}
                onClick={() => setShowChecks(v => !v)}
              >
                на HTML: {found} из {checks.length}
              </Badge>
            </Tooltip>
          )}
        </Group>
        <Group gap={6}>
          {block.kind === 'template' && (
            <Button
              size="xs"
              leftSection={<IconFileImport size={14} />}
              onClick={() => actions.onOpenInEditor(block.json)}
            >
              Открыть в редакторе
            </Button>
          )}
          {(block.kind === 'steps' || block.kind === 'step') && (
            <Menu position="bottom-end">
              <Menu.Target>
                <Button size="xs" variant="light" leftSection={<IconPlaylistAdd size={14} />} disabled={!forms.length}>
                  {forms.length ? 'Добавить на страницу' : 'Нет шаблона'}
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                {forms.map((f, i) => (
                  <Menu.Item key={i} onClick={() => addSteps(i)}>
                    {f.name ?? `Страница ${i + 1}`}
                  </Menu.Item>
                ))}
              </Menu.Dropdown>
            </Menu>
          )}
          {block.kind === 'popups' && (
            <Button
              size="xs"
              variant="light"
              leftSection={<IconPlaylistAdd size={14} />}
              disabled={!tpl}
              onClick={addPopups}
            >
              Добавить в шаблон
            </Button>
          )}
          {block.kind === 'selector' && checks[0] && (
            <Button
              size="xs"
              variant="light"
              leftSection={<IconTarget size={14} />}
              onClick={() => actions.onTest({ type: checks[0]!.type, selector: checks[0]!.selector })}
            >
              Проверить в тестере
            </Button>
          )}
          <CopyButton value={block.json}>
            {({ copied, copy }) => (
              <Button
                size="xs"
                variant="default"
                leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                onClick={copy}
              >
                {copied ? 'Скопировано' : 'Копировать'}
              </Button>
            )}
          </CopyButton>
          <Button size="xs" variant="subtle" onClick={() => setOpen(o => !o)}>
            {open ? 'Свернуть' : 'JSON'}
          </Button>
        </Group>
      </Group>
      {!block.valid && (
        <List size="xs" c="red" mt={6}>
          {block.errors.map(e => (
            <List.Item key={e}>{e}</List.Item>
          ))}
        </List>
      )}
      <Collapse expanded={showChecks}>
        <Table fz="xs" mt="xs" withTableBorder>
          <Table.Tbody>
            {checks.map((c, i) => (
              <Table.Tr
                key={i}
                style={{ cursor: c.status === 'skip' ? undefined : 'pointer' }}
                onClick={() => c.status !== 'skip' && actions.onTest(c)}
              >
                <Table.Td>{c.where}</Table.Td>
                <Table.Td style={{ wordBreak: 'break-all' }}>
                  <Code>{c.selector}</Code>
                </Table.Td>
                <Table.Td w={140}>
                  <Text size="xs" c={c.status === 'ok' ? 'teal' : c.status === 'skip' ? 'dimmed' : 'red'}>
                    {c.message}
                  </Text>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Collapse>
      <Collapse expanded={open}>
        <ScrollArea.Autosize mah={360} mt="xs">
          <Code block>{block.json}</Code>
        </ScrollArea.Autosize>
      </Collapse>
    </Paper>
  );
}

/** Ответ помощника: текст с карточками JSON-блоков на своих местах */
function AssistantMessage({
  response,
  docs,
  actions
}: {
  response: AiAssistResponse;
  docs: Document[];
  actions: Actions;
}) {
  const parts: { text?: string; block?: AiJsonBlock; code?: string }[] = [];
  let last = 0;
  let n = 0;
  for (const m of response.reply.matchAll(FENCE)) {
    const start = m.index ?? 0;
    if (start > last) parts.push({ text: response.reply.slice(last, start).trim() });
    const body = m[2]!.trim();
    // Сервер разбирает только блоки, начинающиеся с { или [ - сопоставляем по порядку
    if (body.startsWith('{') || body.startsWith('[')) {
      const block = response.blocks[n++];
      parts.push(block ? { block } : { code: body });
    } else parts.push({ code: body });
    last = start + m[0].length;
  }
  if (last < response.reply.length) parts.push({ text: response.reply.slice(last).trim() });
  return (
    <>
      {parts.map((p, i) =>
        p.block ? (
          <BlockCard key={i} block={p.block} docs={docs} actions={actions} />
        ) : p.code ? (
          <Code key={i} block my="xs">
            {p.code}
          </Code>
        ) : p.text ? (
          <ReplyText key={i} text={p.text} />
        ) : null
      )}
      <Text size="xs" c="dimmed" mt={6}>
        {response.model} · токены: {response.usage.inputTokens.toLocaleString('ru')} /{' '}
        {response.usage.outputTokens.toLocaleString('ru')}
        {response.repaired && ' · сервер нашёл ошибки в JSON, помощник их исправил'}
        {response.truncated &&
          ' · ответ обрезан по лимиту токенов (AI_MAX_TOKENS) - попросите продолжить или сузьте задачу'}
      </Text>
    </>
  );
}

const chatKey = (supplierId: number, variant: string) => `ao-ai-chat:${supplierId}:${variant}`;

interface Props extends Actions {
  supplierId: number;
  variant: TemplateVariant;
  fragments: FragmentsState;
  /** Черновик редактора, если он отличается от сохранённого - помощник правит его */
  draftText: string | null;
  onEditFragments: () => void;
}

/**
 * ИИ-помощник: пишет шаблон или селекторы по описанию и HTML страниц поставщика.
 * Знает формат шаблона, источники значений, группы доставки и текущий шаблон; JSON из ответа проверяет сервер,
 * а селекторы - тестер на вашем HTML.
 */
export function AiAssistant({ supplierId, variant, fragments, draftText, onEditFragments, ...actions }: Props) {
  const status = useQuery({ queryKey: ['ai', 'status'], queryFn: aiApi.status, staleTime: 60_000 });
  const [entries, setEntries] = useState<Entry[]>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(chatKey(supplierId, variant)) ?? '[]') as Entry[];
    } catch {
      return [];
    }
  });
  const [input, setInput] = useState('');
  const [attach, setAttach] = useState(true);
  const [elapsed, setElapsed] = useState(0);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      sessionStorage.setItem(chatKey(supplierId, variant), JSON.stringify(entries));
    } catch {
      /* переполнено - не страшно */
    }
    bottom.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [entries, supplierId, variant]);

  const html = fragments.fragments.filter(f => f.content.trim());
  const htmlSize = html.reduce((s, f) => s + f.content.length, 0);
  const docs = useMemo(
    () => fragments.fragments.filter(f => f.content.trim()).map(f => parseHtml(f.content)),
    [fragments.fragments]
  );

  const ask = useMutation({
    mutationFn: (messages: AiChatMessage[]) =>
      aiApi.assist({
        supplierId,
        variant,
        messages,
        html: attach ? html.map(f => ({ label: f.label, content: f.content })) : [],
        draft: draftText ?? undefined
      }),
    onSuccess: res => setEntries(e => [...e, { role: 'assistant', content: res.reply, response: res }]),
    meta: { silentError: true }
  });

  // Счётчик секунд ожидания: сбрасывается при отправке (send), тикает, пока ждём ответ
  useEffect(() => {
    if (!ask.isPending) return;
    const t = setInterval(() => setElapsed(s => s + 1), 1000);
    return () => clearInterval(t);
  }, [ask.isPending]);

  const send = (text = input) => {
    const content = text.trim();
    if (!content || ask.isPending) return;
    const next: Entry[] = [...entries, { role: 'user', content }];
    setEntries(next);
    setInput('');
    setElapsed(0);
    ask.mutate(next.map(({ role, content: c }) => ({ role, content: c })));
  };

  if (status.data && !status.data.enabled) {
    return (
      <Alert icon={<IconInfoCircle size={18} />} color="gray" title="ИИ-помощник выключен">
        Чтобы включить, задайте на сервере в .env <Code>AI_API_KEY</Code> (ключ Anthropic или OpenAI-совместимого API),
        при необходимости <Code>AI_PROVIDER</Code> и <Code>AI_MODEL</Code>, и перезапустите сервис. Тестер селекторов
        работает и без него.
      </Alert>
    );
  }

  return (
    <Stack gap="sm">
      <Card withBorder p="sm">
        <Group justify="space-between" wrap="wrap" gap="xs">
          <Group gap={6}>
            <IconSparkles size={18} />
            <Text size="sm" fw={600}>
              ИИ-помощник
            </Text>
            {status.data && (
              <Badge variant="outline" color="gray" size="sm">
                {status.data.model}
              </Badge>
            )}
          </Group>
          <Group gap="xs">
            <Switch
              size="sm"
              checked={attach}
              onChange={e => setAttach(e.currentTarget.checked)}
              label={
                html.length ? `Приложить HTML: ${html.length} фрагм., ${formatBytes(htmlSize)}` : 'HTML не вставлен'
              }
              disabled={!html.length}
            />
            <Button size="xs" variant="subtle" onClick={onEditFragments}>
              {html.length ? 'Изменить HTML' : 'Вставить HTML'}
            </Button>
            {entries.length > 0 && (
              <Tooltip label="Начать новый диалог">
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  aria-label="Очистить диалог"
                  onClick={() => setEntries([])}
                  disabled={ask.isPending}
                >
                  <IconTrash size={16} />
                </ActionIcon>
              </Tooltip>
            )}
          </Group>
        </Group>
        <Text size="xs" c="dimmed" mt={4}>
          Помощник видит формат шаблонов, данные поставщика, группы доставки и{' '}
          {draftText ? 'ваш несохранённый черновик' : 'текущий шаблон'}. JSON из ответа проверяется сервером, селекторы
          - на вставленном HTML. В шаблон ничего не сохраняется без вас.
        </Text>
      </Card>

      {entries.length === 0 && (
        <Group gap="xs">
          {QUICK.map(q => (
            <Button key={q} size="xs" variant="light" radius="xl" onClick={() => send(q)} disabled={ask.isPending}>
              {q}
            </Button>
          ))}
        </Group>
      )}

      <Stack gap="sm">
        {entries.map((e, i) =>
          e.role === 'user' ? (
            <Paper key={i} p="sm" radius="md" bg="var(--mantine-color-blue-light)" ml="15%">
              <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
                {e.content}
              </Text>
            </Paper>
          ) : (
            <Box key={i} mr="5%">
              {e.response ? (
                <AssistantMessage response={e.response} docs={docs} actions={actions} />
              ) : (
                <ReplyText text={e.content} />
              )}
            </Box>
          )
        )}
        {ask.isPending && (
          <Group gap="xs">
            <Loader size="sm" type="dots" />
            <Text size="sm" c="dimmed">
              Думаю… {elapsed} с{elapsed > 30 ? ' (большой шаблон пишется до пары минут)' : ''}
            </Text>
          </Group>
        )}
        {ask.isError && (
          <Alert color="red" icon={<IconAlertTriangle size={18} />}>
            <Group justify="space-between" gap="xs">
              <Text size="sm">{getErrorMessage(ask.error)}</Text>
              <Button
                size="xs"
                variant="light"
                color="red"
                leftSection={<IconArrowBackUp size={14} />}
                onClick={() => {
                  setElapsed(0);
                  ask.mutate(entries.map(({ role, content }) => ({ role, content })));
                }}
              >
                Повторить
              </Button>
            </Group>
          </Alert>
        )}
        <div ref={bottom} />
      </Stack>

      <Group gap="xs" align="flex-end" wrap="nowrap">
        <Textarea
          aria-label="Сообщение помощнику"
          placeholder="Что нужно получить? Например: «шаги для выбора отделения Новой почты в корзине», «селектор номера заказа на странице успеха». Ctrl+Enter - отправить"
          autosize
          minRows={2}
          maxRows={8}
          value={input}
          onChange={e => setInput(e.currentTarget.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              send();
            }
          }}
          style={{ flex: 1 }}
        />
        <Button
          leftSection={<IconSend size={16} />}
          onClick={() => send()}
          loading={ask.isPending}
          disabled={!input.trim()}
        >
          Отправить
        </Button>
      </Group>
    </Stack>
  );
}
