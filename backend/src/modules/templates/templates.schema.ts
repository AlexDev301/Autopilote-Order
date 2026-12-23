import { z } from 'zod';
import { MONEY_SOURCES, VALUE_SOURCES } from './templates.meta';
import { httpUrl } from '@/shared/schemas/url.schema';

const condition = z.enum(['ALWAYS', 'OWN_TTN', 'OWN_TTN_FILE', 'SUPPLIER_TTN']).default('ALWAYS');

/** Действия-блоки: содержат вложенные шаги (steps) */
export const BLOCK_ACTIONS = ['REPEAT', 'IF', 'FOR_EACH_ITEM'] as const;
const NO_SELECTOR_ACTIONS = ['REPEAT', 'IF'];

/**
 * Проверка на странице во время работы BAS (для REPEAT и IF):
 *   EXISTS / NOT_EXISTS - элемент есть / нет; COUNT - сравнить число элементов; VAR - сравнить переменную ({{vars.x}})
 */
export const checkSchema = z
  .object({
    type: z.enum(['EXISTS', 'NOT_EXISTS', 'COUNT', 'VAR']),
    selectorType: z.enum(['CSS', 'XPATH']).default('CSS'),
    selector: z.string().trim().min(1).max(2000).optional(),
    var: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/, 'Имя переменной: латиница, цифры, _').optional(),
    op: z.enum(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains']).default('eq'),
    value: z.union([z.string().max(500), z.number()]).optional(),
    // Ждать до N мс, пока условие станет верным (элемент появится / исчезнет); 0 - проверить сразу
    waitMs: z.int().min(0).max(120_000).default(0)
  })
  .refine(c => c.type === 'VAR' || c.selector, { message: 'Для EXISTS / NOT_EXISTS / COUNT нужен selector', path: ['selector'] })
  .refine(c => c.type !== 'VAR' || c.var, { message: 'Для VAR нужно имя переменной (var)', path: ['var'] })
  .refine(c => !['COUNT', 'VAR'].includes(c.type) || c.value !== undefined, { message: 'Для COUNT / VAR нужно value', path: ['value'] });

/** Условие, известное заранее (проверяет сервис при сборке плана, BAS получает только нужные шаги) */
const whenSchema = z.object({
  // Служба доставки заказа: "method:<ID в CRM>" или "group:<ключ группы>" (Настройки → Группы доставки и оплаты)
  delivery: z.array(z.string().regex(/^(method:\d+|group:[a-z0-9_-]+)$/, 'Формат: method:<ID> или group:<ключ>')).max(50).optional(),
  // Способ оплаты заказа - так же
  payment: z.array(z.string().regex(/^(method:\d+|group:[a-z0-9_-]+)$/, 'Формат: method:<ID> или group:<ключ>')).max(50).optional(),
  // Оплата поставщику (настройка поставщика)
  supplierPayment: z.array(z.enum(['NONE', 'BALANCE', 'REQUISITES'])).max(3).optional(),
  // Вид доставки из заявки: BRANCH - отделение, DOORS - адресная (курьер), POSTOMAT - почтомат, UNKNOWN - не понятно
  deliveryKind: z.array(z.enum(['BRANCH', 'DOORS', 'POSTOMAT', 'UNKNOWN'])).max(4).optional(),
  // Значения, которые должны быть заполнены (источники, напр. "delivery.branchName"): нет значения - блок не выполняется
  filled: z
    .array(z.string().refine(v => Boolean(VALUE_SOURCES[v]), 'Неизвестный источник значения (см. GET /api/templates/meta)'))
    .max(10)
    .optional(),
  // true - выполнить, когда условие НЕ выполняется
  not: z.boolean().default(false)
});

const varName = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/, 'Имя переменной: латиница, цифры, _ (до 40 символов)');

