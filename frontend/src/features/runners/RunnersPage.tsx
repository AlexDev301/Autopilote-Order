import {
  Alert,
  Badge,
  Button,
  Card,
  Code,
  CopyButton,
  Group,
  Menu,
  Modal,
  PasswordInput,
  Stack,
  Table,
  Text,
  TextInput
} from '@mantine/core';
import { modals } from '@mantine/modals';
import { IconDots, IconPlus, IconServer, IconShieldCheck } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { http } from '@/api/http';
import { qk } from '@/api/query-keys';
import type { ApiKey, ApiKeyWithSecret } from '@/api/types';
import { PageHeader, QueryError } from '@/components/ui';
import { formatRelative } from '@/lib/format';
import { notify } from '@/lib/notify';
import { getErrorMessage } from '@/lib/errors';

type Runner = ApiKey & {
  username: string;
  lockedUntil: string | null;
  twoFactor: boolean;
  sessions: number;
  lastLogin: string | null;
};
const actions = {
  unlock: ['Разблокировать вход', 'Счётчик неудачных попыток будет сброшен. Пароль и двухфакторная защита сохранятся.'],
  pause: [
    'Приостановить доступ',
    'Сервер перестанет получать задания. Панель закроется, активное оформление может прерваться. Проверьте его у поставщика.'
  ],
  resume: ['Вернуть доступ', 'Ключ снова будет активен. Войдите в панель исполнителя заново и запустите обработку.'],
  revoke: [
    'Отозвать доступ',
    'Ключ сервера перестанет работать навсегда. Для повторного подключения потребуется новый исполнитель. Проверьте активные заказы у поставщика.'
  ],
  logout: [
    'Завершить все сеансы',
    'Все пользователи выйдут из панели этого исполнителя. Фоновая обработка продолжится.'
  ],
  'reset-2fa': [
    'Сбросить 2FA',
    'Все сеансы завершатся. Вход будет возможен по логину и паролю до повторной настройки 2FA. Используйте при утрате телефона.'
  ]
};
export default function RunnersPage() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ['runners'],
    queryFn: async () => (await http.get<Runner[]>('/runners')).data,
    refetchInterval: 15000
  });
  const [form, setForm] = useState<Runner | 'new' | null>(null);
  const [editingLogin, setEditingLogin] = useState(false);
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revoked, setRevoked] = useState(false);
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['runners'] });
    void client.invalidateQueries({ queryKey: qk.apiKeys.all });
  };
  const open = (target: Runner | 'new', loginOnly = false) => {
    setEditingLogin(loginOnly);
    setError('');
    setForm(target);
  };
  const confirm = (item: Runner, action: keyof typeof actions) =>
    modals.openConfirmModal({
      title: actions[action][0] + ' · ' + item.name,
      children: <Text size="sm">{actions[action][1]}</Text>,
      labels: { confirm: actions[action][0], cancel: 'Отмена' },
      confirmProps: { color: action === 'resume' ? 'teal' : 'red' },
      onConfirm: async () => {
        try {
          await http.post('/runners/' + item.id + '/manage', { action });
          refresh();
          notify.success('Доступ обновлён');
        } catch (e) {
          notify.error(e);
        }
      }
    });
  const rows = query.data?.filter(x => revoked || !x.revokedAt) ?? [];
  return (
    <>
      <PageHeader
        title="Исполнители"
        icon={IconServer}
        description="У каждого сервера свой ключ для заданий, логин, пароль панели и двухфакторная защита."
        actions={
          <Button leftSection={<IconPlus size={16} />} onClick={() => open('new')}>
            Добавить исполнителя
          </Button>
        }
      />
      <Group justify="space-between" mb="sm">
        <Text size="sm" c="dimmed">
          Сеансы показывают входы в панель. Последний запрос включает фоновую работу.
        </Text>
        <Button variant="subtle" size="xs" onClick={() => setRevoked(!revoked)}>
          {revoked ? 'Скрыть отозванные' : 'Показать отозванные'}
        </Button>
      </Group>
      {query.isError ? (
        <QueryError error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <Card p={0}>
          <Table.ScrollContainer minWidth={790}>
            <Table verticalSpacing="md" horizontalSpacing="md" highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  {['Сервер', 'Доступ', '2FA', 'Сеансы', 'Последний вход', 'Последний запрос', ''].map(x => (
                    <Table.Th key={x}>{x}</Table.Th>
                  ))}
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {rows.map(x => {
                  const expired = x.expiresAt && Date.parse(x.expiresAt) <= query.dataUpdatedAt;
                  const active = x.isActive && !x.revokedAt && !expired;
                  return (
                    <Table.Tr key={x.id}>
                      <Table.Td>
                        <Text fw={600} size="sm">
                          {x.name}
                        </Text>
                        <Text size="xs" style={{ overflowWrap: 'anywhere' }}>
                          Логин{' '}
                          <Text span inherit ff="monospace">
                            {x.username}
                          </Text>
                        </Text>
                        <Text ff="monospace" c="dimmed" size="xs">
                          {x.prefix}…
                        </Text>
                      </Table.Td>
                      <Table.Td>
                        <Badge color={active ? 'teal' : x.revokedAt ? 'gray' : 'orange'}>
                          {x.revokedAt ? 'Отозван' : expired ? 'Истёк' : active ? 'Активен' : 'Пауза'}
                        </Badge>
                        {active && x.lockedUntil && (
                          <Text size="xs" c="red">
                            Вход закрыт до {new Date(x.lockedUntil).toLocaleTimeString()}
                          </Text>
                        )}
                      </Table.Td>
                      <Table.Td>
                        <Badge variant="light" color={x.twoFactor ? 'teal' : 'gray'}>
                          {x.twoFactor ? 'Вкл.' : 'Выкл.'}
                        </Badge>
                      </Table.Td>
                      <Table.Td>{x.sessions}</Table.Td>
                      <Table.Td>{x.lastLogin ? formatRelative(x.lastLogin) : 'Не входили'}</Table.Td>
                      <Table.Td>
                        {x.lastUsedAt ? formatRelative(x.lastUsedAt) : 'Нет запросов'}
                        <Text size="xs" c="dimmed">
                          {x.lastUsedIp}
                        </Text>
                      </Table.Td>
                      <Table.Td>
                        {!x.revokedAt && (
                          <Group gap="xs" wrap="nowrap">
                            {!expired && (
                              <Button
                                size="xs"
                                variant="light"
                                color={active ? 'orange' : 'teal'}
                                onClick={() => confirm(x, active ? 'pause' : 'resume')}
                              >
                                {active ? 'Пауза' : 'Включить'}
                              </Button>
                            )}
                            <Menu position="bottom-end">
                              <Menu.Target>
                                <Button size="xs" variant="subtle" color="gray" aria-label={'Управление ' + x.name}>
                                  <IconDots size={18} />
                                </Button>
                              </Menu.Target>
                              <Menu.Dropdown>
                                {x.lockedUntil && (
                                  <Menu.Item onClick={() => confirm(x, 'unlock')}>Разблокировать вход</Menu.Item>
                                )}
                                <Menu.Item onClick={() => open(x, true)}>Сменить логин</Menu.Item>
                                <Menu.Item onClick={() => open(x)}>Сменить пароль</Menu.Item>
                                <Menu.Item onClick={() => confirm(x, 'logout')}>Завершить все сеансы</Menu.Item>
                                <Menu.Item disabled={!x.twoFactor} onClick={() => confirm(x, 'reset-2fa')}>
                                  Сбросить 2FA
                                </Menu.Item>
                                <Menu.Divider />
                                <Menu.Item color="red" onClick={() => confirm(x, 'revoke')}>
                                  Отозвать доступ
                                </Menu.Item>
                              </Menu.Dropdown>
                            </Menu>
                          </Group>
                        )}
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          {!rows.length && (
            <Text c="dimmed" ta="center" p="xl">
              {query.isLoading ? 'Загрузка…' : 'Добавьте исполнителя, чтобы подключить сервер'}
            </Text>
          )}
        </Card>
      )}
      <Alert mt="lg" icon={<IconShieldCheck size={18} />} color="gray" title="Как подключить сервер">
        Добавьте исполнителя, скопируйте ключ в .env и запустите контейнер. Войдите с указанными здесь логином и
        паролем. Откройте «Безопасность» в панели исполнителя и подключите 2FA. Для временного отключения используйте
        «Пауза».
      </Alert>
      <Modal
        opened={!!form}
        onClose={() => {
          if (!busy) setForm(null);
        }}
        title={
          form === 'new' ? 'Новый исполнитель' : (editingLogin ? 'Смена логина · ' : 'Смена пароля · ') + form?.name
        }
      >
        {form && (
          <form
            onSubmit={async e => {
              e.preventDefault();
              if (busy) return;
              const data = new FormData(e.currentTarget);
              const password = String(data.get('password') ?? '');
              const username = String(data.get('username') ?? '').trim();
              if ((editingLogin || form === 'new') && !/^[a-zA-Z0-9._@-]{3,64}$/.test(username))
                return setError('Для логина используйте от 3 до 64 символов, латиницу, цифры и знаки . _ @ -');
              if (!editingLogin) {
                if (password.trim().length < 12 || new TextEncoder().encode(password).length > 72)
                  return setError('Нужно от 12 символов и до 72 байт UTF-8');
                if (password !== data.get('repeat')) return setError('Пароли не совпадают');
              }
              setBusy(true);
              setError('');
              try {
                if (form === 'new') {
                  const created = await http.post<ApiKeyWithSecret>('/runners', {
                    name: data.get('name'),
                    username,
                    password
                  });
                  setSecret(created.data.key);
                } else if (editingLogin) {
                  await http.post('/runners/' + form.id + '/manage', { action: 'username', username });
                  notify.success('Логин изменён. Все сеансы панели завершены');
                } else {
                  await http.post('/runners/' + form.id + '/manage', { action: 'password', password });
                  notify.success('Пароль изменён. Все сеансы панели завершены');
                }
                setForm(null);
                refresh();
              } catch (err) {
                setError(getErrorMessage(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            <Stack>
              {form === 'new' ? (
                <TextInput
                  label="Название сервера"
                  placeholder="Сервер 01"
                  name="name"
                  minLength={3}
                  maxLength={64}
                  required
                />
              ) : (
                <Text size="sm">Все сеансы панели завершатся. Ключ и настройки 2FA сохранятся.</Text>
              )}
              {(form === 'new' || editingLogin) && (
                <TextInput
                  name="username"
                  label="Логин исполнителя"
                  description="От 3 до 64 символов с учётом регистра. Допустимы латинские буквы, цифры, точка, дефис, @ и _."
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  defaultValue={form === 'new' ? '' : form.username}
                  minLength={3}
                  maxLength={64}
                  required
                />
              )}
              {!editingLogin && (
                <>
                  <PasswordInput
                    name="password"
                    label="Пароль панели исполнителя"
                    description="От 12 символов. Используйте уникальный пароль."
                    required
                    autoComplete="new-password"
                  />
                  <PasswordInput name="repeat" label="Повторите пароль" required autoComplete="new-password" />
                </>
              )}
              {error && <Alert color="red">{error}</Alert>}
              <Button type="submit" loading={busy}>
                {form === 'new' ? 'Создать и получить ключ' : editingLogin ? 'Сменить логин' : 'Сменить пароль'}
              </Button>
            </Stack>
          </form>
        )}
      </Modal>
      <Modal
        opened={!!secret}
        title="Подключение исполнителя"
        closeOnClickOutside={false}
        onClose={() => setSecret('')}
        size="lg"
      >
        {secret && (
          <Stack>
            <Alert color="orange">
              Скопируйте ключ сейчас. После закрытия его можно будет только перевыпустить в разделе «API-ключи».
            </Alert>
            <Text size="sm">Сохраните в .env на сервере исполнителя. Проверьте адрес основного API.</Text>
            <Code block style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
              {'RUNNER_AUTH=backend\nAPI_BASE=' +
                new URL(http.defaults.baseURL || '/api', location.origin).href +
                '\nAPI_KEY=' +
                secret}
            </Code>
            <CopyButton
              value={
                'RUNNER_AUTH=backend\nAPI_BASE=' +
                new URL(http.defaults.baseURL || '/api', location.origin).href +
                '\nAPI_KEY=' +
                secret
              }
            >
              {({ copied, copy }) => <Button onClick={copy}>{copied ? 'Скопировано' : 'Копировать настройки'}</Button>}
            </CopyButton>
          </Stack>
        )}
      </Modal>
    </>
  );
}
