import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Code,
  Group,
  Input,
  MultiSelect,
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
  Tooltip
} from '@mantine/core';
import { IconChevronDown, IconChevronUp, IconInfoCircle, IconPlus, IconTrash } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { qk } from '@/api/query-keys';
import { dictionariesApi } from '@/api/services';
import type { DictionaryItem, MethodGroup, MethodGroups } from '@/api/types';

import { useSaveSettings } from './hooks';

type Kind = keyof MethodGroups;

/** Больше стольких способов в группе - список свёрнут в одну строку, раскрывается по нажатию */
const COLLAPSE_AFTER = 3;
/** Высота развёрнутого поля выбора (≈ 3 строки способов), дальше - прокрутка */
const PICKER_MAX_HEIGHT = 104;
/** Справочник способов длиннее - таблица «Способ в CRM / В шаблоне / Группы» свёрнута, раскрывается кнопкой */
const TABLE_COLLAPSE_AFTER = 5;

/** 1 способ, 2 способа, 5 способов */
function methodsWord(n: number) {
  const d10 = n % 10;
  const d100 = n % 100;
  if (d10 === 1 && d100 !== 11) return 'способ';
  if (d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14)) return 'способа';
  return 'способов';
}

/**
 * Способы из CRM в группе. Много способов - свёрнуто в одну строку высотой с соседние поля
 * («12 способов: A, B, C и ещё 9»), по нажатию раскрывается полный список с выбором и кнопкой «Свернуть».
 */
function MethodsPicker({
  options,
  value,
  readOnly,
  onChange
}: {
  options: { value: string; label: string }[];
  value: number[];
  readOnly: boolean;
  onChange: (crmIds: number[]) => void;
}) {
  // Короткий список (новая группа) - сразу поле выбора, и оно не сворачивается само, пока в него добавляют способы
  const [expanded, setExpanded] = useState(value.length <= COLLAPSE_AFTER);
  const collapsible = value.length > COLLAPSE_AFTER;

  if (collapsible && !expanded) {
    const labelOf = (id: number) => options.find(o => o.value === String(id))?.label ?? `ID ${id}`;
    const head = value.slice(0, COLLAPSE_AFTER).map(labelOf).join(', ');
    const summary = `${value.length} ${methodsWord(value.length)}: ${head} и ещё ${value.length - COLLAPSE_AFTER}`;
    return (
      <Input.Wrapper label="Способы из CRM" style={{ flex: 1, minWidth: 0 }}>
        <Input
          component="button"
          type="button"
          pointer
          title={value.map(labelOf).join('\n')}
          onClick={() => setExpanded(true)}
          rightSection={<IconChevronDown size={16} />}
          rightSectionPointerEvents="none"
          aria-label={`${summary}. Показать все`}
        >
          <Text size="sm" truncate="end">
            {summary}
          </Text>
        </Input>
      </Input.Wrapper>
    );
  }

  return (
    <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
      <MultiSelect
        label="Способы из CRM"
        placeholder={value.length ? undefined : 'Выберите'}
        data={options}
        value={value.map(String)}
        onChange={v => onChange(v.map(Number))}
        searchable
        disabled={readOnly}
        // Много способов - поле не выше ~3 строк, остальное прокручивается внутри
        styles={{ input: { maxHeight: PICKER_MAX_HEIGHT, overflowY: 'auto' } }}
      />
      {collapsible && (
        <Button
          size="compact-xs"
          variant="subtle"
          color="gray"
          leftSection={<IconChevronUp size={14} />}
          onClick={() => setExpanded(false)}
          style={{ alignSelf: 'flex-start' }}
        >
          Свернуть
        </Button>
      )}
    </Stack>
  );
}
// Ряд группы выровнен по верхнему краю (MultiSelect растёт вниз). Высота подписи поля: кнопка удаления встаёт вровень с полями ввода
const LABEL_OFFSET = 'calc(var(--input-label-size, 14px) * 1.55 + 4px)';
const KEY_RE = /^[a-z0-9_-]{1,40}$/;