/** Настройки по действию: проверяются отдельно, чтобы ошибка указывала на конкретное поле */
const optionsByAction: Partial<Record<string, z.ZodType>> = {
  // autocomplete: false - только ввести текст, подсказку НЕ выбирать (её выбирают следующие шаги по точному условию,
  // например город по названию + типу + области). По умолчанию исполнитель выбирает совпадающую подсказку сам
  FILL: z.looseObject({ autocomplete: z.boolean().optional() }),
  // failReason - шаг-остановка («ОШИБКА: …», ждёт несуществующий #autoorder-stop-order): не удался - это не поломка сайта,
  // а причина. OUT_OF_STOCK / NOT_FOUND / PRICE_CHANGED - исполнитель шлёт unavailable по текущему товару;
  // OTHER - placement {success:false, reason:"OTHER"}. Без failReason - как раньше (template-mismatch, SITE_CHANGED)
  WAIT_FOR: z.looseObject({ failReason: z.enum(['OUT_OF_STOCK', 'NOT_FOUND', 'PRICE_CHANGED', 'PAYMENT_METHOD_MISMATCH', 'OTHER']).optional() }),
  READ: z.looseObject({ var: varName.optional(), report: z.boolean().optional() }),
  COUNT: z.looseObject({ var: varName, report: z.boolean().optional() }),
  REPEAT: z.looseObject({
    // TIMES - N раз (число или {{vars.x}}); WHILE - пока проверка верна (проверка перед проходом); UNTIL - до тех пор, пока проверка не станет верной (после прохода)
    mode: z.enum(['TIMES', 'WHILE', 'UNTIL']),
    times: z.union([z.int().min(0).max(500), z.string().regex(/^\{\{\s*vars\.[a-zA-Z][a-zA-Z0-9_]*\s*\}\}$/, 'times: число или {{vars.имя}}')]).optional(),
    check: checkSchema.optional(),
    // Лимит проходов - защита от бесконечного цикла
    maxIterations: z.int().min(1).max(500).default(20),
    // Лимит исчерпан, а условие не выполнено: true - ошибка (шаг не удался), false - идти дальше
    failOnLimit: z.boolean().default(true)
  })
    .refine(o => o.mode !== 'TIMES' || o.times !== undefined, { message: 'Для TIMES укажите times', path: ['times'] })
    .refine(o => o.mode === 'TIMES' || o.check, { message: 'Для WHILE / UNTIL укажите check', path: ['check'] }),
  IF: z.looseObject({ when: whenSchema.optional(), check: checkSchema.optional() })
    .refine(o => o.when || o.check, { message: 'Укажите when (доставка / оплата / оплата поставщику) и/или check (проверка на странице)', path: ['when'] }),
  FOR_EACH_ITEM: z.looseObject({
    // Как найти строку товара среди элементов selector: по артикулу (без приставки), названию или номеру позиции
    match: z.enum(['SKU', 'NAME', 'INDEX']).default('SKU'),
    // Где внутри строки искать артикул / название (по умолчанию - весь текст строки)
    matchSelector: z.string().trim().min(1).max(2000).optional()
  }),
  VERIFY_CART: z.looseObject({
    matchBy: z.enum(['SKU', 'NAME']).default('SKU'),
    // Где внутри строки корзины артикул / название / количество
    skuSelector: z.string().trim().min(1).max(2000).optional(),
    nameSelector: z.string().trim().min(1).max(2000).optional(),
    qtySelector: z.string().trim().min(1).max(2000).optional(),
    // Сверять ли количество (по умолчанию - только состав)
    checkQuantity: z.boolean().default(false),
    // Лишний товар в корзине - ошибка
    failOnExtra: z.boolean().default(true)
  }).refine(o => !o.checkQuantity || o.qtySelector, { message: 'checkQuantity: укажите qtySelector', path: ['qtySelector'] })
};

export interface StepInput {
  name: string;
  fieldKey?: string;
  action: 'FILL' | 'SELECT' | 'CLICK' | 'UPLOAD' | 'CHECK' | 'WAIT_FOR' | 'READ' | 'COUNT' | 'REPEAT' | 'IF' | 'FOR_EACH_ITEM' | 'VERIFY_CART';
  selectorType: 'CSS' | 'XPATH';
  selector: string;
  valueSource?: string;
  value?: string;
  options?: Record<string, unknown>;
  condition: 'ALWAYS' | 'OWN_TTN' | 'OWN_TTN_FILE' | 'SUPPLIER_TTN';
  required: boolean;
  waitAfterMs: number;
  timeoutMs: number;
  waitBeforeMs: number;
  attempts: number;
  retryDelayMs: number;
  screenshot: 'NONE' | 'BEFORE' | 'AFTER' | 'BOTH';
  description?: string;
  steps?: StepInput[];
}

