import type { Prisma } from '@/generated/prisma/client';
import { invalidateCredentialsCache } from '@/modules/suppliers/credentials-gate';
import type { SupplierTtnMode, TemplateCondition, TemplateKind, TtnMode } from '@/generated/prisma/enums';
import { prisma } from '@/lib/prisma';
import { HttpError } from '@/shared/errors/http-error';
import { unknownSources } from './templates.meta';
import type { SaveTemplateDto, StepInput } from './templates.schema';

const include = {
  supplierForms: {
    orderBy: { sortOrder: 'asc' as const },
    include: { supplierFormSelector: { orderBy: { sortOrder: 'asc' as const } } }
  },
  popups: { orderBy: { sortOrder: 'asc' as const } }
} satisfies Prisma.SupplierTemplateInclude;

export type TemplateFull = Prisma.SupplierTemplateGetPayload<{ include: typeof include }>;

/** Применимо ли условие к режиму ТТН */
export function conditionMatches(cond: TemplateCondition, mode: TtnMode | null, fileRequired: boolean) {
  switch (cond) {
    case 'ALWAYS':
      return true;
    case 'OWN_TTN':
      return mode === 'OWN_TTN';
    case 'OWN_TTN_FILE':
      return mode === 'OWN_TTN' && fileRequired;
    case 'SUPPLIER_TTN':
      return mode === 'SUPPLIER_TTN';
  }
}

type SelectorRow = TemplateFull['supplierForms'][number]['supplierFormSelector'][number];
export type SelectorNode = SelectorRow & { steps?: SelectorNode[] };

/** Шаги страницы хранятся плоско (parentId - ссылка на блок); наружу - деревом: блок.steps = вложенные шаги */
export function selectorTree(rows: SelectorRow[]): SelectorNode[] {
  const byParent = new Map<number | null, SelectorRow[]>();
  for (const r of rows) {
    const k = r.parentId ?? null;
    if (!byParent.has(k)) byParent.set(k, []);
    byParent.get(k)!.push(r);
  }
  const build = (parent: number | null): SelectorNode[] =>
    (byParent.get(parent) ?? [])
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map(r => {
        const children = build(r.id);
        return children.length ? { ...r, steps: children } : r;
      });
  return build(null);
}

/** Наружу - в формате, удобном для конструктора (forms/steps, блоки с вложенными steps) */
function present(t: TemplateFull) {
  const { supplierForms, ...rest } = t;
  return {
    ...rest,
    forms: supplierForms.map(({ supplierFormSelector, ...f }) => ({ ...f, steps: selectorTree(supplierFormSelector) }))
  };
}

/** Все шаги, включая вложенные в блоки */
function flatSteps(steps: StepInput[]): StepInput[] {
  return steps.flatMap(s => [s, ...flatSteps(s.steps ?? [])]);
}

const MAX_DEPTH = 4;
function depth(steps: StepInput[]): number {
  return steps.reduce((m, s) => Math.max(m, 1 + depth(s.steps ?? [])), 0);
}

/** Шаги страницы: сначала шаг, потом его вложенные (с parentId) - рекурсивно */
async function createSteps(tx: Prisma.TransactionClient, formId: number, steps: StepInput[], parentId: number | null) {
  for (const [si, s] of steps.entries()) {
    const row = await tx.supplierFormSelector.create({
      data: {
        supplierFormId: formId,
        parentId,
        name: s.name,
        fieldKey: s.fieldKey,
        action: s.action,
        selectorType: s.selectorType,
        selector: s.selector,
        valueSource: s.valueSource,
        value: s.value,
        options: s.options as Prisma.InputJsonValue | undefined,
        condition: s.condition,
        required: s.required,
        waitAfterMs: s.waitAfterMs,
        timeoutMs: s.timeoutMs,
        waitBeforeMs: s.waitBeforeMs,
        attempts: s.attempts,
        retryDelayMs: s.retryDelayMs,
        screenshot: s.screenshot,
        description: s.description,
        sortOrder: si
      }
    });
    if (s.steps?.length) await createSteps(tx, formId, s.steps, row.id);
  }
}

async function supplierOrThrow(supplierId: number) {
  const s = await prisma.supplier.findUnique({ where: { id: supplierId } });
  if (!s) throw HttpError.notFound('Supplier not found');
  return s;
}