/**
 * Группы способов доставки и оплаты из CRM - для условий в шаблонах поставщиков.
 * В шаблоне: блок IF с options.when.delivery = ["group:np"] (группа) или ["method:3"] (один способ по ID из CRM).
 */
export function MethodGroupsCard({ value, readOnly }: { value: MethodGroups; readOnly: boolean }) {
  const save = useSaveSettings('Группы доставки и оплаты сохранены');
  const [groups, setGroups] = useState<MethodGroups>(value);
  const delivery = useQuery({ queryKey: qk.dictionaries.delivery, queryFn: dictionariesApi.deliveryMethods });
  const payment = useQuery({ queryKey: qk.dictionaries.payment, queryFn: dictionariesApi.paymentMethods });
  const dirty = JSON.stringify(groups) !== JSON.stringify(value);

  const errors = (Object.keys(groups) as Kind[])
    .flatMap(kind =>
      groups[kind].flatMap((g, i, all) => [
        !g.name.trim() ? `${kind === 'delivery' ? 'Доставка' : 'Оплата'}: у группы ${i + 1} нет названия` : null,
        !KEY_RE.test(g.key) ? `«${g.name || i + 1}»: ключ - латиница в нижнем регистре, цифры, - и _` : null,
        all.findIndex(x => x.key === g.key) !== i ? `Ключ «${g.key}» повторяется` : null
      ])
    )
    .filter(Boolean) as string[];

  const update = (kind: Kind, i: number, patch: Partial<MethodGroup>) =>
    setGroups(g => ({ ...g, [kind]: g[kind].map((x, j) => (j === i ? { ...x, ...patch } : x)) }));

  return (
    <Card>
      <Title order={3}>Группы доставки и оплаты</Title>
      <Text size="sm" c="dimmed" mb="md">
        Объедините способы из CRM в группы, чтобы в шаблоне поставщика выполнять разные блоки в зависимости от доставки
        и оплаты - без отдельного шаблона на каждый случай.
      </Text>
      <SimpleGrid cols={{ base: 1, xl: 2 }} spacing="lg">
        <GroupsEditor
          title="Доставка"
          kind="delivery"
          methods={delivery.data ?? []}
          groups={groups.delivery}
          readOnly={readOnly}
          onChange={(i, p) => update('delivery', i, p)}
          onAdd={() => setGroups(g => ({ ...g, delivery: [...g.delivery, { key: '', name: '', crmIds: [] }] }))}
          onRemove={i => setGroups(g => ({ ...g, delivery: g.delivery.filter((_, j) => j !== i) }))}
        />
        <GroupsEditor
          title="Оплата"
          kind="payment"
          methods={payment.data ?? []}
          groups={groups.payment}
          readOnly={readOnly}
          onChange={(i, p) => update('payment', i, p)}
          onAdd={() => setGroups(g => ({ ...g, payment: [...g.payment, { key: '', name: '', crmIds: [] }] }))}
          onRemove={i => setGroups(g => ({ ...g, payment: g.payment.filter((_, j) => j !== i) }))}
        />
      </SimpleGrid>
      <Alert variant="light" color="gray" icon={<IconInfoCircle size={18} />} mt="md">
        <Text size="sm">
          В шаблоне: блок <Code>IF</Code> с <Code>{'"when": { "delivery": ["group:np"] }'}</Code> - для группы, или{' '}
          <Code>{'["method:3"]'}</Code> - для одного способа по ID из CRM. Оплата - так же в <Code>payment</Code>.
          Оплата поставщику (с баланса / по реквизитам) задаётся в карточке поставщика:{' '}
          <Code>{'"supplierPayment": ["BALANCE"]'}</Code>.
        </Text>
      </Alert>
      {errors.length > 0 && (
        <Text size="sm" c="red" mt="sm">
          {errors[0]}
        </Text>
      )}
      {!readOnly && (
        <Group justify="flex-end" mt="md">
          <Button
            disabled={!dirty || errors.length > 0}
            loading={save.isPending}
            onClick={() => save.mutate({ methodGroups: groups })}
          >
            Сохранить
          </Button>
        </Group>
      )}
    </Card>
  );
}