export const stepSchema: z.ZodType<StepInput, unknown> = z.lazy(() =>
  z
    .object({
      name: z.string().trim().min(1).max(120),
      fieldKey: z.string().trim().max(60).optional(),
      action: z.enum(['FILL', 'SELECT', 'CLICK', 'UPLOAD', 'CHECK', 'WAIT_FOR', 'READ', 'COUNT', 'REPEAT', 'IF', 'FOR_EACH_ITEM', 'VERIFY_CART']),
      selectorType: z.enum(['CSS', 'XPATH']).default('CSS'),
      // Для REPEAT / IF селектор не нужен; для FOR_EACH_ITEM и VERIFY_CART - строки товаров в корзине
      selector: z.string().trim().max(2000).default(''),
      valueSource: z
        .string()
        .refine(v => Boolean(VALUE_SOURCES[v]), 'Неизвестный источник значения (см. GET /api/templates/meta)')
        .optional(),
      value: z.string().max(2000).optional(),
      options: z.record(z.string(), z.unknown()).optional(),
      condition,
      required: z.boolean().default(true),
      waitAfterMs: z.int().min(0).max(120_000).default(0),
      timeoutMs: z.int().min(100).max(300_000).default(10_000),
      // Пауза перед шагом, мс
      waitBeforeMs: z.int().min(0).max(120_000).default(0),
      // Попыток выполнить шаг (1 - без повторов) и пауза между ними
      attempts: z.int().min(1).max(20).default(1),
      retryDelayMs: z.int().min(0).max(60_000).default(1000),
      // Скриншот до / после выполнения шага (BAS загружает его и прикладывает к отчёту)
      screenshot: z.enum(['NONE', 'BEFORE', 'AFTER', 'BOTH']).default('NONE'),
      description: z.string().max(500).optional(),
      // Вложенные шаги блока (REPEAT / IF / FOR_EACH_ITEM)
      steps: z.array(stepSchema).max(100).optional()
    })
    .superRefine((s, ctx) => {
      if (!NO_SELECTOR_ACTIONS.includes(s.action) && s.action !== 'FOR_EACH_ITEM' && !s.selector) {
        ctx.addIssue({ code: 'custom', message: 'Укажите селектор', path: ['selector'] });
      }
      if (['FILL', 'SELECT', 'UPLOAD'].includes(s.action) && !s.valueSource && !s.value) {
        ctx.addIssue({ code: 'custom', message: 'Для FILL/SELECT/UPLOAD нужен valueSource или value', path: ['valueSource'] });
      }
      if (s.action === 'UPLOAD' && s.valueSource !== 'ttn.fileUrl' && !s.value) {
        ctx.addIssue({ code: 'custom', message: 'UPLOAD загружает файл: valueSource должен быть ttn.fileUrl', path: ['valueSource'] });
      }
      if (s.action === 'READ' && !s.fieldKey && !(s.options as { var?: string } | undefined)?.var) {
        ctx.addIssue({
          code: 'custom',
          message: 'Для READ укажите fieldKey (supplierOrderId, ttnNumber, supplierStatus) или options.var - имя переменной',
          path: ['fieldKey']
        });
      }
      const isBlock = (BLOCK_ACTIONS as readonly string[]).includes(s.action);
      if (isBlock && !s.steps?.length) ctx.addIssue({ code: 'custom', message: 'В блоке нет вложенных шагов (steps)', path: ['steps'] });
      if (!isBlock && s.steps?.length) {
        ctx.addIssue({ code: 'custom', message: `Вложенные шаги бывают только у ${BLOCK_ACTIONS.join(' / ')}`, path: ['steps'] });
      }
      // options.expect - проверка успеха шага (у любого действия): после действия ждать, пока она станет верной,
      // иначе попытка не удалась (следующая - через retryDelayMs, если attempts > 1)
      const expect = (s.options as { expect?: unknown } | undefined)?.expect;
      if (expect !== undefined) {
        if ((BLOCK_ACTIONS as readonly string[]).includes(s.action)) {
          ctx.addIssue({ code: 'custom', message: 'options.expect - для обычных шагов, не для блоков', path: ['options', 'expect'] });
        } else {
          const r = checkSchema.safeParse(expect);
          if (!r.success) {
            for (const issue of r.error.issues) ctx.addIssue({ ...issue, code: 'custom', path: ['options', 'expect', ...issue.path] } as never);
          } else {
            s.options = { ...s.options, expect: r.data };
          }
        }
      }
      if (s.attempts > 1 && (BLOCK_ACTIONS as readonly string[]).includes(s.action)) {
        ctx.addIssue({ code: 'custom', message: 'Повторы (attempts) - для обычных шагов; блок повторяется через REPEAT', path: ['attempts'] });
      }
      // Деньги: округление до целой гривны и «без .00» (только для денежных источников)
      const money = s.options as { round?: unknown; trimZeros?: unknown } | undefined;
      if (money?.round !== undefined && !['up', 'down', 'nearest'].includes(money.round as string)) {
        ctx.addIssue({ code: 'custom', message: 'options.round: up (в большую сторону), down (в меньшую) или nearest (по правилам)', path: ['options', 'round'] });
      }
      if (money?.trimZeros !== undefined && typeof money.trimZeros !== 'boolean') {
        ctx.addIssue({ code: 'custom', message: 'options.trimZeros: true или false', path: ['options', 'trimZeros'] });
      }
      if ((money?.round !== undefined || money?.trimZeros !== undefined) && !(s.valueSource && MONEY_SOURCES.has(s.valueSource))) {
        ctx.addIssue({
          code: 'custom',
          message: `options.round / trimZeros - только для денежных источников: ${[...MONEY_SOURCES].join(', ')}`,
          path: ['options']
        });
      }
      const optSchema = optionsByAction[s.action];
      if (optSchema) {
        const r = optSchema.safeParse(s.options ?? {});
        if (!r.success) {
          for (const issue of r.error.issues) ctx.addIssue({ ...issue, code: 'custom', path: ['options', ...issue.path] } as never);
        } else {
          s.options = r.data as Record<string, unknown>;
        }
      }
    })
);

