import {
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Group,
  List,
  SimpleGrid,
  Skeleton,
  Space,
  Stack,
  Tabs,
  Text,
  ThemeIcon,
  Title,
  UnstyledButton
} from '@mantine/core';
import { modals } from '@mantine/modals';
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconArrowRight,
  IconBook,
  IconBook2,
  IconCircleCheck,
  IconCode,
  IconEye,
  IconHistory,
  IconListCheck,
  IconPower,
  IconSparkles,
  IconTarget,
  IconTemplate
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';

import { qk } from '@/api/query-keys';
import { suppliersApi, templatesApi } from '@/api/services';
import {
  isMonitorSlot,
  MONITOR_KINDS,
  TEMPLATE_VARIANTS,
  type Supplier,
  type TemplateSlot,
  type TemplateVariant,
  type TemplateVariantsOverview
} from '@/api/types';
import { CopyJsonButton, PageHeader, QueryError } from '@/components/ui';
import { useAuth } from '@/features/auth/auth-context';
import { TEMPLATE_VARIANT } from '@/lib/labels';

import { storedToDto } from './convert';
import classes from './SupplierTemplatePage.module.css';
import { TemplateEditor } from './TemplateEditor';
import { TemplateOverview } from './TemplateOverview';
import { TemplateReference } from './TemplateReference';
import { TemplateVersions } from './TemplateVersions';
import { TtnReplacementSettings } from './TtnReplacementSettings';
import { ApiMonitorCard } from './ApiMonitor';
import { apiMonitorActive } from './api-monitor';
import { MonitorSettings, SupplierStatuses } from './Monitoring';
import { AiAssistant } from './tools/AiAssistant';
import { SelectorTester, type TesterTarget } from './tools/SelectorTester';
import { useHtmlFragments } from './tools/use-fragments';

/** Нужен ли вариант этому поставщику (по его режиму ТТН). Универсальный нужен всегда как запасной */
function isRelevant(v: TemplateVariant, o: TemplateVariantsOverview): boolean {
  const own = o.ttnMode === 'OWN_TTN' || o.ttnMode === 'BOTH';
  const sup = o.ttnMode === 'SUPPLIER_TTN' || o.ttnMode === 'BOTH';
  if (v === 'OWN_TTN') return own;
  if (v === 'OWN_TTN_FILE') return own && o.ttnFileRequired;
  if (v === 'SUPPLIER_TTN') return sup;
  // Универсальный нужен, пока хоть один вариант отправки остаётся без шаблона
  return o.coverage.some(c => !c.template);
}

export default function SupplierTemplatePage() {
  const supplierId = Number(useParams().id);
  const [params, setParams] = useSearchParams();
  const supplier = useQuery({ queryKey: qk.suppliers.detail(supplierId), queryFn: () => suppliersApi.get(supplierId) });
  const overview = useQuery({
    queryKey: qk.suppliers.variants(supplierId),
    queryFn: () => templatesApi.variants(supplierId)
  });
  const meta = useQuery({ queryKey: qk.templatesMeta, queryFn: templatesApi.meta, staleTime: Infinity });

  // Выбранный вариант - в URL (?variant=OWN_TTN); по умолчанию первый, у которого есть шаблон
  // ?variant=STATUS / TTN - шаблоны мониторинга заказа у поставщика
  const fromUrl = params.get('variant') as TemplateSlot | null;
  const variant: TemplateSlot =
    fromUrl && ([...TEMPLATE_VARIANTS, ...MONITOR_KINDS] as string[]).includes(fromUrl)
      ? fromUrl
      : (overview.data?.variants.find(v => v.template)?.appliesTo ?? 'ALWAYS');
  const selectVariant = (v: TemplateSlot) => setParams({ variant: v }, { replace: true });

  const error = supplier.error ?? overview.error;

  return (
    <>
      <Anchor component={Link} to="/suppliers" size="sm" c="dimmed" mb="sm" display="inline-block">
        <Group gap={4}>
          <IconArrowLeft size={14} /> Поставщики
        </Group>
      </Anchor>
      <PageHeader
        title={supplier.data ? `Шаблоны · ${supplier.data.name}` : 'Шаблоны'}
        description="Сценарии оформления заказа на сайте поставщика - отдельно для каждого варианта отправки"
        icon={IconTemplate}
        actions={
          <Button component={Link} to="/docs" variant="default" leftSection={<IconBook size={16} />}>
            Документация
          </Button>
        }
      />
      {(supplier.isPending || overview.isPending) && <Skeleton h={480} radius="lg" />}
      {error && <QueryError error={error} onRetry={() => void Promise.all([supplier.refetch(), overview.refetch()])} />}
      {supplier.data && overview.data && (
        <Stack gap="lg">
          <Coverage overview={overview.data} onSelect={selectVariant} />
          <VariantTiles overview={overview.data} selected={variant} onSelect={selectVariant} />
          <MonitorTiles overview={overview.data} supplier={supplier.data} selected={variant} onSelect={selectVariant} />
          {/* key: при смене варианта панель (и редактор) создаются заново */}
          <VariantPanel
            key={variant}
            supplierId={supplierId}
            supplierName={supplier.data.name}
            supplier={supplier.data}
            variant={variant}
            overview={overview.data}
            meta={meta.data}
          />
        </Stack>
      )}
    </>
  );
}

