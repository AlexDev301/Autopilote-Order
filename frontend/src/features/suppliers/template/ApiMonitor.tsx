import { Alert, Badge, Button, Card, Group, PasswordInput, Select, SimpleGrid, Switch, Text } from '@mantine/core';
import { IconApi, IconDeviceFloppy, IconPlugConnected, IconRefresh, IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { qk } from '@/api/query-keys';
import { suppliersApi } from '@/api/services';
import type { MonitorKind, Supplier, SupplierApiRun, SupplierApiTest } from '@/api/types';
import { useAuth } from '@/features/auth/auth-context';
import { formatDateTime } from '@/lib/format';

import { apiMonitorActive } from './api-monitor';

/**
 * API поставщика: выбор адаптера, токен, включение проверки статуса и ТТН через API.
 * Заказ по-прежнему оформляется шаблоном; через API сервис сам проверяет статус и ТТН (без исполнителя и шаблонов мониторинга).
 */
export function ApiMonitorCard({
  supplier,
  onOpenSettings
}: {
  supplier: Supplier;
  /** Открыть настройки интервалов (плитка «Статус заказа» / «Ожидание ТТН») */
  onOpenSettings?: (kind: MonitorKind) => void;
}) {
  const { hasRole } = useAuth();
  const isAdmin = hasRole('ADMIN');
  const queryClient = useQueryClient();
  const adapters = useQuery({
    queryKey: qk.suppliers.apiAdapters,
    queryFn: suppliersApi.apiAdapters,
    staleTime: Infinity
  });
  const [token, setToken] = useState('');
  const [test, setTest] = useState<SupplierApiTest | null>(null);
  const [run, setRun] = useState<SupplierApiRun | null>(null);

  const apply = (data: Supplier) => {
    queryClient.setQueryData(qk.suppliers.detail(supplier.id), data);
    void queryClient.invalidateQueries({ queryKey: qk.suppliers.all });
  };
  const refresh = () => void queryClient.invalidateQueries({ queryKey: qk.suppliers.detail(supplier.id) });

  const update = useMutation({
    mutationFn: (dto: { apiProvider?: string | null; apiMonitor?: boolean }) => suppliersApi.update(supplier.id, dto),
    onSuccess: apply,
    meta: { successMessage: 'Настройки API сохранены' }
  });
  const saveToken = useMutation({
    mutationFn: () => suppliersApi.setApiToken(supplier.id, token.trim()),
    onSuccess: data => {
      setToken('');
      apply(data);
    },
    meta: { successMessage: 'Токен сохранён' }
  });
  const clearToken = useMutation({
    mutationFn: () => suppliersApi.clearApiToken(supplier.id),
    onSuccess: apply,
    meta: { successMessage: 'Токен удалён, проверка через API выключена' }
  });
  const testConn = useMutation({
    mutationFn: () => suppliersApi.apiTest(supplier.id),
    onSuccess: r => {
      setTest(r);
      refresh();
    }
  });
  const checkNow = useMutation({
    mutationFn: () => suppliersApi.apiCheck(supplier.id),
    onSuccess: r => {
      setRun(r);
      refresh();
      void queryClient.invalidateQueries({ queryKey: qk.suppliers.statuses(supplier.id) });
    }
  });

  const options = [
    { value: '', label: 'Нет API' },
    ...(adapters.data ?? []).map(a => ({ value: a.key, label: a.label }))
  ];
  const active = apiMonitorActive(supplier);
  const canMonitor = Boolean(supplier.apiProvider && supplier.hasApiToken);

  return (
    <Card withBorder padding="md">
      <Group justify="space-between" mb={4} wrap="nowrap">
        <Group gap={6}>
          <IconApi size={18} />
          <Text fw={600} size="sm">
            API поставщика
          </Text>
        </Group>
        {active ? (
          <Badge color={supplier.apiLastError ? 'red' : 'teal'} variant="light">
            {supplier.apiLastError ? 'ошибка API' : 'статус и ТТН через API'}
          </Badge>
        ) : (
          <Badge color="gray" variant="light">
            не используется
          </Badge>
        )}
      </Group>
      <Text size="xs" c="dimmed" mb="sm">
        Если у поставщика есть API, сервис сам проверяет статус заказа и ТТН по номеру у поставщика, одним запросом
        сразу для многих заказов. Шаблоны «Статус» и «ТТН» и исполнитель для этого не нужны. Заказ по-прежнему
        оформляется шаблоном.
      </Text>

      <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm" verticalSpacing="sm" style={{ alignItems: 'end' }}>
        <Select
          label="API"
          data={options}
          value={supplier.apiProvider ?? ''}
          onChange={v => update.mutate({ apiProvider: v || null, ...(!v && { apiMonitor: false }) })}
          allowDeselect={false}
          disabled={!isAdmin || update.isPending}
        />
        <PasswordInput
          label="Токен API"
          placeholder={supplier.hasApiToken ? 'задан - введите, чтобы заменить' : 'Bearer-токен из кабинета поставщика'}
          value={token}
          onChange={e => setToken(e.currentTarget.value)}
          disabled={!isAdmin || !supplier.apiProvider}
          autoComplete="new-password"
        />
        {isAdmin && (
          <Group gap="xs" wrap="nowrap">
            <Button
              leftSection={<IconDeviceFloppy size={16} />}
              disabled={!token.trim() || !supplier.apiProvider}
              loading={saveToken.isPending}
              onClick={() => saveToken.mutate()}
            >
              Сохранить токен
            </Button>
            {supplier.hasApiToken && (
              <Button
                variant="default"
                color="red"
                leftSection={<IconTrash size={16} />}
                loading={clearToken.isPending}
                onClick={() => clearToken.mutate()}
              >
                Удалить
              </Button>
            )}
          </Group>
        )}
      </SimpleGrid>

      <Group justify="space-between" mt="md" gap="sm">
        <Switch
          label="Проверять статус и ТТН через API"
          checked={supplier.apiMonitor}
          disabled={!isAdmin || (!canMonitor && !supplier.apiMonitor) || update.isPending}
          onChange={e => update.mutate({ apiMonitor: e.currentTarget.checked })}
        />
        {isAdmin && (
          <Group gap="xs">
            <Button
              variant="default"
              leftSection={<IconPlugConnected size={16} />}
              disabled={!canMonitor}
              loading={testConn.isPending}
              onClick={() => testConn.mutate()}
            >
              Проверить подключение
            </Button>
            <Button
              variant="default"
              leftSection={<IconRefresh size={16} />}
              disabled={!active}
              loading={checkNow.isPending}
              onClick={() => checkNow.mutate()}
            >
              Проверить заказы сейчас
            </Button>
          </Group>
        )}
      </Group>

      <Group gap="xs" mt="sm" wrap="wrap">
        <Text size="xs" c="dimmed">
          Статус: каждые {supplier.statusCheckIntervalMin} мин, {supplier.statusCheckDays} дн. после оформления · ТТН:
          каждые {supplier.ttnCheckIntervalMin} мин, ждать {supplier.ttnWaitHours} ч
        </Text>
        {onOpenSettings && (
          <Group gap={4}>
            <Button size="compact-xs" variant="subtle" onClick={() => onOpenSettings('STATUS')}>
              Изменить для статуса
            </Button>
            <Button size="compact-xs" variant="subtle" onClick={() => onOpenSettings('TTN')}>
              Изменить для ТТН
            </Button>
          </Group>
        )}
      </Group>

      {(supplier.apiLastOkAt || supplier.apiLastError) && (
        <Text size="xs" c="dimmed" mt="sm">
          {supplier.apiLastOkAt && `Последний успешный запрос: ${formatDateTime(supplier.apiLastOkAt)}`}
          {supplier.apiLastOkAt && supplier.apiLastError && ' · '}
          {supplier.apiLastError && (
            <Text span size="xs" c="red">
              Ошибка {formatDateTime(supplier.apiLastErrorAt)}: {supplier.apiLastError}
            </Text>
          )}
        </Text>
      )}

      {test && (
        <Alert mt="sm" variant="light" color={test.ok ? 'teal' : 'red'} withCloseButton onClose={() => setTest(null)}>
          {test.ok
            ? test.sample
              ? `Подключение работает. Заказ ${test.sampleId}: ${test.sample.status ?? 'статус не указан'}${test.sample.ttn ? `, ТТН ${test.sample.ttn}` : ''}.`
              : `Подключение работает (токен принят${test.notFound ? `, заказ ${test.sampleId} не найден - это нормально, если заказов через этот аккаунт ещё не было` : ''}).`
            : `Не работает: ${test.error}`}
        </Alert>
      )}
      {run && (
        <Alert mt="sm" variant="light" color={run.error ? 'red' : 'teal'} withCloseButton onClose={() => setRun(null)}>
          {run.error
            ? `Ошибка: ${run.error}`
            : run.checked || run.notFound.length || run.badIds.length
              ? `Проверено заказов: ${run.checked}. Новых ТТН: ${run.ttn}, смен статуса: ${run.statusChanged}${run.canceled ? `, отмен: ${run.canceled}` : ''}.` +
                (run.notFound.length ? ` Не найдены у поставщика: ${run.notFound.join(', ')}.` : '') +
                (run.badIds.length ? ` Номер не подходит для API: ${run.badIds.join(', ')}.` : '')
              : 'Нет заказов для проверки: все проверены, отменены или статус уже конечный.'}
        </Alert>
      )}
    </Card>
  );
}
