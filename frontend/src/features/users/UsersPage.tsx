import {
  ActionIcon,
  Avatar,
  Badge,
  Button,
  Card,
  Group,
  Menu,
  PasswordInput,
  SegmentedControl,
  Stack,
  Tabs,
  Text,
  TextInput,
  Tooltip
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { useDebouncedValue } from '@mantine/hooks';
import { modals } from '@mantine/modals';
import {
  IconBrandTelegram,
  IconDots,
  IconLinkOff,
  IconLock,
  IconLockOpen,
  IconPlus,
  IconSearch,
  IconShieldCheck,
  IconUserCog,
  IconUsers
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { zod4Resolver } from 'mantine-form-zod-resolver';
import { DataTable } from 'mantine-datatable';
import { useState } from 'react';
import { z } from 'zod';

import { qk } from '@/api/query-keys';
import { telegramApi, usersApi } from '@/api/services';
import type { TelegramLink, User, UserRole } from '@/api/types';
import { EnumBadge, PageHeader, QueryError } from '@/components/ui';
import { useCurrentUser } from '@/features/auth/auth-context';
import { getFieldErrors } from '@/lib/errors';
import { formatDateTime, formatRelative } from '@/lib/format';
import { passwordSchema } from '@/lib/validation';
import { ROLE, SEVERITY } from '@/lib/labels';

export default function UsersPage() {
  return (
    <>
      <PageHeader
        title="Пользователи"
        description="Доступ к панели и Telegram-боту"
        icon={IconUsers}
        actions={
          <Button leftSection={<IconPlus size={16} />} onClick={openCreateUser}>
            Добавить
          </Button>
        }
      />
      <Tabs defaultValue="users" keepMounted={false}>
        <Tabs.List mb="md">
          <Tabs.Tab value="users" leftSection={<IconUsers size={16} />}>
            Пользователи
          </Tabs.Tab>
          <Tabs.Tab value="telegram" leftSection={<IconBrandTelegram size={16} />}>
            Привязки Telegram
          </Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="users">
          <UsersTable />
        </Tabs.Panel>
        <Tabs.Panel value="telegram">
          <TelegramLinks />
        </Tabs.Panel>
      </Tabs>
    </>
  );
}

function UsersTable() {
  const me = useCurrentUser();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [debounced] = useDebouncedValue(search.trim(), 300);
  const users = useQuery({ queryKey: qk.users.list(debounced), queryFn: () => usersApi.list(debounced || undefined) });

  const update = useMutation({
    mutationFn: ({ id, ...dto }: { id: number; role?: UserRole; isBanned?: boolean }) => usersApi.update(id, dto),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: qk.users.all }),
    meta: { successMessage: 'Пользователь обновлён' }
  });

  const confirmBan = (u: User) =>
    modals.openConfirmModal({
      title: u.isBanned ? 'Разблокировать?' : 'Заблокировать пользователя?',
      children: (
        <Text size="sm">
          {u.isBanned
            ? `${u.username} снова сможет входить в панель и пользоваться ботом.`
            : `${u.username} будет сразу отключён от панели и бота: все его сессии перестанут работать.`}
        </Text>
      ),
      labels: { confirm: u.isBanned ? 'Разблокировать' : 'Заблокировать', cancel: 'Отмена' },
      confirmProps: { color: u.isBanned ? 'teal' : 'red' },
      onConfirm: () => update.mutate({ id: u.id, isBanned: !u.isBanned })
    });

  return (
    <Stack gap="md">
      <TextInput
        placeholder="Поиск по логину или email"
        leftSection={<IconSearch size={16} />}
        value={search}
        onChange={e => setSearch(e.currentTarget.value)}
        maw={340}
      />
      {users.isError ? (
        <QueryError error={users.error} onRetry={() => void users.refetch()} />
      ) : (
        <Card p={0}>
          <DataTable<User>
            minHeight={200}
            horizontalSpacing="md"
            verticalSpacing="sm"
            records={users.data ?? []}
            fetching={users.isFetching}
            noRecordsText="Никого не найдено"
            columns={[
              {
                accessor: 'username',
                title: 'Пользователь',
                render: u => (
                  <Group gap="sm" wrap="nowrap">
                    <Avatar name={u.username} color="initials" radius="xl" size={34} />
                    <div>
                      <Group gap={6}>
                        <Text size="sm" fw={600}>
                          {u.username}
                        </Text>
                        {u.id === me.id && (
                          <Badge size="xs" variant="outline">
                            это вы
                          </Badge>
                        )}
                      </Group>
                      <Text size="xs" c="dimmed">
                        {u.email}
                      </Text>
                    </div>
                  </Group>
                )
              },
              { accessor: 'role', title: 'Роль', render: u => <EnumBadge value={u.role} map={ROLE} /> },
              {
                accessor: 'twoFactorEnabled',
                title: '2FA',
                render: u =>
                  u.twoFactorEnabled ? (
                    <Tooltip label="Двухфакторная защита включена">
                      <Badge color="teal" leftSection={<IconShieldCheck size={12} />}>
                        вкл.
                      </Badge>
                    </Tooltip>
                  ) : (
                    <Badge color="gray">выкл.</Badge>
                  )
              },
              { accessor: 'lastLoginAt', title: 'Последний вход', render: u => formatRelative(u.lastLoginAt) },
              {
                accessor: 'isBanned',
                title: 'Статус',
                render: u => (
                  <Badge color={u.isBanned ? 'red' : 'teal'}>{u.isBanned ? 'Заблокирован' : 'Активен'}</Badge>
                )
              },
              {
                accessor: 'actions',
                title: '',
                textAlign: 'right',
                render: u =>
                  u.id !== me.id && (
                    <Menu position="bottom-end">
                      <Menu.Target>
                        <ActionIcon aria-label="Действия">
                          <IconDots size={18} />
                        </ActionIcon>
                      </Menu.Target>
                      <Menu.Dropdown>
                        <Menu.Item
                          leftSection={<IconUserCog size={16} />}
                          onClick={() => update.mutate({ id: u.id, role: u.role === 'ADMIN' ? 'OPERATOR' : 'ADMIN' })}
                        >
                          Сделать {u.role === 'ADMIN' ? 'оператором' : 'администратором'}
                        </Menu.Item>
                        <Menu.Item
                          color={u.isBanned ? 'teal' : 'red'}
                          leftSection={u.isBanned ? <IconLockOpen size={16} /> : <IconLock size={16} />}
                          onClick={() => confirmBan(u)}
                        >
                          {u.isBanned ? 'Разблокировать' : 'Заблокировать'}
                        </Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
                  )
              }
            ]}
          />
        </Card>
      )}
    </Stack>
  );
}

