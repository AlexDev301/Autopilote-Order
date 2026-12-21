import {
  ActionIcon,
  Alert,
  Autocomplete,
  Badge,
  Button,
  Card,
  Checkbox,
  ColorSwatch,
  Group,
  NumberInput,
  Select,
  SimpleGrid,
  Skeleton,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
  Tooltip
} from '@mantine/core';
import { modals } from '@mantine/modals';
import { IconDeviceFloppy, IconDownload, IconInfoCircle, IconPlus, IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { memo, useCallback, useMemo, useState } from 'react';

import { qk } from '@/api/query-keys';
import { suppliersApi } from '@/api/services';
import type { MonitorKind, Supplier, SupplierStatus } from '@/api/types';
import { QueryError } from '@/components/ui';
import { useAuth } from '@/features/auth/auth-context';
import { useCrmStatuses } from '@/features/crm/use-crm-statuses';
import { formatDateTime } from '@/lib/format';

import { StatusColorSelect } from '../supplier-status';
import { autoStatusColor } from '../supplier-status-color';

import { apiMonitorActive } from './api-monitor';

/** Как часто исполнитель проверяет заказы у поставщика (настройки поставщика) */
export function MonitorSettings({ supplier, kind }: { supplier: Supplier; kind: MonitorKind }) {
  const { hasRole } = useAuth();
  const isAdmin = hasRole('ADMIN');
  const queryClient = useQueryClient();
  const isStatus = kind === 'STATUS';
  const [a, setA] = useState<number | string>(
    isStatus ? supplier.statusCheckIntervalMin : supplier.ttnCheckIntervalMin
  );
  const [b, setB] = useState<number | string>(isStatus ? supplier.statusCheckDays : supplier.ttnWaitHours);
  const save = useMutation({
    mutationFn: () =>
      suppliersApi.update(
        supplier.id,
        isStatus
          ? { statusCheckIntervalMin: Number(a), statusCheckDays: Number(b) }
          : { ttnCheckIntervalMin: Number(a), ttnWaitHours: Number(b) }
      ),
    onSuccess: data => queryClient.setQueryData(qk.suppliers.detail(supplier.id), data),
    meta: { successMessage: 'Настройки проверки сохранены' }
  });
  const dirty = isStatus
    ? Number(a) !== supplier.statusCheckIntervalMin || Number(b) !== supplier.statusCheckDays
    : Number(a) !== supplier.ttnCheckIntervalMin || Number(b) !== supplier.ttnWaitHours;

  return (
    <Card withBorder mb="md" padding="md">
      <Text fw={600} size="sm" mb={4}>
        Когда проверять
      </Text>
      <Text size="xs" c="dimmed" mb="sm">
        {apiMonitorActive(supplier)
          ? isStatus
            ? 'Сервис запрашивает статус заказа через API поставщика - пока статус не станет конечным или поставщик не отменит заказ.'
            : 'Пока задание ждёт ТТН, сервис запрашивает её через API поставщика. Найденная ТТН ставится в задание и уходит в CRM.'
          : isStatus
            ? 'Исполнитель открывает заказ у поставщика и читает статус - пока статус не станет конечным или поставщик не отменит заказ.'
            : 'Пока задание ждёт ТТН, исполнитель ищет её у поставщика. Найденная ТТН ставится в задание и уходит в CRM.'}
      </Text>
      <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm" verticalSpacing="sm" style={{ alignItems: 'end' }}>
        <NumberInput label="Интервал проверки, мин" min={5} max={1440} value={a} onChange={setA} disabled={!isAdmin} />
        <NumberInput
          label={isStatus ? 'Следить после размещения, дней' : 'Ждать ТТН, часов'}
          min={1}
          max={isStatus ? 90 : 720}
          value={b}
          onChange={setB}
          disabled={!isAdmin}
        />
        {isAdmin && (
          <Button
            leftSection={<IconDeviceFloppy size={16} />}
            disabled={!dirty}
            loading={save.isPending}
            onClick={() => save.mutate()}
          >
            Сохранить
          </Button>
        )}
      </SimpleGrid>
      {!isStatus && (
        <Text size="xs" c="dimmed" mt="xs">
          Без этого шаблона и без API ТТН ждут {`TTN_TIMEOUT_MIN`} минут из настроек сервера; с шаблоном или API -
          указанное число часов, потом задание получает ошибку «нет ТТН».
        </Text>
      )}
    </Card>
  );
}

type StatusDraft = Partial<Pick<SupplierStatus, 'name' | 'code' | 'crmStatusId' | 'canCancel' | 'isCancel' | 'isFinal' | 'color'>>;
type CrmOption = { value: string; label: string };

/**
 * Строка статуса. Правки - в черновик (без запросов на сервер), сохраняются кнопкой над таблицей.
 * memo: при правке одной строки остальные не перерисовываются - выбор в списке не подтормаживает.
 */
const StatusRow = memo(function StatusRow({
  s,
  draft,
  crmOptions,
  isAdmin,
  onDraft,
  onRemove
}: {
  s: SupplierStatus;
  draft: StatusDraft | undefined;
  crmOptions: CrmOption[];
  isAdmin: boolean;
  onDraft: (id: number, patch: StatusDraft) => void;
  onRemove: (s: SupplierStatus) => void;
}) {
  const v = { ...s, ...draft };
  const dirty = Boolean(draft && Object.keys(draft).length);
  return (
    <Table.Tr bg={dirty ? 'var(--mantine-color-yellow-light)' : undefined}>
      <Table.Td>
        <Group gap={6} wrap="nowrap">
          <TextInput
            size="xs"
            value={v.name}
            onChange={e => onDraft(s.id, { name: e.currentTarget.value })}
            disabled={!isAdmin}
            aria-label={`Название статуса «${s.name}»`}
            style={{ flex: 1, minWidth: 160 }}
          />
          <ColorSwatch size={10} color={`var(--mantine-color-${autoStatusColor(v)}-6)`} style={{ flexShrink: 0 }} />
          {!v.crmStatusId && !v.canCancel && !v.isCancel && !v.isFinal && !s.cancellationBlocked && (
            <Badge size="xs" color="gray" variant="light" style={{ flexShrink: 0 }}>
              не сопоставлен
            </Badge>
          )}
        </Group>
      </Table.Td>
      <Table.Td>
        <TextInput
          size="xs"
          value={v.code}
          onChange={e => onDraft(s.id, { code: e.currentTarget.value })}
          disabled={!isAdmin}
          aria-label={`Значение в API для «${s.name}»`}
          styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)' } }}
        />
      </Table.Td>
      <Table.Td>{s.ordersNow}</Table.Td>
      <Table.Td>
        <Text size="xs" c="dimmed">
          {s.lastSeenAt ? formatDateTime(s.lastSeenAt) : 'добавлен вручную'}
        </Text>
      </Table.Td>
      <Table.Td>
        <Select
          size="xs"
          placeholder="Не менять"
          clearable
          searchable
          data={crmOptions}
          value={v.crmStatusId ? String(v.crmStatusId) : null}
          onChange={val => onDraft(s.id, { crmStatusId: val ? Number(val) : null })}
          disabled={!isAdmin}
          aria-label={`Статус в CRM для «${s.name}»`}
        />
      </Table.Td>
      <Table.Td>
        <Checkbox
          checked={v.canCancel && !v.isCancel && !v.isFinal && !s.cancellationBlocked}
          disabled={!isAdmin || v.isCancel || v.isFinal || s.cancellationBlocked}
          aria-label={`«${s.name}» - можно отменить`}
          onChange={e => onDraft(s.id, { canCancel: e.currentTarget.checked })}
        />
      </Table.Td>
      <Table.Td>
        <Checkbox
          color="red"
          checked={v.isCancel}
          onChange={e => onDraft(s.id, { isCancel: e.currentTarget.checked })}
          disabled={!isAdmin}
          aria-label={`«${s.name}» - отмена`}
        />
      </Table.Td>
      <Table.Td>
        <Checkbox
          checked={v.isFinal}
          onChange={e => onDraft(s.id, { isFinal: e.currentTarget.checked })}
          disabled={!isAdmin}
          aria-label={`«${s.name}» - конечный`}
        />
      </Table.Td>
      <Table.Td>
        <StatusColorSelect
          value={v.color}
          auto={autoStatusColor({ ...v, color: null })}
          onChange={c => onDraft(s.id, { color: c })}
          disabled={!isAdmin}
          label={`Цвет статуса «${s.name}»`}
        />
      </Table.Td>
      <Table.Td>
        {isAdmin && (
          <Tooltip label="Удалить">
            <ActionIcon variant="subtle" color="red" onClick={() => onRemove(s)} aria-label={`Удалить «${s.name}»`}>
              <IconTrash size={16} />
            </ActionIcon>
          </Tooltip>
        )}
      </Table.Td>
    </Table.Tr>
  );
});

