import {
  ActionIcon,
  Alert,
  Button,
  Divider,
  Group,
  JsonInput,
  MultiSelect,
  NumberInput,
  PasswordInput,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
  Textarea
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { modals } from '@mantine/modals';
import { IconInfoCircle, IconPlus, IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { zod4Resolver } from 'mantine-form-zod-resolver';
import { z } from 'zod';

import { qk } from '@/api/query-keys';
import { dictionariesApi, settingsApi, suppliersApi } from '@/api/services';
import type { Supplier, SupplierDto, SupplierTtnMode } from '@/api/types';
import { getFieldErrors } from '@/lib/errors';
import { SUPPLIER_TTN_MODE, toSelectData } from '@/lib/labels';

const optionalUrl = z
  .string()
  .trim()
  .refine(v => v === '' || /^https?:\/\/\S+$/i.test(v), 'Ссылка должна начинаться с http:// или https://');

const balanceAlerts = [
  ['unknown', 'Нужно проверить баланс'],
  ['low', 'Не хватает денег на заказ'],
  ['price', 'Нет закупочной цены'],
  ['threshold', 'Остаток достиг порога предупреждения']
] as const;

const supplierSchema = z.object({
  name: z.string().trim().min(2, 'Минимум 2 символа').max(120),
  code: z.string().trim().max(20),
  ttnMode: z.enum(['SUPPLIER_TTN', 'OWN_TTN', 'BOTH']),
  ttnFileRequired: z.boolean(),
  siteUrl: optionalUrl,
  loginUrl: optionalUrl,
  skuSuffix: z.string().trim().max(100),
  lookupSupplierId: z.number().int().positive('Больше 0').nullable(),
  paymentMode: z.enum(['NONE', 'BALANCE', 'REQUISITES']),
  paymentTicketExclusions: z.array(z.string()).max(150, 'Выберите не больше 150 исключений'),
  paymentNote: z.string().trim().max(2000),
  checkCrmBeforeSubmit: z.boolean(),
  trackBalance: z.boolean(),
  codRule: z.enum(['template', 'wait', 'skip']),
  codPaymentCrmIds: z.array(z.string()).max(100),
  balanceFreshMin: z.number().int().min(1).max(1440),
  balanceRetryMin: z.number().int().min(1).max(1440),
  mutedBalanceAlerts: z.array(z.string()),
  balanceAlertThreshold: z.string().trim().regex(/^(?:[0-9]{1,12}(?:[.,][0-9]{1,2})?)?$/, 'Укажите сумму от 0 с точностью до копейки'),
  commentRotate: z.boolean(),
  commentVariants: z.array(z.string().trim().max(2000)).max(30),
  failStreakLimit: z.number().int().min(1, 'От 1').max(100, 'До 100').nullable(),
  status: z.boolean()
}).refine(v => !v.trackBalance || v.paymentMode !== 'BALANCE' || v.codRule === 'template' || v.codPaymentCrmIds.length > 0, {
  path: ['codPaymentCrmIds'], message: 'Выберите хотя бы один способ оплаты из SalesDrive'
});
type SupplierFormValues = z.infer<typeof supplierSchema>;

function useInvalidateSuppliers() {
  const queryClient = useQueryClient();
  return () => Promise.all([
    queryClient.invalidateQueries({ queryKey: qk.suppliers.all }),
    queryClient.invalidateQueries({ queryKey: qk.orders.all })
  ]);
}

function SupplierForm({ supplier, onClose }: { supplier?: Supplier; onClose: () => void }) {
  const invalidate = useInvalidateSuppliers();
  const form = useForm<SupplierFormValues>({
    initialValues: {
      name: supplier?.name ?? '',
      code: supplier?.code ?? '',
      ttnMode: supplier?.ttnMode ?? 'SUPPLIER_TTN',
      ttnFileRequired: supplier?.ttnFileRequired ?? false,
      siteUrl: supplier?.siteUrl ?? '',
      loginUrl: supplier?.loginUrl ?? '',
      skuSuffix: supplier?.skuSuffix ?? '',
      lookupSupplierId: supplier?.lookupSupplierId ?? null,
      paymentMode: supplier?.paymentMode ?? 'NONE',
      paymentTicketExclusions: supplier?.paymentTicketExclusions ?? [],
      paymentNote: supplier?.paymentNote ?? '',
      checkCrmBeforeSubmit: supplier?.checkCrmBeforeSubmit ?? false,
      trackBalance: supplier?.trackBalance ?? false,
      codRule: supplier?.codBalanceRequired == null ? 'template' : supplier.codBalanceRequired ? 'wait' : 'skip',
      codPaymentCrmIds: supplier?.codPaymentCrmIds?.map(String) ?? [],
      balanceFreshMin: supplier?.balanceFreshMin ?? 15,
      balanceRetryMin: supplier?.balanceRetryMin ?? 2,
      mutedBalanceAlerts: supplier?.mutedBalanceAlerts ?? [],
      balanceAlertThreshold: supplier?.balanceAlertThreshold ?? '',
      commentRotate: supplier?.commentRotate ?? false,
      commentVariants: supplier?.commentVariants.length ? supplier.commentVariants : [''],
      failStreakLimit: supplier?.failStreakLimit ?? null,
      status: supplier?.status ?? true
    },
    validate: zod4Resolver(supplierSchema)
  });

  const showCod = form.values.trackBalance && form.values.paymentMode === 'BALANCE';
  const showTickets = form.values.paymentMode === 'REQUISITES';
  const settings = useQuery({ queryKey: qk.settings.all, queryFn: settingsApi.get, enabled: showTickets });
  const paymentMethods = useQuery({
    queryKey: qk.dictionaries.payment,
    queryFn: dictionariesApi.paymentMethods,
    enabled: showTickets || (showCod && form.values.codRule !== 'template')
  });
  const methods = new Map<string, string>();
  for (const method of paymentMethods.data ?? []) {
    if (method.crmId != null && method.crmId > 0)
      methods.set(String(method.crmId), `${method.name} · ID ${method.crmId}`);
  }
  const exclusions = new Map<string, string>();
  for (const group of settings.data?.methodGroups.payment ?? []) {
    const key = 'group:' + group.key;
    exclusions.set(key, `Группа «${group.name}» · ${key}${group.crmIds.length ? '' : ' (пустая)'}`);
  }
  for (const [id, label] of methods) exclusions.set('method:' + id, label);
  // Сохраняем выбор при недоступности справочника и показываем удалённые группы.
  for (const value of form.values.paymentTicketExclusions) {
    if (!exclusions.has(value)) exclusions.set(value, value + ' (нет в списке)');
  }
  for (const value of form.values.codPaymentCrmIds) {
    if (!methods.has(value)) methods.set(value, `ID ${value}`);
  }
  const methodOptions = Array.from(methods, ([value, label]) => ({ value, label }));

  const save = useMutation({
    mutationFn: (v: SupplierFormValues) => {
      // Пустые строки → null: так поле очищается на сервере, а не сохраняется как ""
      const dto: SupplierDto = {
        name: v.name,
        code: v.code || null,
        ttnMode: v.ttnMode,
        ttnFileRequired: v.ttnMode === 'SUPPLIER_TTN' ? false : v.ttnFileRequired,
        siteUrl: v.siteUrl || null,
        loginUrl: v.loginUrl || null,
        skuSuffix: v.skuSuffix || null,
        lookupSupplierId: v.lookupSupplierId,
        paymentMode: v.paymentMode,
        ...(v.paymentMode === 'REQUISITES' && { paymentTicketExclusions: v.paymentTicketExclusions }),
        paymentNote: v.paymentNote || null,
        checkCrmBeforeSubmit: v.checkCrmBeforeSubmit,
        trackBalance: v.trackBalance,
        ...(showCod && {
          codBalanceRequired: v.codRule === 'template' ? null : v.codRule === 'wait',
          codPaymentCrmIds: v.codPaymentCrmIds.map(Number)
        }),
        balanceFreshMin: v.balanceFreshMin,
        balanceRetryMin: v.balanceRetryMin,
        mutedBalanceAlerts: v.mutedBalanceAlerts,
        balanceAlertThreshold: v.trackBalance && v.balanceAlertThreshold.trim()
          ? Number(v.balanceAlertThreshold.trim().replace(',', '.'))
          : null,
        commentRotate: v.commentRotate,
        commentVariants: v.commentVariants.map(x => x.trim()).filter(Boolean),
        failStreakLimit: v.failStreakLimit,
        status: v.status
      };
      if (supplier) return suppliersApi.update(supplier.id, dto);
      // При создании сервер не принимает null - отправляем только заполненное
      return suppliersApi.create(Object.fromEntries(Object.entries(dto).filter(([, x]) => x !== null)) as SupplierDto);
    },
    onSuccess: () => {
      void invalidate();
      onClose();
    },
    onError: e => form.setErrors(getFieldErrors(e)),
    meta: { successMessage: supplier ? 'Поставщик сохранён' : 'Поставщик добавлен' }
  });

  return (
    <form onSubmit={form.onSubmit(v => save.mutate(v))}>
      <Stack gap="sm">
        <Group grow align="flex-start">
          <TextInput label="Название" withAsterisk data-autofocus {...form.getInputProps('name')} />
          <TextInput label="Код" description="Короткое обозначение" maw={140} {...form.getInputProps('code')} />
        </Group>
        <NumberInput
          label="ID в базе товаров"
          description="supplier_id товаров этого поставщика в базе товаров: по нему проверка по базе назначает поставщика задания"
          allowDecimal={false}
          allowNegative={false}
          hideControls
          value={form.values.lookupSupplierId ?? ''}
          onChange={v => form.setFieldValue('lookupSupplierId', typeof v === 'number' ? v : null)}
          error={form.errors.lookupSupplierId}
        />
        <Switch
          label="Проверять отказ в CRM перед оформлением"
          description="Перед нажатием «Оформить» сервис заново запросит заявку в SalesDrive. При отказе снимет задание. Если проверка недоступна, повторит её через 5 минут."
          {...form.getInputProps('checkCrmBeforeSubmit', { type: 'checkbox' })}
        />
        {form.values.checkCrmBeforeSubmit && (
          <Text size="xs" c="dimmed">
            Укажите статусы отказа в настройках CRM. Проверка работает даже при выключенном фоновом мониторинге
            и учитывает его настройку «Учитывать причину отказа». Нужен обновлённый исполнитель.
          </Text>
        )}
        <Select
          label="Кто создаёт ТТН"
          data={toSelectData(SUPPLIER_TTN_MODE)}
          allowDeselect={false}
          description={
            form.values.ttnMode === 'BOTH' ? 'Есть ТТН в заявке - по нашей ТТН, нет - ТТН создаёт поставщик' : undefined
          }
          {...form.getInputProps('ttnMode')}
        />
        {form.values.ttnMode !== ('SUPPLIER_TTN' satisfies SupplierTtnMode) && (
          <Switch
            label="При отправке по нашей ТТН поставщику нужен PDF"
            description="Иначе поставщику достаточно номера ТТН"
            {...form.getInputProps('ttnFileRequired', { type: 'checkbox' })}
          />
        )}
        <TextInput label="Сайт" placeholder="https://supplier.ua" {...form.getInputProps('siteUrl')} />
        <TextInput label="Страница входа" placeholder="https://supplier.ua/login" {...form.getInputProps('loginUrl')} />
        <TextInput
          label="Приставка артикула"
          placeholder="(OD)"
          description="Есть в нашей базе, но нет на сайте поставщика: «Jam331 (OD)» уйдёт в исполнитель как «Jam331». Несколько - через запятую"
          {...form.getInputProps('skuSuffix')}
        />
        <Select
          label="Оплата поставщику"
          allowDeselect={false}
          data={[
            { value: 'NONE', label: 'При заказе не платим' },
            { value: 'BALANCE', label: 'Списывается с баланса у поставщика' },
            { value: 'REQUISITES', label: 'Платим по реквизитам' }
          ]}
          description="В шаблоне можно сделать блок для каждого варианта (IF → when.supplierPayment)"
          {...form.getInputProps('paymentMode')}
        />
        {showTickets && (
          <MultiSelect
            label="Не создавать тикет «Оплатить поставщику»"
            description="Выберите способы оплаты или группы из CRM. Если список пуст, напоминание появится после каждого оформления."
            placeholder="Выберите исключения"
            data={Array.from(exclusions, ([value, label]) => ({ value, label }))}
            searchable
            clearable
            maxValues={150}
            nothingFoundMessage={paymentMethods.isPending || settings.isPending ? 'Загрузка…' : 'Нет подходящих способов или групп'}
            {...form.getInputProps('paymentTicketExclusions')}
          />
        )}
        {form.values.paymentMode !== 'NONE' && (
          <Textarea
            label={form.values.paymentMode === 'REQUISITES' ? 'Реквизиты / условия оплаты' : 'Заметка по оплате'}
            autosize
            minRows={2}
            description={
              form.values.paymentMode === 'REQUISITES'
                ? 'В тикете будут эта заметка и реквизиты, если их прочитал исполнитель.'
                : undefined
            }
            {...form.getInputProps('paymentNote')}
          />
        )}
        <Switch
          label="Вести баланс кабинета"
          description={form.values.paymentMode === 'BALANCE'
            ? 'Для шаблонов с оплатой с баланса берём первую доступную цену из price_cost, price_rrc, price. Если цены нет или средств мало, заказ ждёт в очереди. Для наложенного платежа можно задать исключение ниже.'
            : 'Показывает остаток в кабинете и списания. При выбранном способе оплаты выдача заданий не зависит от остатка.'}
          checked={form.values.trackBalance}
          onChange={e => {
            form.setFieldValue('trackBalance', e.currentTarget.checked);
            if (!e.currentTarget.checked) {
              form.setFieldValue('balanceAlertThreshold', supplier?.balanceAlertThreshold ?? '');
              form.setFieldValue('balanceFreshMin', supplier?.balanceFreshMin ?? 15);
              form.setFieldValue('balanceRetryMin', supplier?.balanceRetryMin ?? 2);
            }
          }}
        />
        {showCod && (
          <Select
            label="Наложенный платёж"
            description="Правило для выбранных способов оплаты имеет приоритет над шаблоном. Для остальных заказов действует настройка шаблона."
            data={[
              { value: 'template', label: 'По настройке шаблона' },
              { value: 'wait', label: 'Ждать достаточного баланса' },
              { value: 'skip', label: 'Не проверять баланс' }
            ]}
            allowDeselect={false}
            {...form.getInputProps('codRule')}
          />
        )}
        {showCod && form.values.codRule !== 'template' && (
          <MultiSelect
            label="Способы наложенного платежа в SalesDrive"
            description="Выберите только те способы, для которых это правило действует с любой ТТН."
            data={methodOptions}
            searchable
            withAsterisk
            nothingFoundMessage={paymentMethods.isPending ? 'Загрузка…' : 'Синхронизируйте справочник способов оплаты'}
            {...form.getInputProps('codPaymentCrmIds')}
          />
        )}
        {form.values.trackBalance && (
          <Stack gap="xs">
          <Group grow align="flex-start">
            <NumberInput
              label="Срок действия баланса, мин"
              description="Через сколько минут нужен свежий остаток. При заданном пороге также определяет период фоновой проверки."
              min={1} max={1440} allowDecimal={false} allowNegative={false}
              {...form.getInputProps('balanceFreshMin')}
            />
            {showCod && (
              <NumberInput
                label="Повторная проверка, мин"
                description="Интервал опроса, пока заказ ждёт пополнения. После списания нужен новый остаток сразу."
                min={1} max={1440} allowDecimal={false} allowNegative={false}
                {...form.getInputProps('balanceRetryMin')}
              />
            )}
          </Group>
          <TextInput
            label="Предупреждать при остатке, грн"
            description="При равном или меньшем остатке сработает предупреждение. Порог не блокирует заказы. Пустое поле отключает порог."
            inputMode="decimal"
            placeholder="Например, 1000"
            {...form.getInputProps('balanceAlertThreshold')}
          />
          <Text size="sm" fw={500}>Уведомления о балансе</Text>
          <Text size="xs" c="dimmed">Выключите ненужные тикеты и сообщения Telegram. Причина ожидания останется в очереди.</Text>
          {balanceAlerts.map(([code, label]) => (showCod || code === 'threshold') && (
            <Switch
              key={code}
              label={label}
              checked={!form.values.mutedBalanceAlerts.includes(code)}
              onChange={event => form.setFieldValue('mutedBalanceAlerts', event.currentTarget.checked
                ? form.values.mutedBalanceAlerts.filter(x => x !== code)
                : [...form.values.mutedBalanceAlerts, code])}
            />
          ))}
          </Stack>
        )}
        <Divider label="Комментарий для поставщика" labelPosition="left" mt="xs" />
        <Switch
          label="Чередовать варианты комментария"
          description="Каждое новое задание получает следующий вариант по кругу (1-й, 2-й, 3-й, снова 1-й) вместо комментария из шаблона. Можно {{переменные}}, как в шаблоне комментария"
          {...form.getInputProps('commentRotate', { type: 'checkbox' })}
        />
        {form.values.commentVariants.map((_, i) => (
          <Group key={i} gap="xs" align="flex-start" wrap="nowrap">
            <Textarea
              style={{ flex: 1 }}
              autosize
              minRows={1}
              maxRows={4}
              placeholder={i === 0 ? 'Заказ {{order.crmId}}' : `Вариант ${i + 1}`}
              aria-label={`Вариант комментария ${i + 1}`}
              {...form.getInputProps(`commentVariants.${i}`)}
            />
            <ActionIcon
              variant="subtle"
              color="red"
              mt={4}
              disabled={form.values.commentVariants.length === 1}
              onClick={() => form.removeListItem('commentVariants', i)}
              aria-label={`Удалить вариант ${i + 1}`}
            >
              <IconTrash size={16} />
            </ActionIcon>
          </Group>
        ))}
        <Button
          variant="subtle"
          size="xs"
          w="fit-content"
          leftSection={<IconPlus size={14} />}
          disabled={form.values.commentVariants.length >= 30}
          onClick={() => form.insertListItem('commentVariants', '')}
        >
          Добавить вариант
        </Button>
        <Divider label="Авто-пауза" labelPosition="left" mt="xs" />
        <NumberInput
          label="Пауза после ошибок подряд"
          description="Столько заказов подряд завершились ошибкой - задания поставщика перестают выдаваться до «Возобновить». Пусто - не останавливать. «Нет товара» и «другая цена» не считаются"
          placeholder="Не останавливать"
          min={1}
          max={100}
          allowDecimal={false}
          maw={260}
          {...form.getInputProps('failStreakLimit')}
          value={form.values.failStreakLimit ?? ''}
          onChange={v => form.setFieldValue('failStreakLimit', v === '' ? null : Number(v))}
        />
        <Switch label="Активен" {...form.getInputProps('status', { type: 'checkbox' })} />
        <Group justify="flex-end" mt="sm">
          <Button variant="default" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" loading={save.isPending}>
            {supplier ? 'Сохранить' : 'Добавить'}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

function CredentialsForm({ supplier, onClose }: { supplier: Supplier; onClose: () => void }) {
  const invalidate = useInvalidateSuppliers();
  const form = useForm({
    initialValues: { login: '', password: '' },
    validate: {
      login: v => (v.trim() ? null : 'Укажите логин'),
      password: v => (v ? null : 'Укажите пароль')
    }
  });
  const save = useMutation({
    mutationFn: (v: { login: string; password: string }) =>
      suppliersApi.setCredentials(supplier.id, v.login.trim(), v.password),
    onSuccess: () => {
      void invalidate();
      onClose();
    },
    meta: { successMessage: 'Доступы сохранены' }
  });

  return (
    <form onSubmit={form.onSubmit(v => save.mutate(v))}>
      <Stack gap="sm">
        <Alert variant="light" icon={<IconInfoCircle size={18} />}>
          Хранятся зашифрованными (AES-256-GCM). Увидеть их сможет только исполнитель по ключу с правом
          suppliers:credentials.
        </Alert>
        <TextInput label="Логин у поставщика" autoComplete="off" data-autofocus {...form.getInputProps('login')} />
        <PasswordInput label="Пароль" autoComplete="new-password" {...form.getInputProps('password')} />
        <Group justify="flex-end" mt="sm">
          <Button variant="default" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" loading={save.isPending}>
            {supplier.hasCredentials ? 'Заменить' : 'Сохранить'}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

function CookiesForm({ supplier, onClose }: { supplier: Supplier; onClose: () => void }) {
  const invalidate = useInvalidateSuppliers();
  const form = useForm({
    initialValues: { cookies: '' },
    validate: {
      cookies: v => {
        try {
          JSON.parse(v);
          return null;
        } catch {
          return 'Некорректный JSON';
        }
      }
    }
  });
  const save = useMutation({
    mutationFn: (raw: string) => suppliersApi.setCookies(supplier.id, JSON.parse(raw) as unknown),
    onSuccess: () => {
      void invalidate();
      onClose();
    },
    meta: { successMessage: 'Cookies сохранены' }
  });

  return (
    <form onSubmit={form.onSubmit(v => save.mutate(v.cookies))}>
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          Экспорт cookies из браузера (JSON). Исполнитель использует их, чтобы не входить заново. Хранятся
          зашифрованными.
        </Text>
        <JsonInput
          label="Cookies"
          placeholder='[{"name": "session", "value": "…", "domain": ".supplier.ua"}]'
          autosize
          minRows={8}
          maxRows={18}
          formatOnBlur
          validationError="Некорректный JSON"
          {...form.getInputProps('cookies')}
        />
        <Group justify="flex-end" mt="sm">
          <Button variant="default" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" loading={save.isPending}>
            Сохранить
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

/** Баланс кабинета вручную (например, после пополнения, пока BAS его не перечитал) */
function BalanceForm({ supplier, onClose }: { supplier: Supplier; onClose: () => void }) {
  const invalidate = useInvalidateSuppliers();
  const form = useForm<{ balance: number | string }>({
    initialValues: { balance: supplier.balance !== null ? Number(supplier.balance) : '' },
    validate: { balance: v => (v === '' || v === null ? 'Укажите сумму' : null) }
  });
  const save = useMutation({
    mutationFn: (balance: number | string) => suppliersApi.setBalance(supplier.id, balance),
    onSuccess: () => {
      void invalidate();
      onClose();
    },
    onError: e => form.setErrors(getFieldErrors(e)),
    meta: { successMessage: 'Баланс сохранён' }
  });
  return (
    <form onSubmit={form.onSubmit(v => save.mutate(v.balance))}>
      <Stack gap="sm">
        <NumberInput
          label="Баланс в кабинете, грн"
          description="Укажите весь доступный остаток после пополнения, без средств на холде. При достаточной сумме заказы автоматически уйдут в работу."
          decimalScale={2}
          thousandSeparator=" "
          data-autofocus
          {...form.getInputProps('balance')}
        />
        <Group justify="flex-end" mt="sm">
          <Button variant="default" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" loading={save.isPending}>
            Сохранить
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

export const supplierModals = {
  balance(supplier: Supplier) {
    const id = modals.open({
      title: `Баланс · ${supplier.name}`,
      children: <BalanceForm supplier={supplier} onClose={() => modals.close(id)} />
    });
  },
  edit(supplier?: Supplier) {
    const id = modals.open({
      title: supplier ? `Поставщик: ${supplier.name}` : 'Новый поставщик',
      size: 'lg',
      children: <SupplierForm supplier={supplier} onClose={() => modals.close(id)} />
    });
  },
  credentials(supplier: Supplier) {
    const id = modals.open({
      title: `Доступ к кабинету · ${supplier.name}`,
      children: <CredentialsForm supplier={supplier} onClose={() => modals.close(id)} />
    });
  },
  cookies(supplier: Supplier) {
    const id = modals.open({
      title: `Cookies · ${supplier.name}`,
      size: 'lg',
      children: <CookiesForm supplier={supplier} onClose={() => modals.close(id)} />
    });
  }
};
