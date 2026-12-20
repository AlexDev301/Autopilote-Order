import {
  ActionIcon,
  Alert,
  Button,
  Divider,
  Group,
  JsonInput,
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
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { zod4Resolver } from 'mantine-form-zod-resolver';
import { z } from 'zod';

import { qk } from '@/api/query-keys';
import { suppliersApi } from '@/api/services';
import type { Supplier, SupplierDto, SupplierTtnMode } from '@/api/types';
import { getFieldErrors } from '@/lib/errors';
import { SUPPLIER_TTN_MODE, toSelectData } from '@/lib/labels';

const optionalUrl = z
  .string()
  .trim()
  .refine(v => v === '' || /^https?:\/\/\S+$/i.test(v), 'Ссылка должна начинаться с http:// или https://');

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
  paymentNote: z.string().trim().max(2000),
  trackBalance: z.boolean(),
  balanceAlertThreshold: z.string().trim().regex(/^(?:[0-9]{1,12}(?:[.,][0-9]{1,2})?)?$/, 'Укажите сумму от 0 с точностью до копейки'),
  commentRotate: z.boolean(),
  commentVariants: z.array(z.string().trim().max(2000)).max(30),
  failStreakLimit: z.number().int().min(1, 'От 1').max(100, 'До 100').nullable(),
  status: z.boolean()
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
      paymentNote: supplier?.paymentNote ?? '',
      trackBalance: supplier?.trackBalance ?? false,
      balanceAlertThreshold: supplier?.balanceAlertThreshold ?? '',
      commentRotate: supplier?.commentRotate ?? false,
      commentVariants: supplier?.commentVariants.length ? supplier.commentVariants : [''],
      failStreakLimit: supplier?.failStreakLimit ?? null,
      status: supplier?.status ?? true
    },
    validate: zod4Resolver(supplierSchema)
  });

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
        paymentNote: v.paymentNote || null,
        trackBalance: v.trackBalance,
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
        {form.values.paymentMode !== 'NONE' && (
          <Textarea
            label={form.values.paymentMode === 'REQUISITES' ? 'Реквизиты / условия оплаты' : 'Заметка по оплате'}
            autosize
            minRows={2}
            description={
              form.values.paymentMode === 'REQUISITES'
                ? 'После оформления заказа появится тикет «Оплатить поставщику» с этой заметкой и реквизитами, если их прочитал исполнитель'
                : undefined
            }
            {...form.getInputProps('paymentNote')}
          />
        )}
        <Switch
          label="Вести баланс кабинета"
          description={form.values.paymentMode === 'BALANCE'
            ? 'При включённом учёте для каждого товара берём первую доступную цену из price_cost, price_rrc, price. Если цены нет или средств мало, заказ ждёт в очереди. При выключенном учёте проверка пропускается.'
            : 'Показывает остаток в кабинете и списания. При выбранном способе оплаты выдача заданий не зависит от остатка.'}
          checked={form.values.trackBalance}
          onChange={e => {
            form.setFieldValue('trackBalance', e.currentTarget.checked);
            if (!e.currentTarget.checked) form.setFieldValue('balanceAlertThreshold', supplier?.balanceAlertThreshold ?? '');
          }}
        />
        {form.values.trackBalance && (
          <TextInput
            label="Предупреждать при остатке, грн"
            description="Когда остаток равен этой сумме или ниже, придёт один тикет и уведомление в Telegram. Порог не блокирует заказы. Оставьте поле пустым, чтобы отключить."
            inputMode="decimal"
            placeholder="Например, 1000"
            {...form.getInputProps('balanceAlertThreshold')}
          />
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