function TelegramLinks() {
  const queryClient = useQueryClient();
  const links = useQuery({ queryKey: qk.telegram.links, queryFn: telegramApi.links });
  const unlink = useMutation({
    mutationFn: telegramApi.unlink,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: qk.telegram.links }),
    meta: { successMessage: 'Привязка удалена' }
  });

  if (links.isError) return <QueryError error={links.error} onRetry={() => void links.refetch()} />;
  return (
    <Card p={0}>
      <DataTable<TelegramLink>
        minHeight={180}
        horizontalSpacing="md"
        records={links.data ?? []}
        fetching={links.isFetching}
        noRecordsText="Никто не привязал Telegram. Привязка - в «Моём кабинете» каждого пользователя"
        columns={[
          { accessor: 'user', title: 'Пользователь', render: l => l.user?.username ?? `#${l.userId}` },
          { accessor: 'username', title: 'Telegram', render: l => (l.username ? `@${l.username}` : l.telegramUserId) },
          {
            accessor: 'notify',
            title: 'Уведомления',
            render: l =>
              l.notify ? (
                <Group gap={4}>
                  <Text size="sm">от</Text>
                  <EnumBadge value={l.minSeverity} map={SEVERITY} size="xs" />
                </Group>
              ) : (
                <Badge color="gray">выкл.</Badge>
              )
          },
          { accessor: 'createdAt', title: 'Привязан', render: l => formatDateTime(l.createdAt) },
          { accessor: 'lastSeenAt', title: 'Активность', render: l => formatRelative(l.lastSeenAt) },
          {
            accessor: 'actions',
            title: '',
            textAlign: 'right',
            render: l => (
              <Tooltip label="Отвязать">
                <ActionIcon
                  color="red"
                  aria-label="Отвязать"
                  onClick={() =>
                    modals.openConfirmModal({
                      title: 'Отвязать Telegram?',
                      children: (
                        <Text size="sm">Бот перестанет отвечать этому пользователю, пока он не привяжется заново.</Text>
                      ),
                      labels: { confirm: 'Отвязать', cancel: 'Отмена' },
                      confirmProps: { color: 'red' },
                      onConfirm: () => unlink.mutate(l.id)
                    })
                  }
                >
                  <IconLinkOff size={18} />
                </ActionIcon>
              </Tooltip>
            )
          }
        ]}
      />
    </Card>
  );
}

// ── Создание пользователя ──────────────────────────────────────────────────
const createUserSchema = z.object({
  email: z.email('Неверный email'),
  username: z
    .string()
    .trim()
    .min(3, 'Минимум 3 символа')
    .max(32)
    .regex(/^[a-zA-Z0-9_.-]+$/, 'Латиница, цифры, _ . -'),
  password: passwordSchema,
  role: z.enum(['ADMIN', 'OPERATOR'])
});
type CreateUserValues = z.infer<typeof createUserSchema>;

function openCreateUser() {
  const id = modals.open({
    title: 'Новый пользователь',
    children: <CreateUserForm onClose={() => modals.close(id)} />
  });
}

function CreateUserForm({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const form = useForm<CreateUserValues>({
    initialValues: { email: '', username: '', password: '', role: 'OPERATOR' },
    validate: zod4Resolver(createUserSchema)
  });
  const create = useMutation({
    mutationFn: (v: CreateUserValues) =>
      usersApi.create({ ...v, email: v.email.trim().toLowerCase(), username: v.username.trim() }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.users.all });
      onClose();
    },
    onError: e => form.setErrors(getFieldErrors(e)),
    meta: { successMessage: 'Пользователь создан' }
  });

  return (
    <form onSubmit={form.onSubmit(v => create.mutate(v))}>
      <Stack gap="sm">
        <TextInput label="Email" type="email" withAsterisk data-autofocus {...form.getInputProps('email')} />
        <TextInput label="Логин" withAsterisk {...form.getInputProps('username')} />
        <PasswordInput
          label="Временный пароль"
          description="Минимум 8 символов, буквы и цифры. Попросите сменить после входа"
          withAsterisk
          autoComplete="new-password"
          {...form.getInputProps('password')}
        />
        <div>
          <Text size="sm" fw={500} mb={4}>
            Роль
          </Text>
          <SegmentedControl
            fullWidth
            data={(Object.keys(ROLE) as UserRole[]).map(r => ({ value: r, label: ROLE[r].label }))}
            {...form.getInputProps('role')}
          />
        </div>
        <Group justify="flex-end" mt="sm">
          <Button variant="default" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" loading={create.isPending}>
            Создать
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