/** Что получит исполнитель в каждом варианте отправки этого поставщика */
function Coverage({
  overview,
  onSelect
}: {
  overview: TemplateVariantsOverview;
  onSelect: (v: TemplateVariant) => void;
}) {
  return (
    <Card>
      <Title order={3} mb={4}>
        Что получит исполнитель
      </Title>
      <Text size="sm" c="dimmed" mb="md">
        Для задания берётся самый точный шаблон: отдельный под вариант отправки, иначе универсальный
      </Text>
      <Stack gap="xs">
        {overview.coverage.map(c => (
          <Group key={`${c.mode}-${c.fileRequired}`} gap="sm" wrap="nowrap">
            <ThemeIcon size={26} radius="xl" variant="light" color={c.template ? 'teal' : 'red'}>
              {c.template ? <IconCircleCheck size={16} /> : <IconAlertTriangle size={15} />}
            </ThemeIcon>
            <Text size="sm" w={190} fw={500}>
              Заказ {c.label}
            </Text>
            <IconArrowRight size={14} color="var(--mantine-color-dimmed)" />
            {c.template ? (
              <Anchor size="sm" component="button" type="button" onClick={() => onSelect(c.template!.appliesTo)}>
                шаблон «{TEMPLATE_VARIANT[c.template.appliesTo].label}», v{c.template.version}
              </Anchor>
            ) : (
              <Text size="sm" c="red">
                нет шаблона
              </Text>
            )}
          </Group>
        ))}
      </Stack>
      {overview.warnings.length > 0 && (
        <Alert color="yellow" variant="light" icon={<IconAlertTriangle size={18} />} mt="md" title="Что доделать">
          <List size="sm">
            {overview.warnings.map(w => (
              <List.Item key={w}>{w}</List.Item>
            ))}
          </List>
        </Alert>
      )}
    </Card>
  );
}

/** Карточки вариантов: какие шаблоны есть и где используются */
function VariantTiles({
  overview,
  selected,
  onSelect
}: {
  overview: TemplateVariantsOverview;
  selected: TemplateSlot;
  onSelect: (v: TemplateSlot) => void;
}) {
  return (
    <SimpleGrid cols={{ base: 1, xs: 2, lg: 4 }} spacing="sm">
      {overview.variants.map(v => {
        const relevant = isRelevant(v.appliesTo, overview);
        const status = v.template
          ? v.usedFor.length
            ? `v${v.template.version} · для заказов ${v.usedFor.join(', ')}`
            : `v${v.template.version} · сейчас не используется`
          : relevant
            ? 'нет шаблона'
            : v.appliesTo === 'ALWAYS'
              ? 'не обязателен: у всех вариантов есть свои шаблоны'
              : 'не нужен этому поставщику';
        return (
          <UnstyledButton
            key={v.appliesTo}
            className={classes.tile}
            data-active={v.appliesTo === selected || undefined}
            data-muted={(!relevant && !v.template) || undefined}
            onClick={() => onSelect(v.appliesTo)}
          >
            <Group justify="space-between" wrap="nowrap" mb={4}>
              <Text fw={600} size="sm">
                {v.label}
              </Text>
              {v.template ? (
                <Badge size="xs" color={v.usedFor.length ? 'teal' : 'gray'}>
                  {v.usedFor.length ? 'используется' : 'не используется'}
                </Badge>
              ) : null}
            </Group>
            <Text size="xs" c="dimmed" lh={1.35}>
              {TEMPLATE_VARIANT[v.appliesTo].hint}
            </Text>
            <Text size="xs" mt={8} fw={500} c={v.template ? undefined : relevant ? 'red' : 'dimmed'}>
              {status}
            </Text>
          </UnstyledButton>
        );
      })}
    </SimpleGrid>
  );
}

