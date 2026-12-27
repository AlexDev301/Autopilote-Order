import {
  ActionIcon,
  Alert,
  Button,
  Card,
  Checkbox,
  Code,
  Group,
  MultiSelect,
  NumberInput,
  SegmentedControl,
  Select,
  Skeleton,
  Stack,
  Switch,
  Table,
  TagsInput,
  Text,
  TextInput,
  Title,
  Tooltip
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { IconAdjustmentsHorizontal, IconInfoCircle, IconPlus, IconTrash } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';

import { qk } from '@/api/query-keys';
import { settingsApi } from '@/api/services';
import { useSaveSettings } from './hooks';
import { MethodGroupsCard } from './MethodGroupsCard';
import { NovaPoshtaCard } from './NovaPoshtaCard';
import { ScreenshotRotationCard } from './ScreenshotRotationCard';
import { TtnPdfUrlsCard } from './TtnPdfUrlsCard';
import type { BlackboxSettings, CrmStatusItem, RefusalMonitoringSettings, Settings } from '@/api/types';
import { PageHeader, QueryError } from '@/components/ui';
import { useAuth } from '@/features/auth/auth-context';

/** Ключ формы по содержимому данных с сервера: меняется только когда сами значения изменились */
function contentKey(...parts: unknown[]) {
  return JSON.stringify(parts);
}

export default function SettingsPage() {
  const settings = useQuery({ queryKey: qk.settings.all, queryFn: settingsApi.get });
  const { hasRole } = useAuth();
  const readOnly = !hasRole('ADMIN');
  const orderView = useSaveSettings('Настройки списка заданий сохранены');

  return (
    <>
      <PageHeader
        title="Настройки"
        description="Статусы CRM, мониторинг отказов, проверка покупателя в BlackBox и значения колонки автозаказа"
        icon={IconAdjustmentsHorizontal}
      />
      {readOnly && (
        <Alert variant="light" icon={<IconInfoCircle size={18} />} mb="md">
          Изменять настройки может только администратор.
        </Alert>
      )}
      {settings.isPending && <Skeleton h={480} radius="lg" />}
      {settings.isError && <QueryError error={settings.error} onRetry={() => void settings.refetch()} />}
      {settings.data && (
        <Stack gap="lg">
          <Card p="lg">
            <Stack gap="sm">
              <Title order={4}>Список заданий</Title>
              <Switch
                label="Показывать финансовую сводку по выборке"
                aria-label="Показывать финансовую сводку по выборке"
                description="Над списком появятся сумма заказов, закупка, плановая прибыль и расчёты с поставщиками. Настройка действует для всех пользователей панели."
                checked={settings.data.orderView?.showTotals ?? false}
                disabled={readOnly || orderView.isPending}
                onChange={e => orderView.mutate({ orderView: { showTotals: e.currentTarget.checked } })}
              />
            </Stack>
          </Card>
          {/* key - по содержимому своей части настроек: после сохранения форма пересоздаётся с новыми значениями,
              а фоновая перезагрузка (возврат во вкладку браузера) несохранённые правки не сбрасывает */}
          <CrmStatusesCard
            key={`s-${contentKey(settings.data.crmStatuses, settings.data.meta.crmStatusRoles)}`}
            settings={settings.data}
            readOnly={readOnly}
          />
          <RefusalCard
            key={`r-${contentKey(settings.data.refusalMonitoring)}`}
            value={settings.data.refusalMonitoring}
            readOnly={readOnly}
          />
          <MethodGroupsCard
            key={`g-${contentKey(settings.data.methodGroups)}`}
            value={settings.data.methodGroups}
            readOnly={readOnly}
          />
          <TtnPdfUrlsCard
            template={settings.data.meta.ttnPdfUrlTemplate}
            npCode={settings.data.meta.ttnPdfDefaultNpCode}
            readOnly={readOnly}
          />
          <NovaPoshtaCard readOnly={readOnly} />
          <ScreenshotRotationCard
            key={`sr-${contentKey(settings.data.screenshotRotation)}`}
            value={settings.data.screenshotRotation}
            readOnly={readOnly}
          />
          <BlackboxCard
            key={`b-${contentKey(settings.data.blackbox, settings.data.meta.blackboxConfigured)}`}
            value={settings.data.blackbox}
            configured={settings.data.meta.blackboxConfigured}
            readOnly={readOnly}
          />
          <TaskStatusValuesCard
            key={`t-${contentKey(settings.data.crmTaskStatusValues, settings.data.meta.crmTaskStatuses)}`}
            settings={settings.data}
            readOnly={readOnly}
          />
        </Stack>
      )}
    </>
  );
}

// ── Статусы заявок CRM и их роли ───────────────────────────────────────────
function CrmStatusesCard({ settings, readOnly }: { settings: Settings; readOnly: boolean }) {
  const save = useSaveSettings('Статусы CRM сохранены');
  const form = useForm<{ items: CrmStatusItem[] }>({
    initialValues: { items: settings.crmStatuses.items },
    validate: {
      items: {
        name: v => (v.trim() ? null : 'Укажите название')
      }
    }
  });
  const roleOptions = settings.meta.crmStatusRoles.map(r => ({ value: r.key, label: r.label }));

  return (
    <Card>
      <Title order={3}>Статусы заявок в CRM</Title>
      <Text size="sm" c="dimmed" mb="md">
        Какие статусы SalesDrive что означают для сервиса. Список можно загрузить из CRM в разделе «SalesDrive CRM →
        Справочники».
      </Text>
      <form onSubmit={form.onSubmit(v => save.mutate({ crmStatuses: { items: v.items } }))}>
        <Table.ScrollContainer minWidth={720}>
          <Table verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th w="28%">Название</Table.Th>
                <Table.Th w={120}>ID в CRM</Table.Th>
                <Table.Th>Роли</Table.Th>
                <Table.Th w={48} />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {form.values.items.map((_, i) => (
                <Table.Tr key={form.key(`items.${i}`)}>
                  <Table.Td>
                    <TextInput size="sm" readOnly={readOnly} {...form.getInputProps(`items.${i}.name`)} />
                  </Table.Td>
                  <Table.Td>
                    <NumberInput
                      size="sm"
                      hideControls
                      allowDecimal={false}
                      allowNegative={false}
                      readOnly={readOnly}
                      placeholder="-"
                      value={form.values.items[i]?.id ?? ''}
                      onChange={v => form.setFieldValue(`items.${i}.id`, typeof v === 'number' ? v : null)}
                    />
                  </Table.Td>
                  <Table.Td>
                    <MultiSelect
                      size="sm"
                      data={roleOptions}
                      readOnly={readOnly}
                      placeholder="Без роли"
                      {...form.getInputProps(`items.${i}.roles`)}
                    />
                  </Table.Td>
                  <Table.Td>
                    {!readOnly && (
                      <Tooltip label="Удалить">
                        <ActionIcon
                          color="red"
                          onClick={() => form.removeListItem('items', i)}
                          aria-label="Удалить статус"
                        >
                          <IconTrash size={16} />
                        </ActionIcon>
                      </Tooltip>
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        {!readOnly && (
          <Group justify="space-between" mt="md">
            <Button
              variant="subtle"
              leftSection={<IconPlus size={16} />}
              onClick={() => form.insertListItem('items', { name: '', id: null, roles: [] } satisfies CrmStatusItem)}
            >
              Добавить статус
            </Button>
            <Button type="submit" loading={save.isPending} disabled={!form.isDirty()}>
              Сохранить
            </Button>
          </Group>
        )}
      </form>
    </Card>
  );
}

// ── Мониторинг отказов ─────────────────────────────────────────────────────
function RefusalCard({ value, readOnly }: { value: RefusalMonitoringSettings; readOnly: boolean }) {
  const save = useSaveSettings('Мониторинг отказов сохранён');
  const form = useForm({
    initialValues: { ...value, statusIds: value.statusIds.map(String) },
    validate: {
      intervalSec: v => (v < 120 ? 'Минимум 120 с (лимиты SalesDrive)' : null),
      windowHours: v => (v < 1 || v > 720 ? 'От 1 до 720 часов' : null),
      statusIds: v => (v.some(x => !/^\d+$/.test(x)) ? 'Только числовые ID статусов' : null)
    }
  });

  return (
    <Card>
      <Title order={3}>Мониторинг отказов</Title>
      <Text size="sm" c="dimmed" mb="md">
        Если покупатель отказался - сервис узнаёт об этом из CRM и снимает задание или создаёт тикет
      </Text>
      <form
        onSubmit={form.onSubmit(v => save.mutate({ refusalMonitoring: { ...v, statusIds: v.statusIds.map(Number) } }))}
      >
        <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0 }}>
          <Stack gap="sm">
            <Switch label="Включить мониторинг" {...form.getInputProps('enabled', { type: 'checkbox' })} />
            <Group grow align="flex-start">
              <NumberInput label="Интервал проверки, с" min={120} step={60} {...form.getInputProps('intervalSec')} />
              <NumberInput
                label="Окно, часов"
                description="Сколько часов после создания следить за заявкой"
                min={1}
                max={720}
                {...form.getInputProps('windowHours')}
              />
            </Group>
            <TagsInput
              label="Дополнительные ID статусов отказа"
              description="Помимо статусов с ролью «Отказ покупателя». Введите ID и нажмите Enter"
              {...form.getInputProps('statusIds')}
            />
            <Switch
              label="Учитывать причину отказа (rejectionReason)"
              {...form.getInputProps('useRejectionReason', { type: 'checkbox' })}
            />
            <Switch
              label="Автоматически снимать задание, если поставщику ещё ничего не отправлено"
              {...form.getInputProps('autoCancelBeforeSupplier', { type: 'checkbox' })}
            />
            {!readOnly && (
              <Group justify="flex-end">
                <Button type="submit" loading={save.isPending} disabled={!form.isDirty()}>
                  Сохранить
                </Button>
              </Group>
            )}
          </Stack>
        </fieldset>
      </form>
    </Card>
  );
}

// ── Проверка покупателя в BlackBox ─────────────────────────────────────────
function BlackboxCard({
  value,
  configured,
  readOnly
}: {
  value: BlackboxSettings;
  configured: boolean;
  readOnly: boolean;
}) {
  const save = useSaveSettings('Настройки BlackBox сохранены');
  const form = useForm<BlackboxSettings>({
    initialValues: value,
    validate: {
      periodHours: (v, all) => (all.recheck === 'PERIOD' && (v < 1 || v > 2160) ? 'От 1 до 2160 часов' : null),
      holdMinTracks: v => (v < 1 || v > 100 ? 'От 1 до 100' : null),
      holdMinLoss: v => (v < 0 ? 'Не меньше 0' : null),
      lookbackMonths: v => (v < 0 || v > 120 ? 'От 0 до 120 месяцев' : null)
    }
  });
  const v = form.values;
  const off = !v.enabled;

  return (
    <Card>
      <Title order={3}>Проверка покупателя (BlackBox)</Title>
      <Text size="sm" c="dimmed" mb="md">
        Перед оформлением у поставщика телефон покупателя проверяется по базе BlackBox - тех, кто не забирал посылки с
        наложенным платежом. Пока покупатель не проверен, исполнитель задание не получает.
      </Text>
      {!configured && (
        <Alert variant="light" color="gray" icon={<IconInfoCircle size={18} />} mb="md">
          На сервере не задан ключ <Code>BLACKBOX_API_KEY</Code> - пока его нет, эти настройки ни на что не влияют.
        </Alert>
      )}
      <form onSubmit={form.onSubmit(values => save.mutate({ blackbox: values }))}>
        <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0 }}>
          <Stack gap="md">
            <Switch
              label="Проверять покупателей в BlackBox"
              description="Выключено - задания уходят исполнителю без проверки. Уже ждущие решения задания остаются у оператора"
              {...form.getInputProps('enabled', { type: 'checkbox' })}
            />

            <Stack gap="xs" style={{ opacity: off ? 0.5 : 1 }}>
              <Text fw={600} size="sm">
                Когда проверять
              </Text>
              <SegmentedControl
                disabled={off}
                data={[
                  { value: 'EVERY_ORDER', label: 'Каждый заказ из CRM' },
                  { value: 'PERIOD', label: 'Раз в период по телефону' }
                ]}
                {...form.getInputProps('recheck')}
              />
              <Text size="xs" c="dimmed">
                {v.recheck === 'EVERY_ORDER'
                  ? 'Каждый новый заказ проверяется отдельным запросом к BlackBox - данные всегда свежие, но запросы тратятся на каждый заказ.'
                  : `Покупатель проверяется один раз, следующие его заказы в течение ${v.periodHours} ч берут этот ответ и не тратят запросы.`}
              </Text>
              <Group grow align="flex-start">
                {v.recheck === 'PERIOD' && (
                  <NumberInput
                    label="Период, часов"
                    description="24 - сутки, 168 - неделя"
                    min={1}
                    max={2160}
                    disabled={off}
                    {...form.getInputProps('periodHours')}
                  />
                )}
                <Select
                  label="Каких покупателей проверять"
                  allowDeselect={false}
                  disabled={off}
                  data={[
                    { value: 'ALL', label: 'Всех' },
                    { value: 'COD', label: 'Только с наложенным платежом' }
                  ]}
                  {...form.getInputProps('scope')}
                />
              </Group>
            </Stack>

            <Stack gap="xs" style={{ opacity: off ? 0.5 : 1 }}>
              <Text fw={600} size="sm">
                Порог: когда заказ не обрабатывается без оператора
              </Text>
              <Group grow align="flex-start">
                <NumberInput
                  label="Невыкупов, не меньше"
                  description="1 - любой невыкуп"
                  min={1}
                  max={100}
                  disabled={off}
                  {...form.getInputProps('holdMinTracks')}
                />
                <NumberInput
                  label="Или убытков продавцов, грн"
                  description="0 - сумму не учитывать"
                  min={0}
                  step={100}
                  thousandSeparator=" "
                  disabled={off}
                  {...form.getInputProps('holdMinLoss')}
                />
                <NumberInput
                  label="За последние, месяцев"
                  description="0 - за всё время"
                  min={0}
                  max={120}
                  disabled={off}
                  {...form.getInputProps('lookbackMonths')}
                />
              </Group>
              <Select
                label="Порог достигнут"
                allowDeselect={false}
                disabled={off}
                data={[
                  { value: 'HOLD', label: 'Задание ждёт решения оператора (не уходит исполнителю)' },
                  { value: 'FLAG', label: 'Только пометка и тикет - задание уходит исполнителю' }
                ]}
                {...form.getInputProps('action')}
              />
              <Text size="xs" c="dimmed">
                Сейчас: {v.action === 'HOLD' ? 'задержать' : 'пометить'} заказ, если у покупателя от {v.holdMinTracks}{' '}
                невыкупов{v.holdMinLoss > 0 && ` или от ${v.holdMinLoss} грн убытков`}
                {v.lookbackMonths > 0 ? ` за последние ${v.lookbackMonths} мес` : ' за всё время'}. Если записи есть, но
                порог не достигнут, в задании будет пометка «ниже порога», а заказ обработается как обычно. Новые
                настройки применяются к следующим проверкам; уже проверенное задание можно перепроверить из его
                карточки.
              </Text>
            </Stack>

            {!readOnly && (
              <Group justify="flex-end">
                <Button type="submit" loading={save.isPending} disabled={!form.isDirty()}>
                  Сохранить
                </Button>
              </Group>
            )}
          </Stack>
        </fieldset>
      </form>
    </Card>
  );
}

// ── Значения колонки «Статус автозаказа» ───────────────────────────────────
function TaskStatusValuesCard({ settings, readOnly }: { settings: Settings; readOnly: boolean }) {
  const save = useSaveSettings('Колонка «Статус автозаказа» сохранена');
  const cfg = settings.crmTaskStatusValues;
  const form = useForm<{ enabled: boolean; values: Record<string, string>; push: Record<string, boolean> }>({
    initialValues: {
      enabled: cfg.enabled ?? true,
      values: Object.fromEntries(settings.meta.crmTaskStatuses.map(s => [s.code, String(cfg.values[s.code] ?? '')])),
      push: Object.fromEntries(settings.meta.crmTaskStatuses.map(s => [s.code, !(cfg.skip ?? []).includes(s.code)]))
    }
  });
  const off = !form.values.enabled;
  const skipped = settings.meta.crmTaskStatuses.filter(s => !form.values.push[s.code]).length;

  const submit = form.onSubmit(v => {
    // Числа - ID опции списка в CRM, иначе текст; пусто - подпись по умолчанию
    const values = Object.fromEntries(
      Object.entries(v.values).map(([code, raw]) => {
        const t = raw.trim();
        return [code, t === '' ? null : /^\d+$/.test(t) ? Number(t) : t];
      })
    );
    const skip = Object.entries(v.push)
      .filter(([, on]) => !on)
      .map(([code]) => code);
    save.mutate({ crmTaskStatusValues: { values, enabled: v.enabled, skip } });
  });

  return (
    <Card>
      <Title order={3}>Колонка «Статус автозаказа» в CRM</Title>
      <Text size="sm" c="dimmed" mb="md">
        Какое значение записывать в CRM для каждого статуса задания. Если поле в CRM - список, укажите ID опции; если
        текст - сам текст. Пусто - подпись по умолчанию. Каждая смена статуса - запрос к SalesDrive (тратит лимиты):
        лишние статусы можно не передавать.
      </Text>
      <form onSubmit={submit}>
        <Switch
          mb="md"
          label="Передавать статус автозаказа в CRM"
          description={
            off
              ? 'Выключено: статусы в CRM не пишутся. Включите - отправятся актуальные статусы заданий'
              : skipped
                ? `Не передаётся статусов: ${skipped}`
                : 'Передаются все статусы'
          }
          disabled={readOnly}
          {...form.getInputProps('enabled', { type: 'checkbox' })}
        />
        <Table.ScrollContainer minWidth={600}>
          <Table verticalSpacing="xs" style={{ opacity: off ? 0.5 : 1 }}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th w={110}>Передавать</Table.Th>
                <Table.Th>Статус</Table.Th>
                <Table.Th w={220}>Значение в CRM</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {settings.meta.crmTaskStatuses.map(s => (
                <Table.Tr key={s.code}>
                  <Table.Td>
                    <Checkbox
                      aria-label={`Передавать «${s.label}»`}
                      disabled={readOnly || off}
                      {...form.getInputProps(`push.${s.code}`, { type: 'checkbox' })}
                    />
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm" fw={500} c={form.values.push[s.code] ? undefined : 'dimmed'}>
                      {s.label}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {s.description}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <TextInput
                      size="sm"
                      placeholder={s.label}
                      readOnly={readOnly}
                      disabled={off || !form.values.push[s.code]}
                      {...form.getInputProps(`values.${s.code}`)}
                    />
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        {!readOnly && (
          <Group justify="flex-end" mt="md">
            <Button type="submit" loading={save.isPending} disabled={!form.isDirty()}>
              Сохранить
            </Button>
          </Group>
        )}
      </form>
    </Card>
  );
}
