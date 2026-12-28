import { accountTitle, type MarketGroup } from './groups';
import {
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Code,
  Group,
  Loader,
  PasswordInput,
  Select,
  SimpleGrid,
  Stack,
  Tabs,
  Text,
  TextInput
} from '@mantine/core';
import { modals } from '@mantine/modals';
import {
  IconArrowLeft,
  IconBook2,
  IconCode,
  IconEye,
  IconHistory,
  IconTarget,
  IconTemplate,
  IconRefresh
} from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { http } from '@/api/http';
import { qk } from '@/api/query-keys';
import { templatesApi } from '@/api/services';
import type { SaveTemplateDto, TemplatesMeta, TemplateStep } from '@/api/types';
import { CopyJsonButton, PageHeader, QueryError } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { notify } from '@/lib/notify';
import { TemplateEditor } from '../suppliers/template/TemplateEditor';
import { TemplateOverview } from '../suppliers/template/TemplateOverview';
import { TemplateReference } from '../suppliers/template/TemplateReference';
import { SelectorTester } from '../suppliers/template/tools/SelectorTester';
import { useHtmlFragments } from '../suppliers/template/tools/use-fragments';

const step = (
  name: string,
  action: TemplateStep['action'],
  selector: string,
  extra: Partial<TemplateStep> = {}
): TemplateStep => ({
  name,
  action,
  selector,
  selectorType: 'CSS',
  condition: 'ALWAYS',
  required: true,
  timeoutMs: 12000,
  waitAfterMs: 0,
  ...extra
});
const basic: SaveTemplateDto = {
  name: 'Проверка баланса',
  forms: [
    {
      name: 'Вход',
      pageType: 'LOGIN',
      condition: 'ALWAYS',
      urlPattern: '',
      steps: [
        step('Логин', 'FILL', 'input[name="email"]', { valueSource: 'credentials.login' }),
        step('Пароль', 'FILL', 'input[type="password"]', { valueSource: 'credentials.password' }),
        step('Войти', 'CLICK', 'button[type="submit"]'),
        step('Дождаться входа', 'WAIT_FOR', '[data-testid="account-menu"]')
      ]
    },
    {
      name: 'Баланс',
      pageType: 'OTHER',
      condition: 'ALWAYS',
      urlPattern: '',
      steps: [
        step('Доступный баланс', 'READ', '[data-testid="balance"]', {
          fieldKey: 'balance',
          attempts: 2,
          retryDelayMs: 1000,
          waitBeforeMs: 1000
        })
      ]
    }
  ],
  popups: [
    {
      name: 'Закрыть баннер',
      selectorType: 'CSS',
      selector: '.promo-dialog',
      closeSelector: '.promo-dialog .close',
      pageTypes: ['OTHER'],
      appearTimeoutMs: 3000,
      waitAfterMs: 300
    }
  ]
};
const bonusStep = step('Бонусные баллы', 'READ', '[data-testid="bonus-balance"]', {
  fieldKey: 'bonusBalance',
  required: false,
  attempts: 2,
  retryDelayMs: 1000
});
function addBonus(dto: SaveTemplateDto) {
  const copy = structuredClone(dto);
  let inserted = false;
  function insert(steps: TemplateStep[]) {
    for (const [index, s] of steps.entries()) {
      if (s.action === 'READ' && (s.fieldKey === 'balance' || s.options?.var === 'balance')) {
        steps.splice(index + 1, 0, bonusStep);
        inserted = true;
        return;
      }
      if (s.steps) insert(s.steps);
      if (inserted) return;
    }
  }
  for (const f of copy.forms) {
    insert(f.steps);
    if (inserted) break;
  }
  return inserted ? copy : null;
}
const bonusStarter = addBonus(basic)!;
type Version = { version: number; at: string | null; dto: SaveTemplateDto };
type Detail = {
  id: number;
  name: string;
  revision: number;
  enabled: boolean;
  bonusEnabled: boolean;
  versions: Version[];
};
type Source = { groupId: number | null; id: number; name: string; templateVersion: number };
const path = (id: number) => '/marketplaces/' + id + '/template';
const key = (id: number) => ['marketplace-template', id];
const load = async (id: number) => (await http.get<Detail>(path(id))).data;
const parse = (text: string | null, initial: SaveTemplateDto) => {
  try {
    return text === null ? initial : (JSON.parse(text) as SaveTemplateDto);
  } catch {
    return null;
  }
};
function domains(dto: SaveTemplateDto | null) {
  try {
    return [
      ...new Set(
        dto?.forms
          .filter(f => f.urlPattern)
          .map(f => (f.pageType === 'LOGIN' ? 'login:' : 'page:') + new URL(f.urlPattern!).origin)
      )
    ]
      .sort()
      .join('|');
  } catch {
    return null;
  }
}
function reference(meta: TemplatesMeta): TemplatesMeta {
  return {
    ...meta,
    screenshots: meta.screenshots?.filter(s => s.key === 'NONE'),
    phoneFormats: [],
    pageTypes: meta.pageTypes
      .filter(p => ['LOGIN', 'OTHER'].includes(p.key))
      .map(p => ({ ...p, label: p.key === 'OTHER' ? 'Страница кабинета' : 'Вход в кабинет' })),
    conditions: meta.conditions.filter(c => c.key === 'ALWAYS'),
    actions: meta.actions.filter(a => !['UPLOAD', 'VERIFY_CART', 'FOR_EACH_ITEM'].includes(a.key)),
    valueSources: meta.valueSources
      .filter(v => v.key === 'credentials.login' || v.key === 'credentials.password')
      .map(v => ({ ...v, label: v.key === 'credentials.login' ? 'Логин маркетплейса' : 'Пароль маркетплейса' }))
  };
}
export default function MarketplaceTemplatePage() {
  const id = Number(useParams().id);
  const query = useQuery({
    queryKey: key(id),
    queryFn: () => load(id),
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false
  });
  if (query.isError) return <QueryError error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return <Loader />;
  return <Workspace key={id} data={query.data} />;
}
function Workspace({ data }: { data: Detail }) {
  const { id, name, revision, versions, enabled } = data;
  const starter = data.bonusEnabled ? bonusStarter : basic;
  const current = versions[0];
  const client = useQueryClient();
  const [tab, setTab] = useState<string | null>(current ? 'overview' : 'editor');
  const [draft, setDraft] = useState<string | null>(null);
  const [seq, setSeq] = useState(0);
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const fragments = useHtmlFragments('market-' + id);
  const [active, setActive] = useState(fragments.fragments[0]!.id);
  const meta = useQuery({ queryKey: qk.templatesMeta, queryFn: templatesApi.meta, staleTime: Infinity });
  const options = useQuery({
    queryKey: ['marketplace-accounts'],
    queryFn: async () => (await http.get<{ items: Source[]; groups: MarketGroup[] }>('/marketplaces')).data
  });
  const account = options.data?.items.find(a => a.id === id);
  const sources = options.data?.items.filter(a => a.id !== id && a.templateVersion) ?? [];
  const draftValue = parse(draft, current?.dto ?? starter);
  const addBonusStep = () => {
    try {
      if (!draftValue) throw new Error();
      const next = addBonus(draftValue);
      if (!next) throw new Error();
      setDraft(JSON.stringify(next, null, 2));
      setSeq(n => n + 1);
      notify.success('Шаг добавлен после чтения баланса. Замените пример селектора на свой.');
    } catch {
      notify.error('Проверьте JSON и наличие шага READ для balance.');
    }
  };
  const changed = !!current && !!draftValue && domains(current.dto) !== domains(draftValue);
  const edit = (dto: SaveTemplateDto) => {
    const apply = () => {
      setDraft(JSON.stringify(dto, null, 2));
      setSeq(n => n + 1);
      setTab('editor');
      setLogin('');
      setPassword('');
    };
    if (!draft) apply();
    else
      modals.openConfirmModal({
        title: 'Заменить несохранённый текст?',
        children: <Text size="sm">Сохранённая версия продолжит действовать до сохранения правок.</Text>,
        labels: { confirm: 'Заменить', cancel: 'Отмена' },
        onConfirm: apply
      });
  };
  async function save(template: SaveTemplateDto) {
    const result = (await http.put<Detail>(path(id), { template, revision, ...(changed && { login, password }) })).data;
    setDraft(null);
    setLogin('');
    setPassword('');
    setTab('overview');
    client.setQueryData(key(id), result);
    void client.invalidateQueries({ queryKey: ['marketplace-accounts'] });
  }
  async function check() {
    setBusy(true);
    try {
      await http.post('/marketplaces/' + id + '/check');
      notify.success('Проверка сохранённой версии поставлена в очередь. Результат появится в карточке кабинета.');
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Anchor component={Link} to="/marketplaces" c="dimmed" size="sm" mb="sm" display="inline-block">
        <Group gap={4}>
          <IconArrowLeft size={14} />
          Маркетплейсы
        </Group>
      </Anchor>
      <PageHeader
        title={'Шаблон · ' + (account ? accountTitle(options.data, account) : name)}
        icon={IconTemplate}
        description="Вход в кабинет, обработка всплывающих окон и чтение баланса"
        actions={
          current && (
            <Button
              disabled={!enabled || !!draft}
              loading={busy}
              onClick={() => void check()}
              leftSection={<IconRefresh size={16} />}
            >
              Проверить баланс
            </Button>
          )
        }
      />
      <Card>
        <Stack gap="md">
          <Group>
            <Text fw={600}>Проверка баланса</Text>
            <Badge variant="light" color={current ? 'teal' : 'gray'}>
              {current ? 'Версия ' + current.version : 'Нет шаблона'}
            </Badge>
            {!enabled && <Badge color="gray">Мониторинг выключен</Badge>}
            {draft && <Badge color="orange">Есть правки</Badge>}
          </Group>
          <Tabs value={tab} onChange={setTab} keepMounted={false}>
            <Tabs.List mb="md">
              <Tabs.Tab value="overview" disabled={!current} leftSection={<IconEye size={16} />}>
                Обзор
              </Tabs.Tab>
              <Tabs.Tab value="editor" leftSection={<IconCode size={16} />}>
                Редактор
              </Tabs.Tab>
              <Tabs.Tab value="tester" leftSection={<IconTarget size={16} />}>
                Тестер селекторов
              </Tabs.Tab>
              <Tabs.Tab value="versions" leftSection={<IconHistory size={16} />}>
                Версии
              </Tabs.Tab>
              <Tabs.Tab value="reference" leftSection={<IconBook2 size={16} />}>
                Справочник
              </Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="overview">
              {current && (
                <TemplateOverview balance dto={current.dto} meta={meta.data ? reference(meta.data) : undefined} />
              )}
            </Tabs.Panel>
            <Tabs.Panel value="editor" keepMounted>
              <Stack>
                <Alert
                  color="blue"
                  title={current ? 'Сценарий кабинета' : 'Заполните адреса и замените примеры селекторов'}
                >
                  Для входа используйте <Code>credentials.login</Code> и <Code>credentials.password</Code>. Окна задайте
                  в <Code>popups</Code>. Для чтения одной суммы в гривнах нужен шаг <Code>READ</Code> с{' '}
                  <Code>fieldKey: "balance"</Code>. Для баллов добавьте второй <Code>READ</Code> с{' '}
                  <Code>fieldKey: "bonusBalance"</Code>. Замените пример селектора на элемент с числом баллов. Учёт
                  включается в настройках кабинета.
                </Alert>
                <Group>
                  <Button variant="default" onClick={() => edit(starter)}>
                    Загрузить пример
                  </Button>
                  {!JSON.stringify(draftValue).includes('"bonusBalance"') && (
                    <Button variant="light" onClick={addBonusStep}>
                      Добавить шаг бонусов
                    </Button>
                  )}
                  {!!sources.length && (
                    <Select
                      w={320}
                      searchable
                      value={null}
                      placeholder="Копировать шаблон другого кабинета"
                      data={sources.map(s => ({
                        value: String(s.id),
                        label: accountTitle(options.data, s) + ' · v' + s.templateVersion
                      }))}
                      onChange={v => {
                        if (v)
                          void load(Number(v))
                            .then(d => {
                              if (d.versions[0]) edit(d.versions[0].dto);
                            })
                            .catch(e => notify.error(e));
                      }}
                    />
                  )}
                </Group>
                {changed && (
                  <Alert color="orange" title="Изменились адреса кабинета">
                    При смене домена подтвердите доступ. Ввод новых данных очистит историю сумм. Версии шаблона
                    сохранятся.
                    <SimpleGrid cols={{ base: 1, sm: 2 }} mt="sm">
                      <TextInput
                        label="Логин"
                        autoComplete="off"
                        value={login}
                        onChange={e => setLogin(e.currentTarget.value)}
                      />
                      <PasswordInput
                        label="Пароль"
                        autoComplete="new-password"
                        value={password}
                        onChange={e => setPassword(e.currentTarget.value)}
                      />
                    </SimpleGrid>
                  </Alert>
                )}
                <TemplateEditor
                  key={revision + '-' + seq}
                  supplierName={name}
                  initial={current?.dto ?? null}
                  balance={{ starter, save }}
                  draftText={draft}
                  onTextChange={setDraft}
                />
              </Stack>
            </Tabs.Panel>
            <Tabs.Panel value="tester">
              <SelectorTester fragments={fragments} activeId={active} onActive={setActive} templateJson={draftValue} />
            </Tabs.Panel>
            <Tabs.Panel value="versions">
              <Stack>
                {!current && <Text c="dimmed">Здесь появятся последние 20 сохранённых версий.</Text>}
                {versions.map(v => (
                  <Card key={v.version} withBorder>
                    <Group justify="space-between">
                      <Group>
                        <Text fw={600}>Версия {v.version}</Text>
                        {v === current && <Badge color="teal">Текущая</Badge>}
                        <Text size="sm" c="dimmed">
                          {v.at ? formatDateTime(v.at) : 'Перенесена из прежних настроек'} · Страниц{' '}
                          {v.dto.forms.length} · Окон {v.dto.popups.length}
                        </Text>
                      </Group>
                      <Group>
                        <CopyJsonButton value={v.dto} label="Копировать" />
                        <Button variant="default" size="xs" onClick={() => edit(v.dto)}>
                          Открыть в редакторе
                        </Button>
                      </Group>
                    </Group>
                  </Card>
                ))}
              </Stack>
            </Tabs.Panel>
            <Tabs.Panel value="reference">
              <Stack>
                <Text size="sm">
                  Укажите HTTPS-адрес в urlPattern первой страницы и каждой страницы LOGIN. На следующих страницах OTHER
                  можно продолжить работу в текущей вкладке. Для окна задайте selector и closeSelector или closeKey.
                  Время ожидания появления задаёт appearTimeoutMs. Для всех страниц оставьте pageTypes пустым.
                </Text>
                <Text size="sm">
                  В IF проверяйте страницу через options.check. Для повторов используйте attempts, retryDelayMs и
                  REPEAT. Снимки кабинета отключены. За один запуск отводится до 120 секунд.
                </Text>
                {meta.data && <TemplateReference meta={reference(meta.data)} />}
              </Stack>
            </Tabs.Panel>
          </Tabs>
        </Stack>
      </Card>
    </>
  );
}