/** Шаблоны мониторинга: проверка статуса заказа у поставщика и поиск ТТН */
function MonitorTiles({
  overview,
  supplier,
  selected,
  onSelect
}: {
  overview: TemplateVariantsOverview;
  supplier: Supplier;
  selected: TemplateSlot;
  onSelect: (v: TemplateSlot) => void;
}) {
  // Статус и ТТН проверяет сервис через API поставщика - шаблоны мониторинга не используются
  const byApi = apiMonitorActive(supplier);
  return (
    <div>
      <Text fw={600} size="sm" mb={4}>
        Мониторинг заказа у поставщика
      </Text>
      <Text size="xs" c="dimmed" mb="xs">
        После оформления сервис проверяет заказ у поставщика по номеру - статус и ТТН: через API поставщика (если есть)
        или необязательными шаблонами, по которым работает исполнитель
      </Text>
      <ApiMonitorCard supplier={supplier} onOpenSettings={onSelect} />
      <TtnReplacementSettings key={JSON.stringify([supplier.id,supplier.ttnReplacementMode,supplier.ttnStopKeys,supplier.ttnStopCrmIds])} supplier={supplier} />
      <Space h="sm" />
      <SimpleGrid cols={{ base: 1, xs: 2, lg: 4 }} spacing="sm">
        {overview.monitors.map(m => (
          <UnstyledButton
            key={m.kind}
            className={classes.tile}
            data-active={m.kind === selected || undefined}
            data-muted={!m.template || undefined}
            onClick={() => onSelect(m.kind)}
          >
            <Group justify="space-between" wrap="nowrap" mb={4}>
              <Text fw={600} size="sm">
                {TEMPLATE_VARIANT[m.kind].label}
              </Text>
              {byApi && m.kind !== 'CANCEL' ? (
                <Badge size="xs" color="blue">
                  через API
                </Badge>
              ) : (
                m.template && (
                  <Badge size="xs" color={m.warnings.length ? 'yellow' : 'teal'}>
                    {m.warnings.length ? 'проверьте' : 'включён'}
                  </Badge>
                )
              )}
            </Group>
            <Text size="xs" c="dimmed" lh={1.35}>
              {TEMPLATE_VARIANT[m.kind].hint}
            </Text>
            <Text size="xs" mt={8} fw={500} c={m.template && (!byApi || m.kind === 'CANCEL') ? undefined : 'dimmed'}>
              {byApi && m.kind !== 'CANCEL'
                ? `шаблон не используется${m.template ? ` (v${m.template.version})` : ''}`
                : m.template
                  ? `v${m.template.version}`
                  : 'не настроен'}
            </Text>
          </UnstyledButton>
        ))}
      </SimpleGrid>
    </div>
  );
}