const pageType = z.enum(['LOGIN', 'SEARCH', 'PRODUCT', 'CART', 'CHECKOUT', 'SUCCESS', 'TTN', 'OTHER']);

/** Всплывающее окно: как распознать (selector) и чем закрыть (closeSelector или closeKey) */
export const popupSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    selectorType: z.enum(['CSS', 'XPATH']).default('CSS'),
    selector: z.string().trim().min(1, 'Укажите селектор окна').max(2000),
    closeSelector: z.string().trim().min(1).max(2000).optional(),
    // Клавиша для закрытия, если кнопки нет (Escape, Enter...)
    closeKey: z.string().trim().min(1).max(30).optional(),
    // На каких страницах встречается; пусто - на любых
    pageTypes: z.array(pageType).max(8).default([]),
    waitAfterMs: z.int().min(0).max(30_000).default(300),
    // Ждать появления окна после открытия страницы, мс (всплывает с задержкой); 0 - проверить сразу
    appearTimeoutMs: z.int().min(0).max(60_000).default(0),
    description: z.string().max(500).optional()
  })
  .refine(p => p.closeSelector || p.closeKey, {
    message: 'Укажите, чем закрыть окно: closeSelector (кнопка) или closeKey (клавиша, напр. Escape)',
    path: ['closeSelector']
  });

export const formSchema = z.object({
  name: z.string().trim().min(1).max(120),
  pageType,
  urlPattern: z.string().trim().max(2000).optional(),
  condition,
  description: z.string().max(500).optional(),
  steps: z.array(stepSchema).max(200)
});

/** Вариант оформления, к которому относится шаблон (см. templates.service: variantChain) */
export const templateVariantSchema = z.enum(['ALWAYS', 'OWN_TTN', 'OWN_TTN_FILE', 'SUPPLIER_TTN']);
// Вид шаблона: оформление заказа / проверка статуса заказа у поставщика / поиск ТТН поставщика
export const templateKindSchema = z.enum(['ORDER', 'STATUS', 'TTN', 'CANCEL']);

