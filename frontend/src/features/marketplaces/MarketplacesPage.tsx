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
  Textarea,
  TextInput,
  Title
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { modals } from '@mantine/modals';
import { IconWallet, IconPlus, IconHistory, IconSettings, IconRefresh } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { http } from '@/api/http';
import { PageHeader, QueryError } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { notify } from '@/lib/notify';
import { getErrorMessage } from '@/lib/errors';

const empty = {
  loginUrl: '',
  openSelector: '',
  loginSelector: '',
  nextSelector: '',
  passwordSelector: '',
  submitSelector: '',
  successSelector: '',
  balanceUrl: '',
  waitMs: 3000,
  dismissSelector: '',
  clicks: [] as string[],
  balanceSelector: ''
};
type Choice = { value: string; label: string };
type Account = {
  id: number;
  revision: number;
  name: string;
  runnerId: number;
  siteKey: string | null;
  enabled: boolean;
  template: typeof empty;
  threshold: string | null;
  intervalMin: number;
  history: { value: number | null; error: string | null; at: string }[];
  balance: string | null;
  balanceAt: string | null;
  checkedAt: string | null;
  nextAt: string;
  checking: boolean;
  error: string | null;
  level: 'OK' | 'LOW' | 'NEGATIVE';
};
type Data = { items: Account[]; runners: Choice[]; sites: (Choice & { active: boolean })[] };
const path = '/marketplaces';
const money = (v: string | number | null) =>
  v === null
    ? 'Нет данных'
    : Number(v).toLocaleString('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' грн';
const siteLabel = (choices: Choice[], key: string | null) =>
  key ? (choices.find(o => o.value === key)?.label ?? 'Сайт удалён из CRM') : 'Без привязки к CRM';

function Editor({
  data,
  item,
  close,
  refresh
}: {
  data: Data;
  item?: Account;
  close: () => void;
  refresh: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const template = item?.template ?? empty;
  const form = useForm({
    initialValues: {
      name: item?.name ?? '',
      runnerId: item ? String(item.runnerId) : data.runners.length === 1 ? data.runners[0]?.value : null,
      siteKey: item?.siteKey ?? null,
      login: '',
      password: '',
      enabled: item?.enabled ?? true,
      threshold: item?.threshold == null ? '' : Number(item.threshold),
      intervalMin: item?.intervalMin ?? 60,
      template: { ...template, clicks: template.clicks.join('\n') }
    }
  });
  const save = form.onSubmit(async v => {
    setBusy(true);
    setError('');
    try {
      const { login, password, ...rest } = v;
      const payload = {
        ...rest,
        runnerId: Number(v.runnerId),
        threshold: v.threshold === '' ? null : Number(v.threshold),
        revision: item?.revision,
        ...((login || password) && { login, password }),
        template: {
          ...v.template,
          clicks: v.template.clicks
            .split('\n')
            .map(x => x.trim())
            .filter(Boolean)
        }
      };
      if (item) await http.put(path + '/' + item.id, payload);
      else await http.post(path, payload);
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
  const field = (key: keyof typeof empty, label: string, placeholder: string, optional = false) => (
    <TextInput
      label={label}
      placeholder={placeholder}
      required={!optional}
      maxLength={512}
      {...form.getInputProps('template.' + key)}
    />
  );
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
            placeholder="Например, Prom · основной магазин"
            required
            maxLength={100}
            {...form.getInputProps('name')}
          />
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
            Бот предупредит, когда сумма опустится до порога или ниже. При переходе в минус придёт отдельное сообщение.
            Настройте Telegram в разделе «Мой кабинет».
          </Text>
          <Divider label="Доступ к маркетплейсу" labelPosition="left" />
          {item && (
            <Text c="dimmed" size="sm">
              Оставьте оба поля пустыми, чтобы сохранить доступ. При смене домена или исполнителя введите данные заново.
              Замена данных очистит историю баланса.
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
          <Divider label="Шаблон проверки" labelPosition="left" />
          {data.items.some(a => a.id !== item?.id) && (
            <Select
              label="Скопировать шаблон другого кабинета"
              placeholder="Только адреса и шаги"
              data={data.items.filter(a => a.id !== item?.id).map(a => ({ value: String(a.id), label: a.name }))}
              onChange={id => {
                const t = data.items.find(a => String(a.id) === id)?.template;
                if (t) form.setFieldValue('template', { ...t, clicks: t.clicks.join('\n') });
              }}
            />
          )}
          <Text size="sm" c="dimmed">
            Укажите HTTPS-адреса и селекторы Playwright. Используйте только официальные страницы. Логин и пароль
            подставит исполнитель.
          </Text>
          <Title order={5}>1. Вход</Title>
          <TextInput
            type="url"
            required
            label="Страница входа"
            placeholder="https://shop.example.org/login"
            {...form.getInputProps('template.loginUrl')}
          />
          {field('openSelector', 'Открыть форму входа', 'Кнопка, если форма скрыта', true)}
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            {field('loginSelector', 'Поле логина', 'input[name="email"]')}
            {field('nextSelector', 'Кнопка после логина', 'Если вход в два шага', true)}
            {field('passwordSelector', 'Поле пароля', 'input[type="password"]')}
            {field('submitSelector', 'Кнопка входа', 'button[type="submit"]')}
          </SimpleGrid>
          {field('successSelector', 'Признак успешного входа', 'Элемент, который виден только после входа')}
          <Title order={5}>2. Чтение суммы</Title>
          <TextInput
            type="url"
            required
            label="Страница баланса"
            placeholder="https://shop.example.org/finances"
            {...form.getInputProps('template.balanceUrl')}
          />
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <NumberInput
              required
              label="Пауза после открытия, мс"
              min={0}
              max={30000}
              allowDecimal={false}
              {...form.getInputProps('template.waitMs')}
            />
            {field('dismissSelector', 'Закрыть всплывающее окно', 'Кнопка, если окно появилось', true)}
          </SimpleGrid>
          <Textarea
            autosize
            minRows={2}
            label="Дополнительные нажатия"
            placeholder="До 8 селекторов, каждый с новой строки"
            {...form.getInputProps('template.clicks')}
          />
          {field('balanceSelector', 'Селектор суммы', '.balance__amount')}
          <Text size="sm" c="dimmed">
            Выберите один элемент с суммой в гривнах, включая знак минуса. Сумма на холде должна находиться за его
            пределами.
          </Text>
          {error && <Alert color="red">{error}</Alert>}
          <Group justify="end">
            <Button variant="default" onClick={close} disabled={busy}>
              Отмена
            </Button>
            <Button type="submit" loading={busy}>
              Сохранить
            </Button>
          </Group>
        </Stack>
      </form>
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
  return (
    <>
      <PageHeader
        icon={IconWallet}
        title="Маркетплейсы"
        description="Баланс кабинетов и предупреждения в Telegram. Проверки идут параллельно с заказами."
        actions={
          <Button leftSection={<IconPlus size={16} />} disabled={!data} onClick={() => setEditor('new')}>
            Добавить кабинет
          </Button>
        }
      />
      {query.isLoading && <Loader />}
      {query.isError && <QueryError error={query.error} onRetry={refresh} />}
      {data && !data.items.length && (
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
        {data?.items.map(a => {
          const runner = data.runners.find(r => r.value === String(a.runnerId));
          const due = Date.parse(a.nextAt) <= query.dataUpdatedAt;
          const color = a.level === 'NEGATIVE' ? 'red' : a.level === 'LOW' ? 'orange' : undefined;
          return (
            <Card key={a.id} withBorder>
              <Stack gap="sm">
                <Group justify="space-between">
                  <Title order={4} style={{ overflowWrap: 'anywhere' }}>
                    {a.name}
                  </Title>
                  <Badge
                    color={!a.enabled ? 'gray' : !runner || a.error ? 'red' : a.checking || due ? 'blue' : 'teal'}
                    variant="light"
                  >
                    {!a.enabled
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
                      {a.level === 'NEGATIVE' ? 'Минус' : 'Низкий баланс'}
                    </Badge>
                  )}
                </Group>
                {a.balanceAt && (
                  <Text size="xs" c="dimmed">
                    Баланс на {formatDateTime(a.balanceAt)}
                  </Text>
                )}
                {a.error && (
                  <Alert color="red" title={'Ошибка проверки · ' + formatDateTime(a.checkedAt)}>
                    {a.error}
                  </Alert>
                )}
                <Text size="sm">
                  {a.threshold == null ? 'Предупреждать только при минусе' : 'Порог ' + money(a.threshold)} · Интервал{' '}
                  {a.intervalMin} мин
                </Text>
                {a.enabled && (
                  <Text size="sm" c="dimmed">
                    {a.checking
                      ? 'Идёт проверка'
                      : due
                        ? 'Ожидаем исполнителя с ' + formatDateTime(a.nextAt)
                        : 'Следующая проверка ' + formatDateTime(a.nextAt)}
                  </Text>
                )}
                <Divider mt="auto" />
                <Group gap="xs">
                  <Button
                    size="xs"
                    variant="light"
                    leftSection={<IconRefresh size={15} />}
                    disabled={!runner || !a.enabled || a.checking || busy !== null}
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
                        title: 'Удалить кабинет «' + a.name + '»?',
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
          data={data}
          close={() => setEditor(null)}
          refresh={refresh}
        />
      )}
      {history && (
        <Modal opened onClose={() => setHistoryId(null)} title={'История · ' + history.name} size="lg">
          {!history.history.length ? (
            <Text c="dimmed">Проверок ещё не было</Text>
          ) : (
            <Table>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Последние 100 проверок</Table.Th>
                  <Table.Th>Результат</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {history.history.map(h => (
                  <Table.Tr key={h.at}>
                    <Table.Td>{formatDateTime(h.at)}</Table.Td>
                    <Table.Td c={h.error || Number(h.value) < 0 ? 'red' : undefined}>
                      {h.error ?? money(h.value)}
                    </Table.Td>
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