function VariantPanel({
  supplierId,
  supplierName,
  supplier,
  variant,
  overview,
  meta
}: {
  supplierId: number;
  supplierName: string;
  supplier: Supplier;
  variant: TemplateSlot;
  overview: TemplateVariantsOverview;
  meta?: Parameters<typeof TemplateReference>[0]['meta'];
}) {
  const { hasRole } = useAuth();
  const queryClient = useQueryClient();
  // Фрагменты HTML поставщика - общие для тестера и помощника
  const fragments = useHtmlFragments(supplierId);
  const [fragmentId, setFragmentId] = useState(fragments.fragments[0]!.id);
  const [tab, setTab] = useState<string | null>(null);
  // Несохранённый текст редактора - привязан к версии, от которой начат (после сохранения сбрасывается)
  const [draft, setDraft] = useState<{ base: string; text: string; note?: string } | null>(null);
  const [testerTarget, setTesterTarget] = useState<TesterTarget | null>(null);
  const template = useQuery({
    queryKey: qk.suppliers.template(supplierId, variant),
    queryFn: () => templatesApi.get(supplierId, variant)
  });
  const deactivate = useMutation({
    mutationFn: () => templatesApi.deactivate(supplierId, variant),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.suppliers.templates(supplierId) });
      void queryClient.invalidateQueries({ queryKey: qk.settings.checklist });
    },
    meta: { successMessage: `Шаблон «${TEMPLATE_VARIANT[variant].label}» отключён` }
  });

  const stored = template.data?.template ?? null;
  const baseKey = String(stored?.id ?? 'new');
  const draftText = draft && draft.base === baseKey ? draft.text : null;
  const onTextChange = useCallback(
    (text: string | null) =>
      setDraft(d => (text === null ? null : { base: baseKey, text, note: d?.base === baseKey ? d.note : undefined })),
    [baseKey]
  );
  // Шаблон для тестера и помощника: черновик редактора (если разбирается) или сохранённая версия
  const templateJson = useMemo(() => {
    if (draftText) {
      try {
        return JSON.parse(draftText) as unknown;
      } catch {
        /* черновик с ошибкой - берём сохранённый */
      }
    }
    return stored ? storedToDto(stored) : null;
  }, [draftText, stored]);

  if (template.isPending) return <Skeleton h={360} radius="lg" />;
  if (template.isError) return <QueryError error={template.error} onRetry={() => void template.refetch()} />;

  const confirmDeactivate = () =>
    modals.openConfirmModal({
      title: `Отключить шаблон «${TEMPLATE_VARIANT[variant].label}»?`,
      children: (
        <Text size="sm">
          {isMonitorSlot(variant)
            ? 'Исполнитель перестанет проверять заказы у поставщика по этому шаблону.'
            : variant === 'ALWAYS'
              ? 'Задания без отдельного шаблона останутся без сценария оформления.'
              : 'Задания этого варианта пойдут по универсальному шаблону (если он есть).'}{' '}
          Версии останутся в истории - любую можно снова активировать.
        </Text>
      ),
      labels: { confirm: 'Отключить', cancel: 'Отмена' },
      confirmProps: { color: 'red' },
      onConfirm: () => deactivate.mutate()
    });

  return (
    <Card>
      <Group justify="space-between" mb="md" wrap="wrap">
        <div>
          <Group gap="xs">
            <Title order={3}>{TEMPLATE_VARIANT[variant].label}</Title>
            {stored && <Badge variant="light">v{stored.version}</Badge>}
          </Group>
          <Text size="sm" c="dimmed">
            {TEMPLATE_VARIANT[variant].hint}
          </Text>
        </div>
        {stored && (
          <Group gap="xs">
            <CopyJsonButton value={storedToDto(stored)} label="Копировать сценарий" />
            {hasRole('ADMIN') && (
              <Button
                variant="subtle"
                color="red"
                size="xs"
                leftSection={<IconPower size={14} />}
                onClick={confirmDeactivate}
                loading={deactivate.isPending}
              >
                {isMonitorSlot(variant) ? 'Отключить шаблон' : 'Отключить вариант'}
              </Button>
            )}
          </Group>
        )}
      </Group>

      {stored && template.data.warnings.length > 0 && (
        <Alert color="yellow" variant="light" icon={<IconAlertTriangle size={18} />} mb="md">
          <List size="sm">
            {template.data.warnings.map(w => (
              <List.Item key={w}>{w}</List.Item>
            ))}
          </List>
        </Alert>
      )}

      {variant === 'CANCEL' && (
        <Alert mb="md" color="orange" title="Отмена при отказе покупателя">
          Включите мониторинг отказов в настройках и укажите статусы отказа в CRM. Одной причины отказа недостаточно. Во вкладке «Статусы поставщика» отметьте
          «Можно отменить» только до отправки, а «Отмена» — для подтверждённой отмены.
          Сохранение шаблона включает сценарий для новых отказов. Исполнитель проверит номер и статус
          перед кликом, затем прочитает итоговый статус. ТТН отдельно не аннулируется.
          Замените пример адреса и селекторов на данные кабинета поставщика.
        </Alert>
      )}
      {isMonitorSlot(variant) && variant !== 'CANCEL' && <MonitorSettings key={variant} supplier={supplier} kind={variant} />}
      <Tabs value={tab ?? (stored ? 'overview' : 'editor')} onChange={setTab} keepMounted={false}>
        <Tabs.List mb="md">
          <Tabs.Tab value="overview" leftSection={<IconEye size={16} />} disabled={!stored}>
            Обзор
          </Tabs.Tab>
          <Tabs.Tab value="editor" leftSection={<IconCode size={16} />}>
            Редактор
          </Tabs.Tab>
          <Tabs.Tab value="tester" leftSection={<IconTarget size={16} />}>
            Тестер селекторов
          </Tabs.Tab>
          {(variant === 'STATUS' || variant === 'CANCEL') && (
            <Tabs.Tab value="statuses" leftSection={<IconListCheck size={16} />}>
              Статусы поставщика
            </Tabs.Tab>
          )}
          {/* ИИ-помощник составляет сценарии оформления; шаблоны мониторинга - вручную */}
          {hasRole('ADMIN') && !isMonitorSlot(variant) && (
            <Tabs.Tab value="ai" leftSection={<IconSparkles size={16} />}>
              ИИ-помощник
            </Tabs.Tab>
          )}
          <Tabs.Tab value="versions" leftSection={<IconHistory size={16} />}>
            Версии
          </Tabs.Tab>
          <Tabs.Tab value="reference" leftSection={<IconBook2 size={16} />}>
            Справочник
          </Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="overview">{stored && <TemplateOverview dto={storedToDto(stored)} meta={meta} />}</Tabs.Panel>
        <Tabs.Panel value="editor">
          {/* key: после сохранения приходит новая версия - редактор пересоздаётся с текстом с сервера */}
          <TemplateEditor
            key={stored?.id ?? 'new'}
            supplierId={supplierId}
            supplierName={supplierName}
            variant={variant}
            initial={stored ? storedToDto(stored) : null}
            overview={overview}
            draftText={draftText}
            draftNote={draft?.base === baseKey ? draft.note : null}
            onTextChange={onTextChange}
          />
        </Tabs.Panel>
        <Tabs.Panel value="tester">
          <SelectorTester
            key={testerTarget ? `${testerTarget.type}:${testerTarget.selector}` : 'tester'}
            fragments={fragments}
            activeId={fragmentId}
            onActive={setFragmentId}
            templateJson={templateJson}
            initial={testerTarget}
          />
        </Tabs.Panel>
        <Tabs.Panel value="statuses">
          <SupplierStatuses supplierId={supplierId} />
        </Tabs.Panel>
        <Tabs.Panel value="ai">
          {!isMonitorSlot(variant) && (
            <AiAssistant
              supplierId={supplierId}
              variant={variant}
              fragments={fragments}
              draftText={draftText}
              templateJson={templateJson}
              onEditFragments={() => setTab('tester')}
              onOpenInEditor={json => {
                setDraft({ base: baseKey, text: json, note: 'Черновик от ИИ-помощника' });
                setTab('editor');
              }}
              onTest={t => {
                setTesterTarget(t);
                setTab('tester');
              }}
            />
          )}
        </Tabs.Panel>
        <Tabs.Panel value="versions">
          <TemplateVersions supplierId={supplierId} variant={variant} />
        </Tabs.Panel>
        <Tabs.Panel value="reference">{meta ? <TemplateReference meta={meta} /> : <Skeleton h={300} />}</Tabs.Panel>
      </Tabs>
    </Card>
  );
}
