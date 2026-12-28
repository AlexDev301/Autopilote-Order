import { useSessionStorage } from '@mantine/hooks';
import { GroupFilter, GroupsDialog, GroupBadge } from './MarketplaceGroups';
import { accountTitle, type MarketGroup } from './groups';
import {
  Alert,
  Badge,
  Button,
  Card,
  Divider,
  Drawer,
  Group,
  Loader,
  Modal,
  NumberInput,
  PasswordInput,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { modals } from '@mantine/modals';
import {
  IconFolders,
  IconTemplate,
  IconWallet,
  IconPlus,
  IconHistory,
  IconSettings,
  IconRefresh
} from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { useState } from 'react';
import { http } from '@/api/http';
import { PageHeader, QueryError } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { notify } from '@/lib/notify';
import { getErrorMessage } from '@/lib/errors';

type Choice = { value: string; label: string };
type Account = {
  id: number;
  revision: number;
  name: string;
  runnerId: number;
  groupId: number | null;
  siteKey: string | null;
  enabled: boolean;
  templateVersion: number;
  threshold: string | null;
  intervalMin: number;
  bonusEnabled: boolean;
  bonusNotifyEmpty: boolean;
  bonusGate: 'LOW' | 'EMPTY' | 'ALWAYS';
  bonusThreshold: string | null;
  bonusBalance: string | null;
  bonusAt: string | null;
  needsBonusStep: boolean;
  history: { value: number | null; bonus?: number | null; error: string | null; at: string }[];
  balance: string | null;
  balanceAt: string | null;
  checkedAt: string | null;
  nextAt: string;
  checking: boolean;
  error: string | null;
  level: 'OK' | 'LOW' | 'NEGATIVE';
};
type Data = { groups: MarketGroup[]; items: Account[]; runners: Choice[]; sites: (Choice & { active: boolean })[] };
const path = '/marketplaces';
const money = (v: string | number | null) =>
  v === null
    ? 'Нет данных'
    : Number(v).toLocaleString('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' грн';
const points = (v: string | number | null | undefined) =>
  v == null ? 'Нет данных' : Number(v).toLocaleString('uk-UA', { maximumFractionDigits: 2 }) + ' бал.';
const gates = [
  { value: 'LOW', label: 'Когда бонусы на пороге или ниже' },
  { value: 'EMPTY', label: 'Только когда бонусы закончились' },
  { value: 'ALWAYS', label: 'Всегда, независимо от бонусов' }
];
const siteLabel = (choices: Choice[], key: string | null) =>
  key ? (choices.find(o => o.value === key)?.label ?? 'Сайт удалён из CRM') : 'Без привязки к CRM';

function Editor({
  data,
  item,
  defaultGroup,
  close,
  refresh
}: {
  data: Data;
  item?: Account;
  defaultGroup: number | null;
  close: () => void;
  refresh: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const navigate = useNavigate();
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [added, setAdded] = useState<MarketGroup[]>([]);
  const available = [...data.groups, ...added.filter(g => !data.groups.some(other => other.id === g.id))];
  const cache = useQueryClient();
  const form = useForm({
    initialValues: {
      name: item?.name ?? '',
      groupId: (item ? item.groupId : defaultGroup)?.toString() ?? null,
      runnerId: item ? String(item.runnerId) : data.runners.length === 1 ? data.runners[0]?.value : null,
      siteKey: item?.siteKey ?? null,
      login: '',
      password: '',
      enabled: item?.enabled ?? true,
      bonusEnabled: item?.bonusEnabled ?? false,
      bonusNotifyEmpty: item?.bonusNotifyEmpty ?? true,
      bonusThreshold: item?.bonusThreshold == null ? '' : Number(item.bonusThreshold),
      bonusGate: item?.bonusGate ?? 'LOW',
      threshold: item?.threshold == null ? '' : Number(item.threshold),
      intervalMin: item?.intervalMin ?? 60
    }
  });
  const save = form.onSubmit(async v => {
    setBusy(true);
    setError('');
    try {
      const { login, password, ...rest } = v;
      const payload = {
        ...rest,
        groupId: v.groupId ? Number(v.groupId) : null,
        previousGroupId: item?.groupId,
        runnerId: Number(v.runnerId),
        bonusThreshold: v.bonusThreshold === '' ? null : Number(v.bonusThreshold),
        threshold: v.threshold === '' ? null : Number(v.threshold),
        revision: item?.revision,
        ...((login || password) && { login, password })
      };
      if (item) {
        await http.put(path + '/' + item.id, payload);
        cache.removeQueries({ queryKey: ['marketplace-template', item.id] });
      } else {
        const { data: created } = await http.post<Account>(path, payload);
        close();
        refresh();
        void navigate(path + '/' + created.id + '/template');
        return;
      }
      notify.success('Кабинет сохранён');
      refresh();
      close();
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  });
  const sites = data.sites
    .filter(s => s.active || s.value === item?.siteKey)
    .map(s => ({ value: s.value, label: s.label + (s.active ? '' : ' (отключён)') }));
  if (item?.siteKey && !sites.some(s => s.value === item.siteKey))
    sites.push({ value: item.siteKey, label: 'Сайт удалён из CRM' });
  const runners = [...data.runners];
  if (item && !runners.some(s => s.value === String(item.runnerId)))
    runners.push({ value: String(item.runnerId), label: 'Исполнитель недоступен' });
  const changedRunner = item && String(item.runnerId) !== form.values.runnerId;
  const required = !item || !!changedRunner || !!form.values.login || !!form.values.password;
  return (
    <Drawer
      opened
      onClose={() => {
        if (!busy) close();
      }}
      title={item ? 'Настройки кабинета' : 'Добавить кабинет'}
      position="right"
      size="lg"
    >
      <form onSubmit={save} autoComplete="off">
        <Stack gap="md">
          <TextInput
            label="Название кабинета"
            placeholder="Например, Основной магазин"
            required
            maxLength={100}
            {...form.getInputProps('name')}
          />
          <Group align="end" gap="xs" wrap="nowrap">
            <Select
              flex={1}
              miw={0}
              clearable
              searchable
              label="Группа"
              placeholder="Без группы"
              nothingFoundMessage="Создайте группу кнопкой справа"
              data={available.map(g => ({ value: String(g.id), label: g.name }))}
              {...form.getInputProps('groupId')}
            />
            <Button variant="default" onClick={() => setCreatingGroup(true)} leftSection={<IconPlus size={14} />}>
              Группа
            </Button>
          </Group>
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <Select
              label="Исполнитель"
              placeholder="Выберите ключ"
              required
              searchable
              data={runners}
              {...form.getInputProps('runnerId')}
            />
            <Select
              label="Сайт из SalesDrive"
              placeholder="Без привязки"
              clearable
              searchable
              data={sites}
              nothingFoundMessage="Обновите справочник в SalesDrive CRM → Сайты"
              {...form.getInputProps('siteKey')}
            />
          </SimpleGrid>
          {!data.runners.length && (
            <Alert color="orange">
              Для мониторинга нужен активный ключ исполнителя с правами на работу с заказами и доступ к кабинетам
              поставщиков.
            </Alert>
          )}
          <Switch label="Проверять баланс автоматически" {...form.getInputProps('enabled', { type: 'checkbox' })} />
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <NumberInput
              required
              label="Интервал, мин"
              min={1}
              max={10080}
              allowDecimal={false}
              {...form.getInputProps('intervalMin')}
            />
            <NumberInput
              label="Порог, грн"
              placeholder="Только при минусе"
              min={0}
              max={999999999999.99}
              decimalScale={2}
              decimalSeparator=","
              {...form.getInputProps('threshold')}
            />
          </SimpleGrid>
          <Text size="sm" c="dimmed">
            Бот предупредит, если остаток от нуля до указанного порога. Уведомления Telegram настраиваются в разделе
            «Мой кабинет».
          </Text>
          <Switch
            label="Учитывать бонусы"
            description="Показывать баллы отдельно и учитывать их при минусе на счёте"
            {...form.getInputProps('bonusEnabled', { type: 'checkbox' })}
          />
          {form.values.bonusEnabled && (
            <Card withBorder>
              <Stack gap="sm">
                <NumberInput
                  label="Порог бонусов, баллы"
                  placeholder="Только при нуле"
                  description="При достижении порога или ниже бот сообщит, что баллов мало. Пустое поле означает 0."
                  min={0}
                  max={999999999999.99}
                  decimalScale={2}
                  decimalSeparator=","
                  {...form.getInputProps('bonusThreshold')}
                />
                <Select
                  label="Когда сообщать о минусе на основном балансе"
                  allowDeselect={false}
                  data={gates}
                  {...form.getInputProps('bonusGate')}
                />
                <Switch
                  label="Отдельно сообщать, когда баллов не осталось"
                  {...form.getInputProps('bonusNotifyEmpty', { type: 'checkbox' })}
                />
                <Text size="xs" c="dimmed">
                  В шаблоне нужен второй шаг READ с ключом bonusBalance. В редакторе его можно добавить кнопкой
                  «Добавить шаг бонусов».
                </Text>
              </Stack>
            </Card>
          )}
          <Divider label="Доступ к маркетплейсу" labelPosition="left" />
          {item && (
            <Text c="dimmed" size="sm">
              Оставьте оба поля пустыми, чтобы сохранить доступ. При смене исполнителя введите данные заново. Замена
              данных очистит историю баланса.
            </Text>
          )}
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <TextInput label="Логин" autoComplete="off" required={required} {...form.getInputProps('login')} />
            <PasswordInput
              label="Пароль"
              autoComplete="new-password"
              required={required}
              {...form.getInputProps('password')}
            />
          </SimpleGrid>
          {!item && (
            <Text c="dimmed" size="sm">
              После создания откроется редактор шаблона. Проверки начнутся после его сохранения, если включено
              расписание.
            </Text>
          )}
          {error && <Alert color="red">{error}</Alert>}
          <Group justify="end">
            <Button variant="default" onClick={close} disabled={busy}>
              Отмена
            </Button>
            <Button type="submit" loading={busy}>
              {item ? 'Сохранить' : 'Создать и перейти к шаблону'}
            </Button>
          </Group>
        </Stack>
      </form>
      {creatingGroup && (
        <GroupsDialog
          data={data}
          refresh={refresh}
          onClose={() => setCreatingGroup(false)}
          onCreated={g => {
            setAdded(old => [...old, g]);
            form.setFieldValue('groupId', String(g.id));
          }}
        />
      )}
    </Drawer>
  );
}

export default function MarketplacesPage() {
  const query = useQuery({
    queryKey: ['marketplace-accounts'],
    queryFn: async () => (await http.get<Data>(path)).data,
    refetchInterval: 5000
  });
  const data = query.data;
  const [manage, setManage] = useState(false);
  const [filter, setFilter] = useSessionStorage<string>({ key: 'ao-marketplace-group', defaultValue: 'all' });
  const selected = data?.groups.find(g => String(g.id) === filter);
  const active = selected ? String(selected.id) : filter === 'none' && data?.groups.length ? 'none' : 'all';
  const visible = data?.items.filter(a => active === 'all' || a.groupId === (selected?.id ?? null)) ?? [];
  const [editor, setEditor] = useState<Account | 'new' | null>(null);
  const [historyId, setHistoryId] = useState<number | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const history = data?.items.find(a => a.id === historyId);
  const refresh = () => void query.refetch();
  async function action(a: Account, remove = false) {
    setBusy(a.id);
    try {
      if (remove) await http.delete(path + '/' + a.id, { params: { revision: a.revision } });
      else await http.post(path + '/' + a.id + '/check');
      notify.success(remove ? 'Кабинет удалён' : 'Проверка поставлена в очередь');
      refresh();
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy(null);
    }
  }
  const showBonus = history?.bonusEnabled || history?.history.some(h => h.bonus !== undefined);
  return (
    <>
      <PageHeader
        icon={IconWallet}
        title="Маркетплейсы"
        description="Баланс кабинетов и предупреждения в Telegram. Проверки идут параллельно с заказами."
        actions={
          <Group gap="xs">
            <Button
              variant="default"
              leftSection={<IconFolders size={16} />}
              disabled={!data}
              onClick={() => setManage(true)}
            >
              Группы
            </Button>
            <Button leftSection={<IconPlus size={16} />} disabled={!data} onClick={() => setEditor('new')}>
              Добавить кабинет
            </Button>
          </Group>
        }
      />
      {query.isLoading && <Loader />}
      {query.isError && <QueryError error={query.error} onRetry={refresh} />}
      {data && manage && <GroupsDialog data={data} refresh={refresh} onClose={() => setManage(false)} />}
      {data && data.groups.length > 0 && <GroupFilter data={data} active={active} onSelect={setFilter} />}
      {data && active !== 'all' && !visible.length && (
        <Card withBorder py="xl">
          <Stack align="center" gap="xs">
            <Title order={4}>{selected ? 'В группе пока нет кабинетов' : 'Все кабинеты распределены'}</Title>
            {selected && (
              <Text size="sm" c="dimmed" ta="center">
                Добавьте новый кабинет или выберите существующие в разделе «Группы».
              </Text>
            )}
            <Button variant="subtle" onClick={() => setFilter('all')}>
              Показать все кабинеты
            </Button>
          </Stack>
        </Card>
      )}
      {data && active === 'all' && !data.items.length && (
        <Card withBorder py="xl">
          <Stack align="center" gap="xs">
            <IconWallet size={32} />
            <Title order={4}>Подключите первый кабинет</Title>
            <Text c="dimmed" ta="center" size="sm">
              Задайте шаблон входа, интервал и порог предупреждения. Связь с сайтом из CRM необязательна.
            </Text>
          </Stack>
        </Card>
      )}
      <SimpleGrid cols={{ base: 1, lg: 2 }}>
        {data &&
          visible.map(a => {
            const group = data.groups.find(g => g.id === a.groupId);
            const runner = data.runners.find(r => r.value === String(a.runnerId));
            const due = Date.parse(a.nextAt) <= query.dataUpdatedAt;
            const negative = a.balance != null && Number(a.balance) < 0;
            const color = negative ? 'red' : a.level === 'LOW' ? 'orange' : undefined;
            const empty = a.bonusBalance != null && Number(a.bonusBalance) === 0;
            const low = a.bonusBalance != null && Number(a.bonusBalance) <= Number(a.bonusThreshold);
            const bonusColor = empty ? 'red' : low ? 'orange' : undefined;
            return (
              <Card key={a.id} withBorder>
                <Stack gap="sm">
                  <Group justify="space-between">
                    <Group gap="xs" miw={0}>
                      <Title order={4} style={{ overflowWrap: 'anywhere' }}>
                        {a.name}
                      </Title>
                      {group && <GroupBadge group={group} />}
                    </Group>
                    <Badge
                      color={
                        !a.enabled || !a.templateVersion
                          ? 'gray'
                          : !runner || a.error
                            ? 'red'
                            : a.checking || due
                              ? 'blue'
                              : 'teal'
                      }
                      variant="light"
                    >
                      {!a.templateVersion
                        ? 'Нет шаблона'
                        : !a.enabled
                          ? 'Отключён'
                          : !runner
                            ? 'Нет исполнителя'
                            : a.checking
                              ? 'Проверяем'
                              : due
                                ? 'В очереди'
                                : a.error
                                  ? 'Ошибка'
                                  : 'По расписанию'}
                    </Badge>
                  </Group>
                  <Text size="sm" c="dimmed">
                    {siteLabel(data.sites, a.siteKey)} · {runner?.label ?? 'Проверьте ключ исполнителя'}
                  </Text>
                  <Group align="baseline">
                    <Text fz={28} fw={700} c={color}>
                      {money(a.balance)}
                    </Text>
                    {color && (
                      <Badge variant="light" color={color}>
                        {negative ? 'Минус' : 'Низкий баланс'}
                      </Badge>
                    )}
                  </Group>
                  {a.balanceAt && (
                    <Text size="xs" c="dimmed">
                      Баланс на {formatDateTime(a.balanceAt)}
                    </Text>
                  )}
                  {a.bonusEnabled && (
                    <Stack gap={3}>
                      <Group gap="xs" align="baseline">
                        <Text size="sm" c="dimmed">
                          Бонусы
                        </Text>
                        <Text size="lg" fw={700} c={bonusColor}>
                          {points(a.bonusBalance)}
                        </Text>
                        {bonusColor && (
                          <Badge variant="light" color={bonusColor}>
                            {empty ? 'Закончились' : 'Мало баллов'}
                          </Badge>
                        )}
                      </Group>
                      {a.bonusAt && (
                        <Text size="xs" c="dimmed">
                          Бонусы на {formatDateTime(a.bonusAt)}
                        </Text>
                      )}
                      {a.needsBonusStep && (
                        <Text size="sm" c="orange">
                          Добавьте в шаблон шаг READ с ключом bonusBalance.
                        </Text>
                      )}
                      <Text size="sm">
                        Порог бонусов {points(a.bonusThreshold ?? 0)} ·{' '}
                        {a.bonusNotifyEmpty ? 'Оповещение при нуле включено' : 'Без отдельного оповещения при нуле'}
                      </Text>
                      <Text size="sm" c="dimmed">
                        {a.bonusGate === 'LOW'
                          ? 'Сообщать о минусе при остатке до ' + points(a.bonusThreshold ?? 0) + ' включительно'
                          : a.bonusGate === 'EMPTY'
                            ? 'Сообщать о минусе при нуле баллов'
                            : 'Сообщать о минусе независимо от баллов'}
                      </Text>
                    </Stack>
                  )}
                  {a.error && (
                    <Alert color="red" title={'Ошибка проверки · ' + formatDateTime(a.checkedAt)}>
                      {a.error}
                    </Alert>
                  )}
                  <Text size="sm">
                    {a.threshold == null
                      ? a.bonusEnabled
                        ? 'Основной баланс без порога'
                        : 'Предупреждать только при минусе'
                      : 'Порог ' + money(a.threshold)}{' '}
                    · Интервал {a.intervalMin} мин
                  </Text>
                  {a.enabled && !!a.templateVersion && (
                    <Text size="sm" c="dimmed">
                      {a.checking
                        ? 'Идёт проверка'
                        : due
                          ? 'Ожидаем исполнителя с ' + formatDateTime(a.nextAt)
                          : 'Следующая проверка ' + formatDateTime(a.nextAt)}
                    </Text>
                  )}
                  {!a.templateVersion && (
                    <Text size="sm" c="dimmed">
                      Для запуска сохраните шаблон проверки баланса.
                    </Text>
                  )}
                  <Divider mt="auto" />
                  <Group gap="xs">
                    <Button
                      component={Link}
                      to={path + '/' + a.id + '/template'}
                      size="xs"
                      variant={a.templateVersion ? 'default' : 'filled'}
                      leftSection={<IconTemplate size={15} />}
                    >
                      {a.templateVersion ? 'Шаблон · v' + a.templateVersion : 'Создать шаблон'}
                    </Button>
                    <Button
                      size="xs"
                      variant="light"
                      leftSection={<IconRefresh size={15} />}
                      disabled={!a.templateVersion || !runner || !a.enabled || a.checking || busy !== null}
                      onClick={() => void action(a)}
                    >
                      Проверить
                    </Button>
                    <Button
                      size="xs"
                      variant="default"
                      leftSection={<IconHistory size={15} />}
                      onClick={() => setHistoryId(a.id)}
                    >
                      История
                    </Button>
                    <Button
                      size="xs"
                      variant="default"
                      leftSection={<IconSettings size={15} />}
                      onClick={() => setEditor(a)}
                    >
                      Настроить
                    </Button>
                    <Button
                      size="xs"
                      color="red"
                      variant="subtle"
                      disabled={busy !== null}
                      onClick={() =>
                        modals.openConfirmModal({
                          title: 'Удалить кабинет «' + accountTitle(data, a) + '»?',
                          children: (
                            <Text size="sm">
                              Удалятся данные входа, шаблон и история проверок. Справочник CRM сохранится.
                            </Text>
                          ),
                          labels: { confirm: 'Удалить', cancel: 'Отмена' },
                          confirmProps: { color: 'red' },
                          onConfirm: () => void action(a, true)
                        })
                      }
                    >
                      Удалить
                    </Button>
                  </Group>
                </Stack>
              </Card>
            );
          })}
      </SimpleGrid>
      {editor && data && (
        <Editor
          item={editor === 'new' ? undefined : editor}
          defaultGroup={selected?.id ?? null}
          data={data}
          close={() => setEditor(null)}
          refresh={refresh}
        />
      )}
      {history && (
        <Modal opened onClose={() => setHistoryId(null)} title={'История · ' + accountTitle(data, history)} size="lg">
          {!history.history.length ? (
            <Text c="dimmed">Проверок ещё не было</Text>
          ) : (
            <Table>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Последние 100 проверок</Table.Th>
                  <Table.Th>Баланс</Table.Th>
                  {showBonus && <Table.Th>Бонусы</Table.Th>}
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {history.history.map(h => (
                  <Table.Tr key={h.at}>
                    <Table.Td>{formatDateTime(h.at)}</Table.Td>
                    <Table.Td c={Number(h.value) < 0 ? 'red' : undefined}>
                      {money(h.value)}
                      {h.error && (
                        <Text size="xs" c="red">
                          {h.error}
                        </Text>
                      )}
                    </Table.Td>
                    {showBonus && <Table.Td>{h.bonus === undefined ? '-' : points(h.bonus)}</Table.Td>}
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}
        </Modal>
      )}
    </>
  );
}