export const saveTemplateSchema = z.object({
  // ORDER - оформление; STATUS / TTN - мониторинг заказа у поставщика (у них appliesTo только ALWAYS)
  kind: templateKindSchema.default('ORDER'),
  // ALWAYS - универсальный; OWN_TTN / OWN_TTN_FILE / SUPPLIER_TTN - отдельный сценарий для варианта отправки
  appliesTo: templateVariantSchema.default('ALWAYS'),
  requiresBalance: z.boolean().optional(),
  name: z.string().trim().min(1).max(120).optional(),
  // Шаблон комментария поставщику: "Заказ {{order.crmId}}, НП {{delivery.city}} {{delivery.branch}}"
  commentTemplate: z.string().max(2000).nullable().optional(),
  // Поиск товара у поставщика
  // Стартовая страница, с которой BAS начинает поиск (главная / каталог)
  searchStartUrl: httpUrl.nullable().optional(),
  // URL результатов поиска, если сайт ищет по ссылке: "https://site/search?q={{search.query}}"
  searchUrlTemplate: z.string().max(2000).nullable().optional(),
  // Что искать: "{{item.sku}}" (по умолчанию), "{{item.name}} {{item.variant}}" и т.п.
  searchQueryTemplate: z.string().max(500).nullable().optional(),
  forms: z.array(formSchema).min(1, 'Добавьте хотя бы одну страницу').max(30),
  // Всплывающие окна сайта (баннеры, cookies, подписка) - BAS закрывает их, если появились
  popups: z.array(popupSchema).max(30).default([])
}).refine(t => t.kind === 'ORDER' || t.appliesTo === 'ALWAYS', {
  message: 'У шаблонов поставщика (STATUS, TTN, CANCEL) нет вариантов отправки: appliesTo только ALWAYS',
  path: ['appliesTo']
}).superRefine((t, ctx) => {
  // В плане IF без проверки страницы разворачивается в обычные шаги.
  // Не даём случайно поставить безусловную остановку на все заказы.
  function validatePaymentStop(steps: StepInput[], path: (string | number)[], guarded: boolean) {
    steps.forEach((step, i) => {
      if (step.options?.failReason === 'PAYMENT_METHOD_MISMATCH' &&
          (t.kind !== 'ORDER' || !guarded || step.action !== 'WAIT_FOR' || step.selector !== '#autoorder-stop-order')) {
        ctx.addIssue({
          code: 'custom', path: [...path, i, 'options', 'failReason'],
          message: 'PAYMENT_METHOD_MISMATCH укажите на шаге WAIT_FOR #autoorder-stop-order внутри IF с условием when.payment в шаблоне оформления'
        });
      }
      if (step.steps) {
        const when = step.options?.when as { payment?: string[] } | undefined;
        validatePaymentStop(step.steps, [...path, i, 'steps'], guarded || (step.action === 'IF' && !!when?.payment?.length));
      }
    });
  }
  t.forms.forEach((form, i) => validatePaymentStop(form.steps, ['forms', i, 'steps'], false));

  if (t.kind !== 'CANCEL') return;
  const page = t.forms.at(-1);
  if (!page) return;
  const steps = page.steps;
  const [number, status] = steps;
  const result = steps.at(-1);
  if (page.pageType !== 'OTHER' || page.condition !== 'ALWAYS' || t.forms.slice(0, -1).some(f => f.pageType !== 'LOGIN') ||
      ![4, 5].includes(steps.length) || number?.action !== 'READ' || number.fieldKey !== 'supplierOrderId' ||
      status?.action !== 'READ' || status.fieldKey !== 'supplierStatus' ||
      steps.slice(2, -1).some(s => s.action !== 'CLICK' || s.attempts !== 1) ||
      result?.action !== 'READ' || result.fieldKey !== 'supplierStatus' ||
      steps.some(s => !s.required || s.condition !== 'ALWAYS' || s.steps?.length) ||
      ![page.urlPattern, ...steps.map(s => s.selector)].some(v => v?.includes('{{order.supplierOrderId}}'))) {
    ctx.addIssue({ code: 'custom', path: ['forms'], message: 'Отмена: после необязательного LOGIN добавьте OTHER с {{order.supplierOrderId}} в адресе или селекторе. Обязательные шаги: READ supplierOrderId, READ supplierStatus, CLICK отмены, при необходимости CLICK подтверждения, READ supplierStatus. Без повторов клика.' });
  }
});

export const mismatchSchema = z.object({
  claimToken: z.uuid().optional(),
  formId: z.int().positive().optional(),
  selectorId: z.int().positive().optional(),
  // Не удалось закрыть всплывающее окно (селектор кнопки устарел)
  popupId: z.int().positive().optional(),
  pageType: z.string().max(30).optional(),
  fieldKey: z.string().max(60).optional(),
  selector: z.string().max(2000).optional(),
  pageUrl: httpUrl.optional(),
  message: z.string().min(1).max(5000),
  screenshotKey: z.string().min(1).optional()
});

export type SaveTemplateDto = z.infer<typeof saveTemplateSchema>;
export type MismatchDto = z.infer<typeof mismatchSchema>;
