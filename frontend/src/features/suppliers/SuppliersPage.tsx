import { ActionIcon, Badge, Button, Card, Group, Menu, Select, Stack, Text, TextInput, Tooltip } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { modals } from '@mantine/modals';
import {
  IconBuildingStore,
  IconCookie,
  IconDots,
  IconKey,
  IconLock,
  IconPencil,
  IconPlus,
  IconSearch,
  IconTemplate,
  IconTrash,
  IconWallet,
  IconPlayerPause,
  IconPlayerPlay,
  IconRadar
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DataTable } from 'mantine-datatable';
import { useState } from 'react';
import { useNavigate } from 'react-router';

import { qk } from '@/api/query-keys';
import { suppliersApi } from '@/api/services';
import type { Supplier, SupplierTtnMode } from '@/api/types';
import { EnumBadge, PageHeader, QueryError } from '@/components/ui';
import { useAuth } from '@/features/auth/auth-context';
import { formatMoney, formatRelative } from '@/lib/format';
import { SUPPLIER_TTN_MODE, toSelectData } from '@/lib/labels';

import { MarketplaceModal } from './MarketplaceModal';
import { supplierModals } from './supplier-modals';

export default function SuppliersPage() {
  const navigate = useNavigate();
  const { hasRole } = useAuth();
  const isAdmin = hasRole('ADMIN');
  const queryClient = useQueryClient();

  const [search, setSearch] = useState('');
  const [debouncedSearch] = useDebouncedValue(search.trim(), 300);
  const [status, setStatus] = useState<string | null>(null);
  const [ttnMode, setTtnMode] = useState<string | null>(null);

  const filters = {
    search: debouncedSearch || undefined,
    status: status === null ? undefined : status === 'true',
    ttnMode: (ttnMode as SupplierTtnMode | null) ?? undefined
  };
  const list = useQuery({
    queryKey: qk.suppliers.list(filters),
    queryFn: () => suppliersApi.list(filters),
    refetchInterval: query => query.state.data?.some(s => s.trackBalance && s.balanceAlertThreshold != null) ? 60000 : false
  });

  // Пауза выдачи заданий поставщика (в т.ч. снятие авто-паузы после ошибок подряд)
  const resume = useMutation({
    mutationFn: (id: number) => suppliersApi.resume(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: qk.suppliers.all }),
    meta: { successMessage: 'Выдача заданий возобновлена' }
  });
  const pause = useMutation({
    mutationFn: (id: number) => suppliersApi.pause(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: qk.suppliers.all }),
    meta: { successMessage: 'Поставщик на паузе: его задания не выдаются исполнителю' }
  });

  const removeSecret = useMutation({
    mutationFn: ({ id, what }: { id: number; what: 'credentials' | 'cookies' }) =>
      what === 'credentials' ? suppliersApi.deleteCredentials(id) : suppliersApi.deleteCookies(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: qk.suppliers.all }),
    meta: { successMessage: 'Удалено' }
  });

  const confirmRemove = (s: Supplier, what: 'credentials' | 'cookies') =>
    modals.openConfirmModal({
      title: what === 'credentials' ? 'Удалить доступы?' : 'Удалить cookies?',
      children: (
        <Text size="sm">
          {what === 'credentials'
            ? `Исполнитель не сможет войти в кабинет «${s.name}», пока не будут заданы новые.`
            : `Исполнитель будет входить в кабинет «${s.name}» заново по логину и паролю.`}
        </Text>
      ),
      labels: { confirm: 'Удалить', cancel: 'Отмена' },
      confirmProps: { color: 'red' },
      onConfirm: () => removeSecret.mutate({ id: s.id, what })
    });

  return (
    <>
      <PageHeader
        title="Поставщики"
        description="Сопоставление с базой товаров, режим ТТН, доступы и шаблоны оформления"
        icon={IconBuildingStore}
        actions={
          isAdmin && (
            <Button leftSection={<IconPlus size={16} />} onClick={() => supplierModals.edit()}>
              Добавить
            </Button>
          )
        }
      />

      <Card p="md" mb="md">
        <Group gap="sm" align="flex-end">
          <TextInput
            label="Поиск"
            placeholder="Название, код"
            leftSection={<IconSearch size={16} />}
            value={search}
            onChange={e => setSearch(e.currentTarget.value)}
            w={{ base: '100%', sm: 260 }}
          />
          <Select
            label="Режим ТТН"
            placeholder="Все"
            data={toSelectData(SUPPLIER_TTN_MODE)}
            value={ttnMode}
            onChange={setTtnMode}
            clearable
            w={{ base: '100%', sm: 200 }}
          />
          <Select
            label="Статус"
            placeholder="Все"
            data={[
              { value: 'true', label: 'Активные' },
              { value: 'false', label: 'Отключённые' }
            ]}
            value={status}
            onChange={setStatus}
            clearable
            w={{ base: '100%', sm: 160 }}
          />
        </Group>
      </Card>

      {list.isError ? (
        <QueryError error={list.error} onRetry={() => void list.refetch()} />
      ) : (
        <Card p={0}>
          <DataTable<Supplier>
            minHeight={240}
            highlightOnHover
            horizontalSpacing="md"
            verticalSpacing="sm"
            records={list.data ?? []}
            fetching={list.isFetching}
            noRecordsText="Поставщиков нет"
            columns={[
              {
                accessor: 'name',
                title: 'Поставщик',
                render: s => (
                  <div>
                    <Group gap={6}>
                      <Text size="sm" fw={600}>
                        {s.name}
                      </Text>
                      {s.code && (
                        <Badge size="xs" variant="outline" color="gray">
                          {s.code}
                        </Badge>
                      )}
                    </Group>
                    <Text size="xs" c="dimmed">
                      {s.lookupSupplierId !== null
                        ? `ID в базе товаров: ${s.lookupSupplierId}`
                        : 'не сопоставлен с базой товаров'}
                    </Text>
                  </div>
                )
              },
              {
                accessor: 'ttnMode',
                title: 'ТТН',
                render: s => (
                  <Tooltip label={s.ttnPolicy} multiline maw={300}>
                    <Group gap={4} wrap="nowrap">
                      <EnumBadge value={s.ttnMode} map={SUPPLIER_TTN_MODE} />
                      {s.ttnFileRequired && (
                        <Badge size="sm" color="orange">
                          + PDF
                        </Badge>
                      )}
                    </Group>
                  </Tooltip>
                )
              },
              {
                accessor: 'access',
                title: 'Доступ',
                render: s => (
                  <Group gap={4}>
                    <Badge color={s.hasCredentials ? 'teal' : 'gray'} leftSection={<IconLock size={11} />}>
                      {s.hasCredentials ? 'логин' : 'нет логина'}
                    </Badge>
                    {s.hasCookies && (
                      <Tooltip label={`Обновлены ${formatRelative(s.cookiesUpdatedAt)}`}>
                        <Badge color="grape" leftSection={<IconCookie size={11} />}>
                          cookies
                        </Badge>
                      </Tooltip>
                    )}
                  </Group>
                )
              },
              {
                accessor: 'balance',
                title: 'Баланс',
                textAlign: 'right',
                hidden: !(list.data ?? []).some(x => x.trackBalance),
                render: s =>
                  s.trackBalance ? (
                    <div>
                      <Tooltip
                        label={
                          s.balanceAt ? `Обновлён ${formatRelative(s.balanceAt)}` : 'Ожидается актуальный остаток'
                        }
                        withArrow
                      >
                        <Text size="sm" fw={600} className="tabular-nums">
                          {s.balance !== null ? formatMoney(s.balance) : '-'}
                        </Text>
                      </Tooltip>
                      {s.balanceAlertThreshold != null && (
                        <Text size="xs" c="dimmed">Порог {formatMoney(s.balanceAlertThreshold)}</Text>
                      )}
                      {s.balanceAlertThreshold != null && s.balance !== null && s.balanceAt &&
                        Date.now() - Date.parse(s.balanceAt) < (s.balanceFreshMin ?? 15) * 60000 && Number(s.balance) <= Number(s.balanceAlertThreshold) && (
                          <Badge color="orange" variant="light" size="sm">Низкий баланс</Badge>
                        )}
                      {(s.paymentMode === 'BALANCE' || s.balanceAlertThreshold != null) && (!s.balanceAt || Date.now() - Date.parse(s.balanceAt) >= (s.balanceFreshMin ?? 15) * 60000) && (
                        <Text size="xs" c="orange">Нужен свежий остаток</Text>
                      )}
                      {s.charged30d && s.charged30d.orders > 0 && (
                        <Text size="xs" c="dimmed" className="tabular-nums">
                          списано за 30 дн.: {formatMoney(s.charged30d.amount)} · {s.charged30d.orders} зак.
                        </Text>
                      )}
                    </div>
                  ) : (
                    <Text size="xs" c="dimmed">
                      не ведётся
                    </Text>
                  )
              },
              {
                accessor: 'status',
                title: 'Статус',
                render: s => (
                  <Stack gap={4} align="flex-start">
                    <Badge color={s.status ? 'teal' : 'gray'}>{s.status ? 'Активен' : 'Отключён'}</Badge>
                    {s.pausedAt && (
                      <Tooltip label={s.pauseReason ?? 'На паузе'} multiline maw={340} withArrow>
                        <Badge color="red" variant="light" leftSection={<IconPlayerPause size={11} />}>
                          на паузе
                        </Badge>
                      </Tooltip>
                    )}
                    {!s.pausedAt && s.failStreakLimit !== null && s.failStreak > 0 && (
                      <Text size="xs" c="orange">
                        ошибок подряд: {s.failStreak} из {s.failStreakLimit}
                      </Text>
                    )}
                  </Stack>
                )
              },
              {
                accessor: 'actions',
                title: '',
                textAlign: 'right',
                render: s => (
                  <Group gap={4} justify="flex-end" wrap="nowrap">
                    <Tooltip label="Шаблон оформления">
                      <ActionIcon onClick={() => navigate(`/suppliers/${s.id}/template`)} aria-label="Шаблон">
                        <IconTemplate size={18} />
                      </ActionIcon>
                    </Tooltip>
                    <Tooltip label="Мониторинг: статусы и ТТН у поставщика">
                      <ActionIcon
                        onClick={() => navigate(`/suppliers/${s.id}/template?variant=STATUS`)}
                        aria-label="Мониторинг"
                      >
                        <IconRadar size={18} />
                      </ActionIcon>
                    </Tooltip>
                    {isAdmin && (
                      <Menu position="bottom-end">
                        <Menu.Target>
                          <ActionIcon aria-label="Действия">
                            <IconDots size={18} />
                          </ActionIcon>
                        </Menu.Target>
                        <Menu.Dropdown>
                          <Menu.Item leftSection={<IconPencil size={16} />} onClick={() => supplierModals.edit(s)}>
                            Редактировать
                          </Menu.Item>
                          <Menu.Item
                            leftSection={<IconBuildingStore size={16} />}
                            onClick={() => modals.open({
                              title: `Акционная доставка · ${s.name}`, size: 'lg',
                              children: <MarketplaceModal id={s.id} />
                            })}
                          >
                            Сайты и акционная доставка
                          </Menu.Item>
                          {s.pausedAt ? (
                            <Menu.Item
                              color="teal"
                              leftSection={<IconPlayerPlay size={16} />}
                              onClick={() => resume.mutate(s.id)}
                            >
                              Возобновить выдачу заданий
                            </Menu.Item>
                          ) : (
                            <Menu.Item leftSection={<IconPlayerPause size={16} />} onClick={() => pause.mutate(s.id)}>
                              Поставить на паузу
                            </Menu.Item>
                          )}
                          <Menu.Item leftSection={<IconKey size={16} />} onClick={() => supplierModals.credentials(s)}>
                            {s.hasCredentials ? 'Заменить логин и пароль' : 'Задать логин и пароль'}
                          </Menu.Item>
                          <Menu.Item leftSection={<IconCookie size={16} />} onClick={() => supplierModals.cookies(s)}>
                            Загрузить cookies
                          </Menu.Item>
                          {s.trackBalance && (
                            <Menu.Item leftSection={<IconWallet size={16} />} onClick={() => supplierModals.balance(s)}>
                              Указать баланс
                            </Menu.Item>
                          )}
                          {(s.hasCredentials || s.hasCookies) && <Menu.Divider />}
                          {s.hasCredentials && (
                            <Menu.Item
                              color="red"
                              leftSection={<IconTrash size={16} />}
                              onClick={() => confirmRemove(s, 'credentials')}
                            >
                              Удалить доступы
                            </Menu.Item>
                          )}
                          {s.hasCookies && (
                            <Menu.Item
                              color="red"
                              leftSection={<IconTrash size={16} />}
                              onClick={() => confirmRemove(s, 'cookies')}
                            >
                              Удалить cookies
                            </Menu.Item>
                          )}
                        </Menu.Dropdown>
                      </Menu>
                    )}
                  </Group>
                )
              }
            ]}
          />
        </Card>
      )}
    </>
  );
}
