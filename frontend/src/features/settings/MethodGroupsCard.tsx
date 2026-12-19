import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Code,
  Group,
  MultiSelect,
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
  Tooltip
} from '@mantine/core';
import { IconInfoCircle, IconPlus, IconTrash } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { qk } from '@/api/query-keys';
import { dictionariesApi } from '@/api/services';
import type { DictionaryItem, MethodGroup, MethodGroups } from '@/api/types';

import { useSaveSettings } from './hooks';

type Kind = keyof MethodGroups;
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
          <MultiSelect
            label="Способы из CRM"
            placeholder={g.crmIds.length ? undefined : 'Выберите'}
            data={options}
            value={g.crmIds.map(String)}
            onChange={v => onChange(i, { crmIds: v.map(Number) })}
            searchable
            disabled={readOnly}
            style={{ flex: 1, minWidth: 0 }}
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
      {options.length > 0 && (
        <Table fz="xs" mt="xs" withTableBorder>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Способ в CRM</Table.Th>
              <Table.Th>В шаблоне</Table.Th>
              <Table.Th>Группы</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {methods
              .filter(m => m.crmId)
              .map(m => (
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
