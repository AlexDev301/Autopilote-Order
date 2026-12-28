import { Alert, Anchor, Button, Group, JsonInput, List, Select, Stack, Switch, Text } from '@mantine/core';
import { useWindowEvent } from '@mantine/hooks';
import { modals } from '@mantine/modals';
import { IconAlertTriangle, IconDeviceFloppy, IconRestore } from '@tabler/icons-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AxiosError } from 'axios';
import { useEffect, useMemo, useState } from 'react';
import { Link, useBlocker } from 'react-router';

import { qk } from '@/api/query-keys';
import { templatesApi } from '@/api/services';
import type { SaveTemplateDto, TemplateSlot, TemplateVariantsOverview } from '@/api/types';
import { CopyJsonButton } from '@/components/ui';
import { useAuth } from '@/features/auth/auth-context';
import { TEMPLATE_EXAMPLE } from '@/features/docs/template-example';
import { getErrorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { TEMPLATE_VARIANT } from '@/lib/labels';
import { isMonitorSlot } from '@/api/types';

import { emptyTemplate, storedToDto } from './convert';

const toJson = (dto: SaveTemplateDto) => JSON.stringify(dto, null, 2);

interface ValidationIssue {
  path: string;
  message: string;
}

/** Ошибки валидации сервера по путям: forms.0.steps.2.selector → «Укажите селектор» */
function extractIssues(error: unknown): ValidationIssue[] {
  if (!(error instanceof AxiosError)) return [];
  const body = (error.response?.data as { errors?: { body?: Record<string, string[]> } } | undefined)?.errors?.body;
  return body ? Object.entries(body).flatMap(([path, msgs]) => msgs.map(message => ({ path, message }))) : [];
}

interface Props {
  supplierId?: number;
  balance?: { starter: SaveTemplateDto; save: (dto: SaveTemplateDto) => Promise<void> };
  supplierName: string;
  variant?: TemplateSlot;
  /** Текущий активный шаблон варианта (null - варианта ещё нет) */
  initial: SaveTemplateDto | null;
  overview?: TemplateVariantsOverview;
  /** Несохранённый текст (переживает переключение вкладок; сюда же кладёт шаблон ИИ-помощник) */
  draftText?: string | null;
  /** Откуда черновик (напр. «ИИ-помощник») - покажем предупреждение проверить перед сохранением */
  draftNote?: string | null;
  /** Текст изменился: null - совпадает с сохранённым */
  onTextChange?: (text: string | null) => void;
}

/**
 * JSON-редактор шаблона одного варианта.
 * Сохранение создаёт новую версию этого варианта; остальные варианты не меняются.
 */
export function TemplateEditor({
  supplierId,
  balance,
  supplierName,
  variant = 'ALWAYS',
  initial,
  overview,
  draftText,
  draftNote,
  onTextChange
}: Props) {
  const { hasRole } = useAuth();
  const isAdmin = hasRole('ADMIN');
  const queryClient = useQueryClient();
  const isNew = initial === null;

  const baseJson = useMemo(
    () => toJson(initial ?? balance?.starter ?? emptyTemplate(variant, supplierName)),
    [initial, balance?.starter, variant, supplierName]
  );
  const [text, setText] = useState(draftText ?? baseJson);
  const [parseError, setParseError] = useState<string | null>(null);
  const dirty = text !== baseJson;
  // The switch and the JSON editor share a single draft. Never rewrite invalid input.
  const draft = useMemo(() => {
    try {
      const value = JSON.parse(text) as SaveTemplateDto;
      return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
    } catch {
      return null;
    }
  }, [text]);
  useEffect(() => {
    onTextChange?.(dirty ? text : null);
  }, [text, dirty, onTextChange]);

  // Защита от потери правок: закрытие вкладки, уход со страницы и переключение варианта (?variant=)
  useWindowEvent('beforeunload', e => {
    if (dirty) e.preventDefault();
  });
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty && (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search)
  );
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    modals.openConfirmModal({
      title: 'Уйти без сохранения?',
      children: <Text size="sm">Изменения в шаблоне будут потеряны.</Text>,
      labels: { confirm: 'Уйти', cancel: 'Остаться' },
      confirmProps: { color: 'red' },
      onConfirm: () => blocker.proceed(),
      onCancel: () => blocker.reset()
    });
  }, [blocker]);

  const save = useMutation({
    mutationFn: async (dto: SaveTemplateDto) => {
      if (balance) return balance.save(dto);
      if (supplierId === undefined) throw new Error('Поставщик не выбран');
      return templatesApi.save(supplierId, variant, dto);
    },
    onSuccess: data => {
      if (!data || supplierId === undefined) return;
      queryClient.setQueryData(qk.suppliers.template(supplierId, variant), data);
      // Обзор вариантов, версии и чек-лист зависят от нового шаблона
      void queryClient.invalidateQueries({ queryKey: qk.suppliers.templates(supplierId) });
      void queryClient.invalidateQueries({ queryKey: qk.settings.checklist });
      void queryClient.invalidateQueries({ queryKey: qk.orders.all });
    },
    meta: {
      successMessage: balance
        ? 'Версия шаблона баланса сохранена'
        : `Шаблон «${TEMPLATE_VARIANT[variant].label}» сохранён как новая версия`,
      silentError: true
    }
  });
  const issues = extractIssues(save.error);

  // Новый вариант можно начать с копии другого - обычно сценарии отличаются парой страниц
  // Шаблон мониторинга копировать из шаблонов оформления нет смысла - там другие страницы
  const copySources =
    !overview || isMonitorSlot(variant) ? [] : overview.variants.filter(v => v.template && v.appliesTo !== variant);
  const startFrom = async (source: string | null) => {
    if (!source || supplierId === undefined) return;
    let dto: SaveTemplateDto = emptyTemplate(variant, supplierName);
    if (source === 'example') {
      dto = { ...TEMPLATE_EXAMPLE, name: `${supplierName} · ${TEMPLATE_VARIANT[variant].label}` };
    } else if (source !== 'blank') {
      try {
        const res = await templatesApi.get(supplierId, source as TemplateSlot);
        if (res.template) {
          dto = { ...storedToDto(res.template), name: `${supplierName} · ${TEMPLATE_VARIANT[variant].label}` };
        }
      } catch (e) {
        notify.error(e, 'Не удалось загрузить шаблон-источник');
        return;
      }
    }
    setText(toJson(dto));
    setParseError(null);
    save.reset();
  };

  const submit = () => {
    let dto: SaveTemplateDto;
    try {
      dto = JSON.parse(text) as SaveTemplateDto;
    } catch (e) {
      setParseError(e instanceof Error ? e.message : 'Некорректный JSON');
      return;
    }
    setParseError(null);
    save.mutate(dto);
  };

  return (
    <Stack gap="md">
      {draftNote && dirty && (
        <Alert variant="light" color="violet" icon={<IconAlertTriangle size={18} />}>
          {draftNote}: проверьте шаблон (вкладка «Тестер селекторов» прогонит его на HTML поставщика) и сохраните - до
          сохранения исполнитель работает по прежней версии.
        </Alert>
      )}
      {isNew && !balance && (
        <Alert variant="light" color="gray" title={`Шаблона «${TEMPLATE_VARIANT[variant].label}» ещё нет`}>
          <Stack gap="xs">
            <Text size="sm">
              Ниже - заготовка для этого варианта. Замените селекторы на реальные с сайта поставщика (DevTools → правый
              клик по полю → Copy → Copy selector) и сохраните. Как устроен шаблон -{' '}
              <Anchor component={Link} to="/docs" size="sm">
                в документации
              </Anchor>
              .
            </Text>
            {isAdmin && (
              <Select
                label="Начать с"
                w={320}
                placeholder="Заготовка"
                data={[
                  { value: 'blank', label: 'Заготовка' },
                  ...(isMonitorSlot(variant) ? [] : [{ value: 'example', label: 'Полный пример из документации' }]),
                  ...copySources.map(v => ({
                    value: v.appliesTo,
                    label: `Копия шаблона «${v.label}» (v${v.template!.version})`
                  }))
                ]}
                onChange={v => void startFrom(v)}
              />
            )}
          </Stack>
        </Alert>
      )}
      {(parseError || save.isError) && (
        <Alert color="red" variant="light" icon={<IconAlertTriangle size={18} />} title="Шаблон не сохранён">
          {parseError ?? (issues.length === 0 && getErrorMessage(save.error))}
          {issues.length > 0 && (
            <List size="sm">
              {issues.map(i => (
                <List.Item key={`${i.path}:${i.message}`}>
                  <code>{i.path || 'шаблон'}</code>: {i.message}
                </List.Item>
              ))}
            </List>
          )}
        </Alert>
      )}
      {!balance && !isMonitorSlot(variant) && (
        <Switch
          label="Требуется оплата с баланса"
          description={
            !draft
              ? 'Исправьте JSON, чтобы изменить настройку.'
              : 'Снимите галочку, если поставщик не списывает деньги при оформлении, например при наложенном платеже. Настройка действует на все заказы этого шаблона. Для проверки нужны учёт баланса и оплата с баланса в карточке поставщика.'
          }
          checked={draft?.requiresBalance !== false}
          disabled={!isAdmin || !draft || save.isPending}
          onChange={event => {
            if (!draft) return;
            setText(toJson({ ...draft, requiresBalance: event.currentTarget.checked }));
            setParseError(null);
            save.reset();
          }}
        />
      )}
      <JsonInput
        value={text}
        onChange={setText}
        autosize
        minRows={20}
        maxRows={40}
        validationError="Некорректный JSON"
        readOnly={!isAdmin}
        styles={{ input: { fontSize: 13, lineHeight: 1.55 } }}
        aria-label="JSON шаблона"
      />
      <Group justify="space-between">
        <Text size="xs" c="dimmed">
          {balance
            ? 'Каждое сохранение создаёт новую версию. Хранятся последние 20 версий.'
            : isAdmin
              ? 'Каждое сохранение - новая версия этого варианта; предыдущую можно вернуть во вкладке «Версии».'
              : 'Редактировать может только администратор.'}
        </Text>
        <Group gap="xs" ml="auto">
          <CopyJsonButton value={text} label="Копировать" size="sm" variant="default" />
          {isAdmin && (
            <>
              <Button
                variant="default"
                leftSection={<IconRestore size={16} />}
                disabled={!dirty}
                onClick={() => {
                  setText(baseJson);
                  setParseError(null);
                  save.reset();
                }}
              >
                Отменить правки
              </Button>
              <Button
                leftSection={<IconDeviceFloppy size={16} />}
                onClick={submit}
                loading={save.isPending}
                disabled={!dirty && !isNew}
              >
                {isNew ? 'Создать шаблон' : 'Сохранить версию'}
              </Button>
            </>
          )}
        </Group>
      </Group>
    </Stack>
  );
}