// ── Варианты шаблонов ───────────────────────────────────────────────────────
// У поставщика может быть несколько сценариев оформления, например:
//   «по нашей ТТН» - вписываем номер ТТН и (если нужно) загружаем PDF;
//   «ТТН поставщика» - вводим адрес получателя, заказ без ТТН, потом ждём ТТН от поставщика.
// Каждый сценарий - отдельный шаблон с appliesTo. Универсальный (ALWAYS) - запасной для всех вариантов.

export const TEMPLATE_VARIANTS: TemplateCondition[] = ['ALWAYS', 'OWN_TTN', 'OWN_TTN_FILE', 'SUPPLIER_TTN'];

/** Виды шаблонов: оформление и мониторинг заказа у поставщика */
export const KIND_LABELS: Record<TemplateKind, string> = {
  ORDER: 'Оформление заказа',
  CANCEL: 'Отмена заказа',
  STATUS: 'Статус заказа у поставщика',
  TTN: 'Ожидание ТТН поставщика'
};
/** Какое поле должен прочитать шаблон мониторинга (READ с fieldKey) */
export const MONITOR_FIELD: Record<Exclude<TemplateKind, 'ORDER'>, string> = { CANCEL: 'supplierStatus', STATUS: 'supplierStatus', TTN: 'ttnNumber' };

export const VARIANT_LABELS: Record<TemplateCondition, string> = {
  ALWAYS: 'Универсальный',
  OWN_TTN: 'По нашей ТТН',
  OWN_TTN_FILE: 'По нашей ТТН + PDF',
  SUPPLIER_TTN: 'ТТН поставщика'
};

/**
 * В каком порядке искать шаблон для задания: от самого точного варианта к универсальному.
 * Пример: наша ТТН и поставщику нужен PDF → OWN_TTN_FILE, затем OWN_TTN, затем ALWAYS.
 */
export function variantChain(mode: TtnMode | null, fileRequired: boolean): TemplateCondition[] {
  if (mode === 'OWN_TTN') return fileRequired ? ['OWN_TTN_FILE', 'OWN_TTN', 'ALWAYS'] : ['OWN_TTN', 'ALWAYS'];
  if (mode === 'SUPPLIER_TTN') return ['SUPPLIER_TTN', 'ALWAYS'];
  return ['ALWAYS'];
}

/** Выбрать шаблон из активных по цепочке вариантов (чистая функция - удобно для чек-листа и тестов) */
export function pickForMode<T extends { appliesTo: TemplateCondition }>(active: T[], mode: TtnMode | null, fileRequired: boolean): T | null {
  for (const v of variantChain(mode, fileRequired)) {
    const t = active.find(a => a.appliesTo === v);
    if (t) return t;
  }
  return null;
}

/** Варианты отправки, которые реально бывают у поставщика (по его режиму ТТН) */
export function supplierModes(mode: SupplierTtnMode, fileRequired: boolean): { mode: TtnMode; file: boolean; label: string }[] {
  const own = { mode: 'OWN_TTN' as const, file: fileRequired, label: fileRequired ? 'по нашей ТТН + PDF' : 'по нашей ТТН' };
  const sup = { mode: 'SUPPLIER_TTN' as const, file: false, label: 'ТТН поставщика' };
  if (mode === 'OWN_TTN') return [own];
  if (mode === 'SUPPLIER_TTN') return [sup];
  return [own, sup];
}

async function findAllActive(supplierId: number) {
  return prisma.supplierTemplate.findMany({
    where: { supplierId, kind: 'ORDER', isActive: true },
    orderBy: { version: 'desc' },
    include
  });
}

/** Активный шаблон конкретного варианта (или шаблон мониторинга: kind STATUS / TTN) */
export async function findActive(supplierId: number, appliesTo: TemplateCondition = 'ALWAYS', kind: TemplateKind = 'ORDER') {
  return prisma.supplierTemplate.findFirst({
    where: { supplierId, kind, appliesTo, isActive: true },
    orderBy: { version: 'desc' },
    include
  });
}

/** Шаблон для задания: самый точный активный вариант под режим ТТН задания */
export async function findForOrder(supplierId: number, mode: TtnMode | null, fileRequired: boolean) {
  const chain = variantChain(mode, fileRequired);
  const active = await prisma.supplierTemplate.findMany({
    where: { supplierId, kind: 'ORDER', isActive: true, appliesTo: { in: chain } },
    orderBy: { version: 'desc' },
    include
  });
  return pickForMode(active, mode, fileRequired);
}