function GroupsEditor({
  title,
  kind,
  methods,
  groups,
  readOnly,
  onChange,
  onAdd,
  onRemove
}: {
  title: string;
  kind: Kind;
  methods: DictionaryItem[];
  groups: MethodGroup[];
  readOnly: boolean;
  onChange: (i: number, patch: Partial<MethodGroup>) => void;
  onAdd: () => void;
  onRemove: (i: number) => void;
}) {
  const options = methods
    .filter(m => m.crmId)
    .map(m => ({ value: String(m.crmId), label: `${m.name} (ID ${m.crmId})` }));
  const groupsOf = (crmId: number) => groups.filter(g => g.crmIds.includes(crmId)).map(g => g.key || g.name);
  const rows = methods.filter(m => m.crmId);
  const [tableOpen, setTableOpen] = useState(false);
  const tableCollapsible = rows.length > TABLE_COLLAPSE_AFTER;
  const shownRows = tableCollapsible && !tableOpen ? [] : rows;
  return (
    <Stack gap="sm">
      <Group justify="space-between">
        <Text fw={600}>{title}</Text>
        {!readOnly && (
          <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={onAdd}>
            Группа
          </Button>
        )}
      </Group>
      {groups.length === 0 && (
        <Text size="sm" c="dimmed">
          Групп нет - в шаблоне можно указывать способы по одному ({`method:<ID>`}).
        </Text>
      )}
      {groups.map((g, i) => (
        <Group key={i} gap="xs" align="flex-start" wrap="nowrap">
          <TextInput
            label="Название"
            placeholder="Нова пошта"
            w={150}
            disabled={readOnly}
            value={g.name}
            onChange={e => onChange(i, { name: e.currentTarget.value })}
          />
          <TextInput
            label="Ключ"
            placeholder="np"
            w={100}
            disabled={readOnly}
            value={g.key}
            error={g.key !== '' && !KEY_RE.test(g.key)}
            onChange={e => onChange(i, { key: e.currentTarget.value.trim().toLowerCase() })}
          />
          <MethodsPicker
            options={options}
            value={g.crmIds}
            readOnly={readOnly}
            onChange={crmIds => onChange(i, { crmIds })}
          />
          {!readOnly && (
            <Tooltip label="Удалить группу">
              <ActionIcon
                variant="subtle"
                color="red"
                size="lg"
                mt={LABEL_OFFSET}
                aria-label={`Удалить группу ${g.name}`}
                onClick={() => onRemove(i)}
              >
                <IconTrash size={16} />
              </ActionIcon>
            </Tooltip>
          )}
        </Group>
      ))}
      {tableCollapsible && (
        <Button
          size="compact-sm"
          variant="subtle"
          color="gray"
          mt="xs"
          leftSection={tableOpen ? <IconChevronUp size={14} /> : <IconChevronDown size={14} />}
          onClick={() => setTableOpen(o => !o)}
          style={{ alignSelf: 'flex-start' }}
        >
          {tableOpen ? 'Скрыть способы из CRM' : `Способы из CRM и их коды для шаблона (${rows.length})`}
        </Button>
      )}
      {shownRows.length > 0 && (
        <Table fz="xs" mt={tableCollapsible ? 0 : 'xs'} withTableBorder>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Способ в CRM</Table.Th>
              <Table.Th>В шаблоне</Table.Th>
              <Table.Th>Группы</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {shownRows.map(m => (
              <Table.Tr key={m.id}>
                <Table.Td>{m.name}</Table.Td>
                <Table.Td ff="monospace">method:{m.crmId}</Table.Td>
                <Table.Td>
                  {groupsOf(m.crmId!).map(k => (
                    <Badge key={k} size="xs" variant="light" mr={4}>
                      group:{k}
                    </Badge>
                  ))}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      {options.length === 0 && (
        <Text size="xs" c="dimmed">
          Справочник {kind === 'delivery' ? 'способов доставки' : 'способов оплаты'} пуст - загрузите его из CRM (раздел
          CRM → Справочники).
        </Text>
      )}
    </Stack>
  );
}