/** Черновик без полей, совпадающих с сохранённым значением */
function cleanDraft(s: SupplierStatus, d: StatusDraft): StatusDraft {
  const out: StatusDraft = {};
  for (const [k, val] of Object.entries(d) as Array<[keyof StatusDraft, unknown]>) {
    if (val !== s[k]) (out as Record<string, unknown>)[k] = val;
  }
  return out;
}

/** Статусы заказа на сайте поставщика и сопоставление с нашими */
export function SupplierStatuses({ supplierId }: { supplierId: number }) {
  const { hasRole } = useAuth();
  const isAdmin = hasRole('ADMIN');
  const queryClient = useQueryClient();
  const crmStatuses = useCrmStatuses();
  const statuses = useQuery({
    queryKey: qk.suppliers.statuses(supplierId),
    queryFn: () => suppliersApi.statuses(supplierId)
  });
  // Статусы, которые бывают в API поставщика (если выбран API) - подсказки для «Значения в API»
  const known = useQuery({
    queryKey: qk.suppliers.knownStatuses(supplierId),
    queryFn: () => suppliersApi.knownStatuses(supplierId)
  });
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const refresh = () => void queryClient.invalidateQueries({ queryKey: qk.suppliers.statuses(supplierId) });

  const create = useMutation({
    mutationFn: () => suppliersApi.createStatus(supplierId, { name: name.trim(), code: code.trim() || undefined }),
    onSuccess: () => {
      setName('');
      setCode('');
      refresh();
    },
    meta: { successMessage: 'Статус добавлен' }
  });
  const importKnown = useMutation({
    mutationFn: () => suppliersApi.importStatuses(supplierId),
    onSuccess: refresh,
    meta: { successMessage: 'Статусы из API добавлены' }
  });
  // Несохранённые правки по строкам: id статуса -> изменённые поля
  const [drafts, setDrafts] = useState<Record<number, StatusDraft>>({});
  const onDraft = useCallback(
    (id: number, patch: StatusDraft) => setDrafts(d => ({ ...d, [id]: { ...d[id], ...patch } })),
    []
  );
  const changed = (statuses.data ?? [])
    .map(s => ({ s, dto: drafts[s.id] ? cleanDraft(s, drafts[s.id]!) : {} }))
    .filter(x => Object.keys(x.dto).length);
  const emptyText = changed.some(x => x.dto.name?.trim() === '' || x.dto.code?.trim() === '');
  const save = useMutation({
    mutationFn: async () => {
      // По очереди: при ошибке (например, значение уже занято) сохранённые строки не повторяются
      for (const { s, dto } of changed) {
        await suppliersApi.updateStatus(supplierId, s.id, {
          ...dto,
          ...(dto.name !== undefined && { name: dto.name.trim() }),
          ...(dto.code !== undefined && { code: dto.code.trim() })
        });
        setDrafts(d => {
          const { [s.id]: _done, ...rest } = d;
          return rest;
        });
      }
    },
    onSettled: refresh,
    meta: { successMessage: 'Статусы сохранены' }
  });
  const crmOptions = useMemo(() => crmStatuses.data ?? [], [crmStatuses.data]);
  const remove = useMutation({
    mutationFn: (id: number) => suppliersApi.deleteStatus(supplierId, id),
    onSuccess: refresh,
    meta: { successMessage: 'Статус удалён' }
  });

  // Стабильная ссылка - строки (memo) не перерисовываются из-за неё
  const removeStatus = remove.mutate;
  const confirmRemove = useCallback(
    (s: SupplierStatus) =>
      modals.openConfirmModal({
        title: `Удалить статус «${s.name}»?`,
        children: <Text size="sm">Если он снова встретится при проверке, то добавится заново без сопоставления.</Text>,
        labels: { confirm: 'Удалить', cancel: 'Отмена' },
        confirmProps: { color: 'red' },
        onConfirm: () => removeStatus(s.id)
      }),
    [removeStatus]
  );

  if (statuses.isPending) return <Skeleton h={200} radius="md" />;
  if (statuses.isError) return <QueryError error={statuses.error} onRetry={() => void statuses.refetch()} />;

  return (
    <Stack gap="md">
      <div>
        <Title order={4}>Статусы поставщика</Title>
        <Text size="sm" c="dimmed">
          Список пополняется сам: каждый новый статус, полученный при проверке, появляется здесь без сопоставления.
          Статус узнаётся по <b>значению в API</b> (или тексту на сайте) - его менять не нужно. <b>Название</b> - ваше,
          его можно переписать по-русски. Укажите статус для CRM и отметьте отмену и конечные статусы.
        </Text>
      </div>
      <Alert variant="light" color="blue" icon={<IconInfoCircle size={18} />}>
        <Text size="sm">
          <b>Можно отменить</b> разрешает исполнителю отменить заказ при отказе в CRM. Отмечайте только статусы до отправки.{' '}
          <b>Отмена</b> - тикет оператору (и уведомление в Telegram), пометка «Отменён поставщиком» в задании, статус в
          CRM, если выбран; заказ больше не проверяется. <b>Конечный</b> - заказ дальше не проверяется (например,
          «Отримано»).
        </Text>
      </Alert>
      {isAdmin && known.data && known.data.length > 0 && (
        <Group gap="sm">
          <Button
            variant="default"
            leftSection={<IconDownload size={16} />}
            loading={importKnown.isPending}
            onClick={() => importKnown.mutate()}
          >
            Заполнить статусы из API
          </Button>
          <Text size="xs" c="dimmed">
            Добавит все {known.data.length} статусов API, которых ещё нет (отмена и конечные - уже отмечены). Останется
            выбрать статусы CRM и при желании переименовать.
          </Text>
        </Group>
      )}
      {crmStatuses.data && crmStatuses.data.length === 0 && (
        <Alert variant="light" color="yellow">
          Статусов CRM нет: импортируйте справочники (SalesDrive CRM → Справочники), чтобы выбрать статус для заявки.
        </Alert>
      )}
      {isAdmin && (
        <Group gap="xs">
          <Button
            leftSection={<IconDeviceFloppy size={16} />}
            disabled={!changed.length || emptyText}
            loading={save.isPending}
            onClick={() => save.mutate()}
          >
            Сохранить изменения{changed.length ? ` (${changed.length})` : ''}
          </Button>
          {changed.length > 0 && (
            <Button variant="default" disabled={save.isPending} onClick={() => setDrafts({})}>
              Отменить
            </Button>
          )}
          {emptyText && (
            <Text size="xs" c="red">
              Название и значение в API не могут быть пустыми
            </Text>
          )}
        </Group>
      )}
      <Table.ScrollContainer minWidth={1460}>
        <Table verticalSpacing="xs" striped>
          <Table.Thead>
            <Table.Tr>
              <Table.Th miw={300}>Название</Table.Th>
              <Table.Th w={220}>Значение в API / на сайте</Table.Th>
              <Table.Th w={110}>Заказов сейчас</Table.Th>
              <Table.Th w={170}>Последний раз</Table.Th>
              <Table.Th w={260}>Статус в CRM</Table.Th>
              <Table.Th w={110}>Можно отменить</Table.Th>
              <Table.Th w={80}>Отмена</Table.Th>
              <Table.Th w={90}>Конечный</Table.Th>
              <Table.Th w={190}>Цвет</Table.Th>
              <Table.Th w={50} />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {statuses.data.length === 0 && (
              <Table.Tr>
                <Table.Td colSpan={10}>
                  <Text size="sm" c="dimmed" ta="center" py="sm">
                    Статусов пока нет: они появятся после первых проверок или добавьте их вручную
                  </Text>
                </Table.Td>
              </Table.Tr>
            )}
            {statuses.data.map(s => (
              <StatusRow
                key={s.id}
                s={s}
                draft={drafts[s.id]}
                crmOptions={crmOptions}
                isAdmin={isAdmin}
                onDraft={onDraft}
                onRemove={confirmRemove}
              />
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {isAdmin && (
        <Group gap="xs" align="end" wrap="wrap">
          <TextInput
            label="Название"
            placeholder="Как вам удобно, напр. «Отменён»"
            value={name}
            onChange={e => setName(e.currentTarget.value)}
            w={280}
            onKeyDown={e => {
              if (e.key === 'Enter' && name.trim()) create.mutate();
            }}
          />
          <Autocomplete
            label="Значение в API / на сайте"
            placeholder={
              known.data?.length ? 'Выберите или впишите, напр. canceled' : 'Как пишет сайт; пусто - как название'
            }
            data={(known.data ?? []).map(k => k.code)}
            renderOption={({ option }) => {
              const k = known.data?.find(x => x.code === option.value);
              return (
                <div>
                  <Text size="sm" ff="monospace">
                    {option.value}
                  </Text>
                  {k && (
                    <Text size="xs" c="dimmed">
                      {k.label}
                    </Text>
                  )}
                </div>
              );
            }}
            value={code}
            onChange={v => {
              setCode(v);
              // Выбрали из списка, а название пустое - подставим подпись API
              const k = known.data?.find(x => x.code === v);
              if (k && !name.trim()) setName(k.label);
            }}
            w={300}
          />
          <Button
            leftSection={<IconPlus size={16} />}
            disabled={!name.trim()}
            loading={create.isPending}
            onClick={() => create.mutate()}
          >
            Добавить
          </Button>
        </Group>
      )}
    </Stack>
  );
}