/** Активный шаблон варианта + предупреждения именно для него */
export async function getActive(supplierId: number, appliesTo: TemplateCondition = 'ALWAYS', kind: TemplateKind = 'ORDER') {
  const supplier = await supplierOrThrow(supplierId);
  if (kind !== 'ORDER') {
    const t = await findActive(supplierId, 'ALWAYS', kind);
    return { appliesTo: 'ALWAYS' as const, kind, template: t ? present(t) : null, warnings: t ? validateMonitor(t, kind) : [`Шаблона «${KIND_LABELS[kind]}» нет`] };
  }
  const active = await findAllActive(supplierId);
  const t = active.find(a => a.appliesTo === appliesTo) ?? null;
  return {
    appliesTo,
    kind,
    template: t ? present(t) : null,
    warnings: t ? validateTemplate(t, active, supplier.ttnMode, supplier.ttnFileRequired) : [`Шаблона «${VARIANT_LABELS[appliesTo]}» нет`]
  };
}

/**
 * Обзор всех вариантов поставщика: какие шаблоны есть, какой из них BAS получит в каждом
 * варианте отправки и чего не хватает.
 */
export async function getVariants(supplierId: number) {
  const supplier = await supplierOrThrow(supplierId);
  const active = await findAllActive(supplierId);
  const modes = supplierModes(supplier.ttnMode, supplier.ttnFileRequired);

  const coverage = modes.map(m => {
    const t = pickForMode(active, m.mode, m.file);
    return {
      mode: m.mode,
      fileRequired: m.file,
      label: m.label,
      template: t ? { id: t.id, name: t.name, version: t.version, appliesTo: t.appliesTo } : null
    };
  });

  const variants = TEMPLATE_VARIANTS.map(v => {
    const t = active.find(a => a.appliesTo === v);
    return {
      appliesTo: v,
      label: VARIANT_LABELS[v],
      template: t ? { id: t.id, name: t.name, version: t.version, createdAt: t.createdAt } : null,
      // Для каких вариантов отправки этого поставщика BAS получит именно этот шаблон
      usedFor: t ? coverage.filter(c => c.template?.id === t.id).map(c => c.label) : []
    };
  });

  // Шаблоны мониторинга заказа у поставщика (не зависят от варианта отправки)
  const monitors = await Promise.all(
    (['STATUS', 'TTN', 'CANCEL'] as const).map(async kind => {
      const t = await findActive(supplierId, 'ALWAYS', kind);
      return {
        kind,
        label: KIND_LABELS[kind],
        template: t ? { id: t.id, name: t.name, version: t.version, createdAt: t.createdAt } : null,
        warnings: t ? validateMonitor(t, kind) : []
      };
    })
  );

  return {
    ttnMode: supplier.ttnMode,
    ttnFileRequired: supplier.ttnFileRequired,
    variants,
    monitors,
    coverage,
    warnings: validate(active, supplier.ttnMode, supplier.ttnFileRequired)
  };
}

/** Все строки внутри options шага (для проверки {{переменных}}) */
function optionStrings(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.flatMap(optionStrings);
  if (v && typeof v === 'object') return Object.values(v).flatMap(optionStrings);
  return [];
}

/** Проверки, которых нет в схеме: неизвестные {{переменные}} и слишком глубокая вложенность блоков */
export function semanticErrors(dto: SaveTemplateDto): string[] {
  const errors: string[] = [];
  const bad = unknownSources(
    dto.commentTemplate,
    dto.searchUrlTemplate,
    dto.searchQueryTemplate,
    ...dto.forms.flatMap(f => [
      f.urlPattern,
      // В options - селекторы expect / check, сверки корзины, times у REPEAT
      ...flatSteps(f.steps).flatMap(s => [s.value, s.selector, ...optionStrings(s.options)])
    ])
  );
  if (bad.length) errors.push(`Неизвестные переменные в шаблоне: ${bad.map(b => `{{${b}}}`).join(', ')}`);
  const deep = dto.forms.find(f => depth(f.steps) > MAX_DEPTH);
  if (deep) errors.push(`Страница «${deep.name}»: блоки вложены глубже ${MAX_DEPTH} уровней`);
  return errors;
}

