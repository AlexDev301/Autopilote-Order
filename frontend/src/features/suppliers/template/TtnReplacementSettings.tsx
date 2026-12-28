import { Button, Card, Group, MultiSelect, Select, SimpleGrid, Stack, Text } from '@mantine/core';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { qk } from '@/api/query-keys';
import { suppliersApi } from '@/api/services';
import type { Supplier } from '@/api/types';
import { useAuth } from '@/features/auth/auth-context';
import { useCrmStatuses } from '@/features/crm/use-crm-statuses';

const modes = [
  { value: 'MANUAL', label: 'Только после моего подтверждения' },
  { value: 'AUTO', label: 'Заменять автоматически' },
  { value: 'UNTIL_STATUS', label: 'Автоматически до выбранных статусов' }
] as const;
function options(rows: { value: string; label: string }[], selected: string[]) {
  const items = new Map(rows.map(row => [row.value, row]));
  for (const value of selected)
    if (!items.has(value)) items.set(value, { value, label: 'Нет в справочнике (' + value + ')' });
  return [...items.values()];
}
export function TtnReplacementSettings({ supplier: s }: { supplier: Supplier }) {
  const admin = useAuth().hasRole('ADMIN');
  const client = useQueryClient();
  const [mode, setMode] = useState(s.ttnReplacementMode ?? 'MANUAL');
  const [keys, setKeys] = useState(s.ttnStopKeys ?? []);
  const [ids, setIds] = useState((s.ttnStopCrmIds ?? []).map(String));
  const conditional = mode === 'UNTIL_STATUS';
  const supplierStatuses = useQuery({
    queryKey: qk.suppliers.statuses(s.id),
    queryFn: () => suppliersApi.statuses(s.id),
    enabled: conditional
  });
  const crm = useCrmStatuses();
  const save = useMutation({
    mutationFn: () =>
      suppliersApi.update(s.id, {
        ttnReplacementMode: mode,
        ttnStopKeys: conditional ? keys : [],
        ttnStopCrmIds: conditional ? ids.map(Number) : []
      }),
    onSuccess: data => client.setQueryData(qk.suppliers.detail(s.id), data),
    meta: { successMessage: 'Правило замены ТТН сохранено' }
  });
  const invalid = conditional && !keys.length && !ids.length;
  const dirty =
    mode !== s.ttnReplacementMode ||
    (conditional &&
      (JSON.stringify(keys) !== JSON.stringify(s.ttnStopKeys) ||
        JSON.stringify(ids.map(Number)) !== JSON.stringify(s.ttnStopCrmIds)));
  return (
    <Card withBorder mt="sm" padding="md">
      <Stack gap="xs">
        <Group align="flex-end">
          <Select
            label="Замена ТТН поставщика"
            style={{ flex: '1 1 310px' }}
            data={[...modes]}
            value={mode}
            allowDeselect={false}
            disabled={!admin || save.isPending}
            onChange={v => {
              const item = modes.find(m => m.value === v);
              if (item) setMode(item.value);
            }}
          />
          {admin && (
            <Button variant="light" disabled={!dirty || invalid} loading={save.isPending} onClick={() => save.mutate()}>
              Сохранить правило
            </Button>
          )}
        </Group>
        {conditional && (
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <MultiSelect
              label="Статусы у поставщика"
              placeholder="Выберите статусы"
              searchable
              clearable
              disabled={!admin || save.isPending}
              value={keys}
              onChange={setKeys}
              data={options(
                (supplierStatuses.data ?? []).map(x => ({
                  value: x.key,
                  label: x.name === x.code ? x.name : x.name + ' (' + x.code + ')'
                })),
                keys
              )}
              nothingFoundMessage="Добавьте статусы в справочник поставщика"
            />
            <MultiSelect
              label="Статусы заявки SalesDrive"
              placeholder="Выберите статусы"
              searchable
              clearable
              disabled={!admin || save.isPending}
              value={ids}
              onChange={setIds}
              data={options(crm.data ?? [], ids)}
              nothingFoundMessage="Заполните справочник SalesDrive"
            />
          </SimpleGrid>
        )}
        {invalid && (
          <Text size="xs" c="orange">
            Выберите хотя бы один статус в любом из списков.
          </Text>
        )}
        <Text size="xs" c="dimmed">
          {conditional
            ? 'Как только сервис увидит любой выбранный статус, дальнейшие замены в этом заказе потребуют подтверждения, даже если статус снова изменится. Если статус проверить не удалось, потребуется подтверждение.'
            : mode === 'AUTO'
              ? 'Сервис сверит заявку в SalesDrive и заменит номер в CRM и задании. При конфликте потребуется ручная проверка.'
              : 'При смене номера сервис покажет обе ТТН. Подтвердить замену в карточке задания может администратор.'}{' '}
          Первую ТТН сервис получает по прежним правилам.
        </Text>
      </Stack>
    </Card>
  );
}