/**
 * Сохранение = новая версия шаблона (старые остаются для отката).
 * Конструктор отправляет шаблон целиком.
 */
export async function save(supplierId: number, dto: SaveTemplateDto, userId?: number) {
  // Шаблон мог начать / перестать входить по логину - причина «нет доступов» пересчитается
  invalidateCredentialsCache();
  const supplier = await supplierOrThrow(supplierId);
  const appliesTo = dto.appliesTo;
  const kind = dto.kind;

  const problems = semanticErrors(dto);
  if (problems.length) throw HttpError.badRequest(problems.join('; '));

  const saved = await prisma.$transaction(async tx => {
    // Версии и активная версия - в пределах варианта: шаблон «по нашей ТТН» не выключает «ТТН поставщика»
    const last = await tx.supplierTemplate.findFirst({ where: { supplierId, kind, appliesTo }, orderBy: { version: 'desc' } });
    await tx.supplierTemplate.updateMany({ where: { supplierId, kind, appliesTo, isActive: true }, data: { isActive: false } });
    const created = await tx.supplierTemplate.create({
      data: {
        supplierId,
        kind,
        appliesTo,
        name: dto.name ?? last?.name ?? `${kind === 'ORDER' ? VARIANT_LABELS[appliesTo] : KIND_LABELS[kind]} · ${supplier.name ?? supplierId}`,
        version: (last?.version ?? 0) + 1,
        isActive: true,
        requiresBalance: kind !== 'ORDER' || (dto.requiresBalance ?? true),
        commentTemplate: dto.commentTemplate ?? null,
        searchStartUrl: dto.searchStartUrl ?? null,
        searchUrlTemplate: dto.searchUrlTemplate ?? null,
        searchQueryTemplate: dto.searchQueryTemplate ?? null,
        createdById: userId,
        popups: {
          create: dto.popups.map((p, pi) => ({
            name: p.name,
            selectorType: p.selectorType,
            selector: p.selector,
            closeSelector: p.closeSelector,
            closeKey: p.closeKey,
            pageTypes: p.pageTypes,
            waitAfterMs: p.waitAfterMs,
            appearTimeoutMs: p.appearTimeoutMs,
            description: p.description,
            sortOrder: pi
          }))
        },
        supplierForms: {
          create: dto.forms.map((f, fi) => ({
            name: f.name,
            pageType: f.pageType,
            urlPattern: f.urlPattern,
            condition: f.condition,
            description: f.description,
            sortOrder: fi
          }))
        }
      },
      include: { supplierForms: { orderBy: { sortOrder: 'asc' } } }
    });
    // Шаги - отдельно: у вложенных в блок шагов нужен ID родителя
    for (const [fi, f] of dto.forms.entries()) await createSteps(tx, created.supplierForms[fi]!.id, f.steps, null);
    return tx.supplierTemplate.findUniqueOrThrow({ where: { id: created.id }, include });
  });

  if (kind !== 'ORDER') return { appliesTo, kind, template: present(saved), warnings: validateMonitor(saved, kind) };
  const active = await findAllActive(supplierId);
  return {
    appliesTo,
    kind,
    template: present(saved),
    warnings: validateTemplate(saved, active, supplier.ttnMode, supplier.ttnFileRequired)
  };
}

/**
 * Проверка шаблона мониторинга: он должен прочитать нужное поле (READ с fieldKey) и найти заказ
 * по номеру у поставщика ({{order.supplierOrderId}}) - иначе исполнитель не поймёт, какой заказ смотреть.
 */
export function validateMonitor(t: TemplateFull, kind: Exclude<TemplateKind, 'ORDER'>): string[] {
  const w: string[] = [];
  const steps = t.supplierForms.flatMap(f => f.supplierFormSelector);
  const field = MONITOR_FIELD[kind];
  if (!steps.some(s => s.action === 'READ' && s.fieldKey === field)) {
    w.push(`Нет шага READ с fieldKey «${field}»: исполнителю нечего вернуть`);
  }
  const texts = [
    ...t.supplierForms.map(f => f.urlPattern ?? ''),
    ...steps.flatMap(s => [s.selector, s.value ?? '', s.valueSource ?? '', JSON.stringify(s.options ?? '')])
  ];
  if (!texts.some(x => x.includes('order.supplierOrderId'))) {
    w.push('Шаблон не использует номер заказа у поставщика ({{order.supplierOrderId}}): исполнитель не найдёт нужный заказ');
  }
  return w;
}

/** История версий: всех вариантов или одного (appliesTo); kind - вид шаблона (по умолчанию все) */
export async function listVersions(supplierId: number, appliesTo?: TemplateCondition, kind?: TemplateKind) {
  await supplierOrThrow(supplierId);
  return prisma.supplierTemplate.findMany({
    where: { supplierId, ...(appliesTo && { appliesTo }), ...(kind && { kind }) },
    orderBy: [{ kind: 'asc' }, { appliesTo: 'asc' }, { version: 'desc' }],
    select: {
      id: true,
      name: true,
      kind: true,
      appliesTo: true,
      version: true,
      isActive: true,
      createdAt: true,
      createdById: true,
      _count: { select: { supplierForms: true, popups: true } }
    }
  });
}

export async function getVersion(supplierId: number, templateId: number) {
  const t = await prisma.supplierTemplate.findFirst({ where: { id: templateId, supplierId }, include });
  if (!t) throw HttpError.notFound('Template version not found');
  return present(t);
}

/**
 * Удалить версии шаблона. Активные (по которым сейчас работает BAS) не удаляются - их пропускаем.
 * Страницы, шаги и окна версии удаляются каскадом.
 */
export async function deleteVersions(supplierId: number, ids: number[]) {
  await supplierOrThrow(supplierId);
  const found = await prisma.supplierTemplate.findMany({
    where: { supplierId, id: { in: ids } },
    select: { id: true, isActive: true }
  });
  const removable = found.filter(t => !t.isActive).map(t => t.id);
  const { count } = await prisma.supplierTemplate.deleteMany({
    where: { supplierId, id: { in: removable }, isActive: false }
  });
  return {
    deleted: count,
    skippedActive: found.filter(t => t.isActive).map(t => t.id),
    notFound: ids.filter(id => !found.some(t => t.id === id))
  };
}

/** Удалить одну версию: активную нельзя (сначала активируйте другую или отключите вариант) */
export async function deleteVersion(supplierId: number, templateId: number) {
  const t = await prisma.supplierTemplate.findFirst({ where: { id: templateId, supplierId } });
  if (!t) throw HttpError.notFound('Template version not found');
  if (t.isActive) throw HttpError.conflict('Активную версию удалить нельзя: сначала активируйте другую');
  await prisma.supplierTemplate.delete({ where: { id: t.id } });
  return { deleted: 1 };
}

/** Почистить историю: в каждом варианте (или в одном) оставить активную и keepLast последних неактивных */
export async function cleanupVersions(supplierId: number, keepLast: number, appliesTo?: TemplateCondition, kind?: TemplateKind) {
  await supplierOrThrow(supplierId);
  const all = await prisma.supplierTemplate.findMany({
    where: { supplierId, isActive: false, ...(appliesTo && { appliesTo }), ...(kind && { kind }) },
    orderBy: [{ kind: 'asc' }, { appliesTo: 'asc' }, { version: 'desc' }],
    select: { id: true, appliesTo: true, kind: true }
  });
  const seen = new Map<string, number>();
  const ids: number[] = [];
  for (const t of all) {
    // Версии считаются отдельно для каждого вида и варианта
    const key = `${t.kind}:${t.appliesTo}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    if (n > keepLast) ids.push(t.id);
  }
  if (!ids.length) return { deleted: 0 };
  const { count } = await prisma.supplierTemplate.deleteMany({ where: { id: { in: ids }, isActive: false } });
  return { deleted: count };
}

/** Откат на старую версию (в пределах её варианта) */
export async function activate(supplierId: number, templateId: number) {
  // Шаблон мог начать / перестать входить по логину - причина «нет доступов» пересчитается
  invalidateCredentialsCache();
  const t = await prisma.supplierTemplate.findFirst({ where: { id: templateId, supplierId } });
  if (!t) throw HttpError.notFound('Template version not found');
  await prisma.$transaction([
    prisma.supplierTemplate.updateMany({ where: { supplierId, kind: t.kind, appliesTo: t.appliesTo, isActive: true }, data: { isActive: false } }),
    prisma.supplierTemplate.update({ where: { id: templateId }, data: { isActive: true } })
  ]);
  return getActive(supplierId, t.appliesTo, t.kind);
}

/**
 * Отключить вариант целиком (например, отдельный шаблон больше не нужен - хватит универсального).
 * Версии остаются в истории, их можно снова активировать.
 */
export async function deactivateVariant(supplierId: number, appliesTo: TemplateCondition, kind: TemplateKind = 'ORDER') {
  await supplierOrThrow(supplierId);
  await prisma.supplierTemplate.updateMany({ where: { supplierId, kind, appliesTo, isActive: true }, data: { isActive: false } });
  return getVariants(supplierId);
}

/**
 * Проверка всех активных шаблонов поставщика под его режим ТТН: для каждого варианта отправки
 * находим шаблон, который получит BAS, и проверяем его. Возвращает предупреждения
 * (сохранять можно и с ними - например, шаблон заполняется постепенно).
 */
export function validate(active: TemplateFull[], mode: SupplierTtnMode, fileRequired: boolean): string[] {
  const modes = supplierModes(mode, fileRequired);
  if (!active.length) return ['У поставщика нет шаблона - исполнитель не знает, как оформить заказ'];

  const resolved = modes.map(m => ({ ...m, t: pickForMode(active, m.mode, m.file) }));
  const several = modes.length > 1;
  const w: string[] = [];
  for (const r of resolved) {
    if (!r.t) {
      w.push(
        `Нет шаблона для варианта «${r.label}»: создайте шаблон «${VARIANT_LABELS[variantChain(r.mode, r.file)[0]!]}» или универсальный`
      );
    }
  }
  // Проверки содержимого; если оба варианта делит один шаблон - общие предупреждения один раз
  const checks = resolved.filter(r => r.t).map(r => ({ ...r, warnings: validateMode(r.t!, r.mode, r.file) }));
  if (several && checks.length === 2 && checks[0]!.t!.id === checks[1]!.t!.id) {
    const [own, sup] = [checks[0]!.warnings, checks[1]!.warnings];
    w.push(
      ...own.filter(x => sup.includes(x)),
      ...own.filter(x => !sup.includes(x)).map(x => `[по нашей ТТН] ${x}`),
      ...sup.filter(x => !own.includes(x)).map(x => `[ТТН поставщика] ${x}`)
    );
    // Один шаблон на оба варианта: на сайте вариант выбирается шагами с условиями OWN_TTN и SUPPLIER_TTN
    const t = checks[0]!.t!;
    const conds = t.supplierForms.flatMap(f => [f.condition, ...f.supplierFormSelector.map(s => s.condition)]);
    if (!conds.some(c => c === 'OWN_TTN' || c === 'OWN_TTN_FILE') || !conds.includes('SUPPLIER_TTN')) {
      w.push(
        'Поставщик принимает оба варианта, а шаблон один: добавьте шаги выбора варианта с условиями OWN_TTN и SUPPLIER_TTN - или заведите отдельные шаблоны «По нашей ТТН» и «ТТН поставщика»'
      );
    }
  } else {
    for (const c of checks) w.push(...c.warnings.map(x => (several ? `[${c.mode === 'OWN_TTN' ? 'по нашей ТТН' : 'ТТН поставщика'}] ${x}` : x)));
  }
  return w;
}

/** Предупреждения для одного шаблона: в каких вариантах он используется и чего в нём не хватает */
function validateTemplate(t: TemplateFull, active: TemplateFull[], mode: SupplierTtnMode, fileRequired: boolean): string[] {
  const serves = supplierModes(mode, fileRequired).filter(m => pickForMode(active, m.mode, m.file)?.id === t.id);
  if (!serves.length) {
    return [
      t.appliesTo === 'ALWAYS'
        ? 'Универсальный шаблон сейчас не используется: для всех вариантов отправки есть отдельные шаблоны'
        : `Шаблон «${VARIANT_LABELS[t.appliesTo]}» сейчас не используется: у поставщика режим ТТН «${mode}»${t.appliesTo === 'OWN_TTN_FILE' && !fileRequired ? ' без PDF' : ''}`
    ];
  }
  // Проверяем ровно в тех вариантах, где BAS получит этот шаблон
  return validate([t], mode === 'BOTH' && serves.length === 1 ? serves[0]!.mode : mode, fileRequired).map(x =>
    serves.length === 1 && mode === 'BOTH' ? `[${serves[0]!.label}] ${x}` : x
  );
}

function validateMode(t: TemplateFull, mode: TtnMode, fileRequired: boolean): string[] {
  const w: string[] = [];
  const ownFile = mode === 'OWN_TTN' && fileRequired;

  // Только то, что реально выполнится в текущем режиме
  const forms = t.supplierForms.filter(f => conditionMatches(f.condition, mode, ownFile));
  const steps = forms.flatMap(f =>
    f.supplierFormSelector.filter(s => conditionMatches(s.condition, mode, ownFile)).map(s => ({ ...s, pageType: f.pageType }))
  );
  const has = (pred: (s: (typeof steps)[number]) => boolean) => steps.some(pred);

  if (!forms.some(f => f.pageType === 'CHECKOUT')) w.push('Нет страницы «Оформление заказа» (CHECKOUT)');
  const productByUrl = forms.some(f => f.pageType === 'PRODUCT' && /\{\{\s*(item|search)\./.test(f.urlPattern ?? ''));
  if (!t.searchStartUrl && !t.searchUrlTemplate && !forms.some(f => f.pageType === 'SEARCH') && !productByUrl) {
    w.push('Не задан поиск товара: стартовая ссылка, URL поиска или страница SEARCH');
  }
  if (forms.some(f => f.pageType === 'SEARCH') && !t.searchStartUrl && !t.searchUrlTemplate && !forms.some(f => f.pageType === 'SEARCH' && f.urlPattern)) {
    w.push('Страница поиска без ссылки: задайте стартовую ссылку поиска (searchStartUrl)');
  }

  // Количество и цена продажи: значение источника или {{переменная}} в value
  const usesSource = (src: string) =>
    has(s => s.valueSource === src || new RegExp(`\\{\\{\\s*${src.replace('.', '\\.')}\\s*\\}\\}`).test(s.value ?? ''));
  if (!usesSource('item.quantity')) {
    w.push('Нет шага с количеством товара (item.quantity): если в заказе 2 шт. и больше, у поставщика оформится 1');
  }

  if (mode === 'OWN_TTN') {
    if (!has(s => s.valueSource === 'ttn.number' || /\{\{\s*ttn\.number\s*\}\}/.test(s.value ?? ''))) {
      w.push('Отправка по нашей ТТН: нет поля для номера ТТН (valueSource ttn.number)');
    }
    if (fileRequired && !has(s => s.action === 'UPLOAD' && s.valueSource === 'ttn.fileUrl')) {
      w.push('Поставщику нужен PDF ТТН: нет шага UPLOAD с ttn.fileUrl');
    }
    if (!fileRequired && has(s => s.action === 'UPLOAD' && s.valueSource === 'ttn.fileUrl')) {
      w.push('Есть загрузка PDF ТТН, но у поставщика выбрано «только номер» - PDF не будет скачан (поставьте условие OWN_TTN_FILE)');
    }
  } else {
    if (!has(s => (s.valueSource ?? '').startsWith('recipient.'))) w.push('ТТН создаёт поставщик: нет полей получателя (recipient.*)');
    if (!has(s => (s.valueSource ?? '').startsWith('delivery.'))) w.push('ТТН создаёт поставщик: нет полей доставки (delivery.*)');
    if (!usesSource('item.price') && !usesSource('item.total')) {
      w.push(
        'ТТН создаёт поставщик: не передаётся цена продажи (item.price или item.total) - поставщик не узнает, на какую сумму оформлять наложенный платёж'
      );
    }
    if (!has(s => s.action === 'READ' && /ttn/i.test(s.fieldKey ?? ''))) {
      w.push('ТТН создаёт поставщик: нет шага READ для ТТН поставщика (fieldKey ttnNumber) - исполнитель не сможет её прочитать');
    }
  }
  if (!has(s => s.action === 'READ' && /supplierOrderId/i.test(s.fieldKey ?? ''))) {
    w.push('Нет шага READ с fieldKey supplierOrderId - номер заказа у поставщика не будет сохранён');
  }
  if (forms.some(f => f.pageType === 'LOGIN') && !has(s => s.valueSource === 'credentials.password')) {
    w.push('Страница входа без поля пароля (credentials.password)');
  }
  return w;
}
