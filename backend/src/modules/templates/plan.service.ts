import { orderMarkets, resolveMarketplace, resolveSite } from '@/modules/suppliers/marketplace';
import { attachScreenshots } from '@/modules/orders/bas-report';
import { decryptOpt } from '@/lib/crypto';
import { prisma } from '@/lib/prisma';
import { hasScopes } from '@/modules/api-keys/api-key.scopes';
import * as orders from '@/modules/orders/orders.service';
import { describePolicy } from '@/modules/orders/ttn-policy';
import * as tickets from '@/modules/tickets/tickets.service';
import { HttpError } from '@/shared/errors/http-error';
import type { AuthContext } from '@/shared/types/express';
import * as novaposhta from '@/modules/delivery-methods/novaposhta.service';
import * as settings from '@/modules/settings/settings.service';
import { stripSkuSuffix } from '@/modules/suppliers/sku-suffix';
import { MONEY_SOURCES, RUNTIME_VAR_PREFIX, TEMPLATE_VAR_RE, VALUE_SOURCES } from './templates.meta';
import type { MismatchDto } from './templates.schema';
import type { TemplateKind } from '@/generated/prisma/enums';
import { conditionMatches, findActive, findForOrder, KIND_LABELS, type SelectorNode, selectorTree, VARIANT_LABELS, variantChain } from './templates.service';

type Ctx = Record<string, string | null>;

function formatPhone(digits: string | null, format: unknown) {
  if (!digits) return null;
  const intl = digits.startsWith('380') ? digits : digits.length === 10 && digits.startsWith('0') ? `38${digits}` : digits;
  if (format === 'local') return intl.startsWith('380') ? intl.slice(2) : intl;
  if (format === 'plus') return `+${intl}`;
  return intl;
}

/** Улица без типа: «вул. 10-а Садова» -> «10-а Садова» (на сайтах тип часто отдельно или в конце) */
export function streetName(street: string | null | undefined) {
  if (!street) return null;
  const s = street
    .trim()
    .replace(/^(вул(иця)?|просп(ект)?|пров(улок)?|бульв(ар)?|бул|пл(оща)?|шосе|наб(ережна)?|узвіз|туп(ик)?|проїзд|алея|майдан|ул(ица)?|пер(еулок)?)\.?\s+/i, '')
    .trim();
  return s || null;
}

/** Не цифровая часть номера дома: «983a» -> «a», «12/2» -> «/2», «7» -> null (поле «дом» на сайте бывает только для цифр) */
export function houseSuffix(house: string | null | undefined) {
  if (!house) return null;
  const rest = house.trim().replace(/^\d+/, '').trim();
  return rest || null;
}

/** Сегодняшняя дата по Киеву: ГГГГ-ММ-ДД; shiftDays - сдвиг в днях (1 - завтра, -1 - вчера) */
export function todayKyiv(now = new Date(), shiftDays = 0) {
  // en-CA даёт формат 2026-12-18
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  if (!shiftDays) return today;
  // Сдвиг календарной даты (без часов: переход на летнее время не влияет)
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + shiftDays);
  return d.toISOString().slice(0, 10);
}

/** Деньги: по умолчанию 1250.00; options.format: int → 1250 (округление), comma → 1250,00 */
/**
 * Деньги для поля на сайте поставщика (options шага):
 *  format: int - целое (по правилам округления) / comma - «1250,00»; по умолчанию «1250.00»;
 *  round: up / down / nearest - до целой гривны в большую / меньшую сторону / по правилам;
 *  trimZeros: true - без «.00» в конце («1250.00» → «1250», «670.65» не меняется).
 */
export function formatMoney(value: string | null, format: unknown, round?: unknown, trimZeros?: unknown) {
  if (value === null || value === '') return value;
  let n = Number(value);
  if (!Number.isFinite(n)) return value;
  // Защита от 670.6500000001 при ceil/floor: сначала до копеек
  n = Math.round(n * 100) / 100;
  if (round === 'up') n = Math.ceil(n);
  else if (round === 'down') n = Math.floor(n);
  else if (round === 'nearest') n = Math.round(n);
  if (format === 'int') return String(Math.round(n));
  let s = n.toFixed(2);
  if (trimZeros === true) s = s.replace(/\.00$/, '');
  return format === 'comma' ? s.replace('.', ',') : s;
}

/** Подставить {{источники}}; {{vars.x}} не трогаем - их значения знает только BAS во время работы */
function render(tpl: string, ctx: Ctx) {
  return tpl.replace(TEMPLATE_VAR_RE, (m, key: string) => (key.startsWith(RUNTIME_VAR_PREFIX) ? m : (ctx[key] ?? '')));
}

/**
 * Подставить {{источники}} во все строки options: селекторы проверок (expect, check), селекторы сверки корзины,
 * times у REPEAT и т.п. {{vars.x}} остаются - их подставляет исполнитель во время работы.
 */
function renderDeep(v: unknown, ctx: Ctx): unknown {
  if (typeof v === 'string') return v.includes('{{') ? render(v, ctx) : v;
  if (Array.isArray(v)) return v.map(x => renderDeep(x, ctx));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, renderDeep(x, ctx)]));
  return v;
}

type When = {
  delivery?: string[];
  payment?: string[];
  supplierPayment?: string[];
  deliveryKind?: string[];
  /** Источники значений, которые должны быть заполнены (напр. delivery.branchName) */
  filled?: string[];
  not?: boolean;
};

/** Условие «when» блока IF: служба доставки / способ оплаты (ID в CRM или группа) / оплата поставщику */
export function matchWhen(
  when: When,
  order: {
    deliveryCrmId: number | null;
    paymentCrmId: number | null;
    supplierPayment: string;
    deliveryKind?: string | null;
    /** Значения источников (для filled) */
    values?: Record<string, unknown>;
  },
  groups: { delivery: { key: string; crmIds: number[] }[]; payment: { key: string; crmIds: number[] }[] }
): boolean {
  const inList = (tokens: string[] | undefined, crmId: number | null, list: { key: string; crmIds: number[] }[]) => {
    if (!tokens?.length) return true;
    if (crmId === null) return false;
    return tokens.some(t =>
      t.startsWith('method:') ? Number(t.slice(7)) === crmId : (list.find(g => g.key === t.slice(6))?.crmIds.includes(crmId) ?? false)
    );
  };
  const ok =
    inList(when.delivery, order.deliveryCrmId, groups.delivery) &&
    inList(when.payment, order.paymentCrmId, groups.payment) &&
    (!when.supplierPayment?.length || when.supplierPayment.includes(order.supplierPayment)) &&
    (!when.deliveryKind?.length || when.deliveryKind.includes(order.deliveryKind ?? 'UNKNOWN')) &&
    (!when.filled?.length || when.filled.every(k => String(order.values?.[k] ?? '').trim() !== ''));
  return when.not ? !ok : ok;
}

function canSeeCredentials(auth: AuthContext | undefined) {
  if (!auth) return false;
  return auth.type === 'user' ? auth.role === 'ADMIN' : hasScopes(auth.scopes, ['suppliers:credentials']);
}

/**
 * План заполнения сайта поставщика для конкретного задания:
 * страницы и шаги активного шаблона, отфильтрованные по режиму ТТН задания,
 * со значениями, уже подставленными из задания (ФИО, телефон, НП, ТТН, ссылка на PDF ...).
 */
/**
 * План для исполнителя.
 * kind: ORDER (по умолчанию) - оформление заказа; STATUS / TTN - проверка заказа у поставщика
 * по шаблону мониторинга (статус / поиск ТТН).
 */
export async function buildPlan(orderId: number, auth?: AuthContext, opts: { kind?: TemplateKind } = {}) {
  const kind = opts.kind ?? 'ORDER';
  const order = await orders.getById(orderId, true, false, auth);
  const warnings: string[] = [];
  if (!order.supplierId || !order.supplier) {
    throw HttpError.conflict('У задания не назначен поставщик');
  }
  const supplier = order.supplier;
  // Шаблон под вариант отправки задания: самый точный (например, «по нашей ТТН + PDF»), иначе универсальный.
  // Для мониторинга - активный шаблон вида STATUS / TTN
  const t =
    kind === 'ORDER'
      ? await findForOrder(order.supplierId, order.ttnMode, order.ttnFileRequired)
      : await findActive(order.supplierId, 'ALWAYS', kind);
  const method = order.paymentMethod?.crmId;
  const codRule = method && supplier.codPaymentCrmIds.includes(method) ? supplier.codBalanceRequired : null;
  const requiresBalance = codRule ?? t?.requiresBalance ?? true;
  // Do not let a template edit switch an exempt claim to a paid checkout after reservation.
  if (kind === 'ORDER' && order.taskStatus === 'PROCESSING' && order.balanceExempt && requiresBalance) {
    throw HttpError.conflict('После выдачи задания изменились условия оплаты шаблона. Запросите задание заново.');
  }
  const paymentMode = kind === 'ORDER' && !requiresBalance && supplier.paymentMode === 'BALANCE'
    ? 'NONE' : supplier.paymentMode;
  if (!t && kind !== 'ORDER') {
    warnings.push(`У поставщика нет шаблона «${KIND_LABELS[kind]}»`);
  } else if (!t) {
    const any = await prisma.supplierTemplate.count({ where: { supplierId: order.supplierId, kind: 'ORDER', isActive: true } });
    const variant = VARIANT_LABELS[variantChain(order.ttnMode, order.ttnFileRequired)[0]!];
    warnings.push(any ? `Нет шаблона для варианта «${variant}»: создайте его или универсальный шаблон` : 'У поставщика нет шаблона');
  }

  if (kind !== 'ORDER' && !order.supplierOrderId) warnings.push('Нет номера заказа у поставщика: исполнитель не найдёт заказ');
  if (kind === 'ORDER' && order.taskStatus === 'OWN_STOCK') warnings.push('Задание отправляется с нашего склада - исполнитель его не выполняет');
  if (kind === 'ORDER' && order.taskStatus === 'AWAITING_DECISION') {
    if (order.decisionReasons.includes('BUYER_RISK')) warnings.push('Покупатель в чёрном списке BlackBox - ждём решения оператора, отправлять ли');
    if (order.decisionReasons.includes('OWN_STOCK') || !order.decisionReasons.length) {
      warnings.push('Товар есть на нашем складе - ждём решения оператора, откуда отправка');
    }
  }
  if (kind === 'ORDER' && order.buyerRisk === 'FLAGGED' && order.taskStatus !== 'AWAITING_DECISION') warnings.push('Покупатель в чёрном списке BlackBox (оператор решил отправлять)');
  // Что не удалось уточнить по базе товаров: BAS будет искать по артикулу из CRM
  for (const item of kind === 'ORDER' ? order.items : []) {
    const name = item.name ?? item.product.name;
    const crmSku = item.sku ?? item.product.article;
    if (item.baseStatus === 'NOT_FOUND') {
      warnings.push(`«${name}»: не найден в базе товаров по «${crmSku ?? '-'}» - ищем у поставщика по артикулу из CRM`);
    } else if (item.baseStatus === 'AMBIGUOUS') {
      warnings.push(`«${name}»: в базе несколько товаров по «${crmSku ?? '-'}» - ищем по артикулу из CRM, проверьте товар`);
    }
    // Только предупреждение: наличие на сайте поставщика BAS всё равно проверяет сам
    if (item.supplierStockQty === 0) warnings.push(`«${name}»: по базе товаров у поставщика нет в наличии (0 шт.)`);
  }

  // Данные контакта - из исходной заявки CRM (там ФИО раздельно)
  const contact = ((order.crmPayload as Record<string, unknown> | null)?.primaryContact ?? {}) as Record<string, unknown>;
  const [lastFromName, firstFromName, middleFromName] = (order.recipientName ?? '').split(/\s+/);
  // Суммируем копейки. lineTotal уже включает количество и скидку, в том числе для бесплатных позиций.
  const goodsCents = order.items.reduce((sum, item) => sum + (item.lineTotal != null
    ? Math.round(Number(item.lineTotal) * 100)
    : Math.round(Number(item.price) * 100) * item.quantity), 0);
  const payment = order.paymentAmount ? Number(order.paymentAmount) : null;
  const prepay = order.prepaymentAmount ? Number(order.prepaymentAmount) : 0;

  let credentials: { login: string | null; password: string | null } | null = null;
  // Как в credentials-gate: источник шага или {{credentials.…}} в значении / адресе страницы
  const needsCreds = t?.supplierForms.some(
    f =>
      f.urlPattern?.includes('{{credentials.') ||
      f.supplierFormSelector.some(s => s.valueSource?.startsWith('credentials.') || s.value?.includes('{{credentials.'))
  );
  if (needsCreds) {
    if (canSeeCredentials(auth)) {
      const s = await prisma.supplier.findUniqueOrThrow({ where: { id: order.supplierId }, select: { authLogin: true, authPassword: true } });
      credentials = { login: decryptOpt(s.authLogin), password: decryptOpt(s.authPassword) };
    } else {
      warnings.push('Логин/пароль поставщика не подставлены: у ключа нет права suppliers:credentials');
    }
  }

  // Название отделения Новой почты по коду из заявки (справочник НП, кэш) - для выбора отделения / пункта по названию
  const npBranchName = await novaposhta.branchName({
    branchRef: order.deliveryBranchRef ?? null,
    cityRef: order.deliveryCityRef ?? null,
    number: order.deliveryBranch
  });

  // Строка города по коду из заявки («Київ (місто) Київська область») - для точного выбора города, в т.ч. сёл-тёзок
  const npCity = await novaposhta.cityByRef(order.deliveryCityRef ?? null);
  const npCityLabel = novaposhta.cityLabel(npCity);
  // Не нашли по коду - шаблон выберет по названию (или остановится): оператор должен это видеть
  if (order.deliveryCityRef && !npCityLabel) {
    warnings.push(`Город по коду из заявки не найден в справочнике Новой почты (${order.deliveryCity ?? 'без названия'}): точный выбор города невозможен`);
  }
  if (order.deliveryBranchRef && !npBranchName) {
    warnings.push(`Отделение по коду из заявки не найдено в справочнике Новой почты (№${order.deliveryBranch ?? '?'}): выбор по номеру`);
  }

  const useMarketplace = kind === 'ORDER' && order.ttnMode === 'SUPPLIER_TTN';
  const { sites, mapping } = await orderMarkets(order.supplierId, useMarketplace);
  const source = resolveSite(sites, order.crmPayload);
  const marketplace = useMarketplace ? resolveMarketplace(mapping, order.crmPayload, source) : null;
  if (marketplace?.error) warnings.push(marketplace.error);
  const base: Ctx = {
    'order.site': source?.site?.name ?? null,
    'order.marketplace': source?.site?.marketplace || null,
    'marketplace.name': marketplace?.name ?? null,
    'marketplace.externalId': marketplace?.externalId ?? null,
    'marketplace.error': marketplace?.error ?? null,
    'recipient.fullName': order.recipientName,
    'recipient.lastName': (contact.lName as string | undefined) ?? lastFromName ?? null,
    'recipient.firstName': (contact.fName as string | undefined) ?? firstFromName ?? null,
    'recipient.middleName': (contact.mName as string | undefined) ?? middleFromName ?? null,
    'recipient.phone': order.recipientPhone,
    // Готовые форматы телефона - для {{…}} в адресах и тексте, где options.format не работает
    'recipient.phoneLocal': formatPhone(order.recipientPhone, 'local'),
    'recipient.phoneIntl': formatPhone(order.recipientPhone, 'international'),
    'date.today': todayKyiv(),
    'date.tomorrow': todayKyiv(new Date(), 1),
    'date.yesterday': todayKyiv(new Date(), -1),
    'delivery.provider': order.deliveryProvider,
    'delivery.city': order.deliveryCity,
    'delivery.branch': order.deliveryBranch,
    'delivery.address': order.deliveryAddress,
    'delivery.branchName': npBranchName,
    'delivery.branchPrefix': novaposhta.branchPrefix(npBranchName),
    'delivery.branchRef': order.deliveryBranchRef ?? null,
    'delivery.cityLabel': npCityLabel,
    'delivery.cityLabelPrefix': novaposhta.branchPrefix(npCityLabel),
    'delivery.cityRef': order.deliveryCityRef ?? null,
    // Готовые условия XPath (апостроф не обрезается; пусто - false(), шаг не кликнет случайную строку)
    // По частям (название + тип + область): у тёзок сайт добавляет область в скобках после названия
    'delivery.cityLabelMatch': novaposhta.xpathCityMatch(npCity),
    'delivery.branchNameMatch': novaposhta.xpathMatch('starts', npBranchName),
    'delivery.cityMatch': novaposhta.xpathMatch('contains', order.deliveryCity),
    'delivery.kind': order.deliveryKind,
    'delivery.street': order.deliveryStreet,
    'delivery.house': order.deliveryHouse,
    'delivery.flat': order.deliveryFlat,
    'delivery.streetName': streetName(order.deliveryStreet),
    'delivery.houseSuffix': houseSuffix(order.deliveryHouse),
    'delivery.postIndex': order.deliveryPostIndex ?? null,
    'ttn.number': order.deliveryNumber,
    'ttn.fileUrl': order.ttnFileDownloadUrl,
    'order.crmId': order.originalId,
    'order.taskId': String(order.id),
    'order.supplierOrderId': order.supplierOrderId,
    'order.comment': order.comment,
    'order.supplierComment': order.supplierComment ?? null,
    'order.itemsCount': String(order.items.length),
    'order.itemsTotal': Number.isSafeInteger(goodsCents) && goodsCents > 0 ? (goodsCents / 100).toFixed(2) : null,
    'order.paymentAmount': payment !== null ? payment.toFixed(2) : null,
    'order.prepaymentAmount': prepay ? prepay.toFixed(2) : '0.00',
    'order.codAmount': payment !== null ? Math.max(0, payment - prepay).toFixed(2) : null,
    'delivery.method': order.deliveryMethod?.name ?? null,
    'delivery.methodId': order.deliveryMethod ? String(order.deliveryMethod.crmId) : null,
    'payment.method': order.paymentMethod?.name ?? null,
    'payment.methodId': order.paymentMethod ? String(order.paymentMethod.crmId) : null,
    'supplier.paymentMode': paymentMode,
    'supplier.paymentNote': supplier.paymentNote,
    'credentials.login': credentials?.login ?? null,
    'credentials.password': credentials?.password ?? null
  };
  // Комментарий поставщику: варианты из карточки поставщика по кругу (если включено), иначе шаблон комментария.
  // Вариант закрепляется за заданием при первой выдаче исполнителю (orders.claimNext) - до этого показан следующий
  const commentCfg = await prisma.supplier.findUniqueOrThrow({
    where: { id: order.supplierId },
    select: { commentVariants: true, commentRotate: true, commentCursor: true, pausedAt: true, pauseReason: true }
  });
  if (kind === 'ORDER' && commentCfg.pausedAt) {
    warnings.push(`Поставщик на паузе - задание не выдаётся исполнителю: ${commentCfg.pauseReason ?? ''}`.trim());
  }
  // Комментарий для поставщика из CRM - как есть, вместо варианта по кругу и комментария шаблона
  const crmComment = order.supplierComment?.trim() || null;
  const variants = !crmComment && commentCfg.commentRotate ? commentCfg.commentVariants.filter(v => v.trim()) : [];
  const commentVariant = variants.length ? (order.commentVariant ?? commentCfg.commentCursor) % variants.length : null;
  const commentTpl = commentVariant !== null ? variants[commentVariant]! : (t?.commentTemplate ?? null);
  base['supplier.comment'] = crmComment ?? (commentTpl ? render(commentTpl, base) : null);
  const commentSource = crmComment ? 'CRM' : commentVariant !== null ? 'VARIANT' : commentTpl ? 'TEMPLATE' : null;

  const mode = order.ttnMode;
  const fileRequired = order.ttnFileRequired;

  const groups = await settings.get('methodGroups');
  const whenCtx = {
    deliveryCrmId: order.deliveryMethod?.crmId ?? null,
    paymentCrmId: order.paymentMethod?.crmId ?? null,
    supplierPayment: paymentMode,
    deliveryKind: order.deliveryKind,
    values: base
  };
  const groupKeys = (list: { key: string; crmIds: number[] }[], crmId: number | null | undefined) =>
    crmId ? list.filter(g => g.crmIds.includes(crmId)).map(g => g.key) : [];

  // Совместимость с сохранённым ранее шаблоном без метки. Только для прежнего шага Opt-Drop.
  const legacyOptDrop =
    kind === 'ORDER' && mode === 'SUPPLIER_TTN' &&
    (t?.searchStartUrl?.startsWith('https://account.opt-drop.com/') ||
      t?.supplierForms.some(f => f.urlPattern?.startsWith('https://account.opt-drop.com/')));

  const stepName = (s: SelectorNode, opts: Record<string, unknown>) => {
    if (s.action !== 'WAIT_FOR' || kind !== 'ORDER') return s.name;
    if (s.fieldKey === 'marketplaceError' && marketplace?.error) return marketplace.error;
    const legacy = legacyOptDrop && opts.failReason === 'OTHER' && s.selector === '#autoorder-stop-order' &&
      /^ОШИБКА:\s*Способ оплаты не\s+/iu.test(s.name);
    if (opts.failReason !== 'PAYMENT_METHOD_MISMATCH' && !legacy) return s.name;

    const name = order.paymentMethod?.name.trim();
    if (!name) return 'Не удалось определить способ оплаты. Проверьте заказ в CRM и справочник способов оплаты.';
    return mode === 'SUPPLIER_TTN'
      ? `Для способа оплаты «${name}» нужно указать свою ТТН в CRM.`
      : `Способ оплаты «${name}» не подходит для этого варианта оформления. Проверьте заказ в CRM.`;
  };

  const resolveStep = (s: SelectorNode, ctx: Ctx, where: string) => {
    const opts = (s.options ?? {}) as Record<string, unknown>;
    let value: string | null = null;
    if (s.valueSource) {
      const raw = ctx[s.valueSource] ?? null;
      value =
        s.valueSource === 'recipient.phone'
          ? formatPhone(raw, opts.format)
          : MONEY_SOURCES.has(s.valueSource)
            ? formatMoney(raw, opts.format, opts.round, opts.trimZeros)
            : raw;
    } else if (s.value) {
      value = render(s.value, ctx);
    }
    // Сопоставление значения со значением option в SELECT: { "map": { "novaposhta": "np" } }
    const map = opts.map as Record<string, string> | undefined;
    if (value !== null && map && map[value] !== undefined) value = map[value]!;
    if (s.required && ['FILL', 'SELECT', 'UPLOAD'].includes(s.action) && !value) {
      warnings.push(`${where}, «${s.name}»: нет значения${s.valueSource ? ` (${s.valueSource})` : ''}`);
    }
    return {
      id: s.id,
      name: stepName(s, opts),
      fieldKey: s.fieldKey,
      action: s.action,
      selectorType: s.selectorType,
      // В селекторе можно ссылаться на позицию товара: tr:nth-child({{item.index}}) input.price
      selector: s.selector.includes('{{') ? render(s.selector, ctx) : s.selector,
      value,
      required: s.required,
      waitAfterMs: s.waitAfterMs,
      timeoutMs: s.timeoutMs,
      // Пауза перед шагом; попыток всего attempts, между ними retryDelayMs (успех - по options.expect, если задан)
      waitBeforeMs: s.waitBeforeMs,
      attempts: s.attempts,
      retryDelayMs: s.retryDelayMs,
      // Скриншот до / после шага: NONE | BEFORE | AFTER | BOTH
      screenshot: s.screenshot,
      options: renderDeep(s.options, ctx) as typeof s.options
    };
  };
  type Resolved = ReturnType<typeof resolveStep> & Record<string, unknown>;

  /**
   * Шаги с блоками:
   *  IF с when - проверяем здесь: не подходит - блока нет; подходит и нет check - вложенные шаги идут как обычные;
   *              есть check (проверка на странице) - блок остаётся, проверяет BAS.
   *  FOR_EACH_ITEM - разворачиваем по товарам заказа (у каждого товара свои значения: цена продажи, артикул...).
   *  REPEAT - вложенные шаги один раз, повторяет BAS по options (mode, times, check, maxIterations).
   *  VERIFY_CART - добавляем ожидаемый состав корзины (expected).
   */
  const resolveTree = (nodes: SelectorNode[], ctx: Ctx, where: string): Resolved[] =>
    nodes
      .filter(n => conditionMatches(n.condition, mode, fileRequired))
      .flatMap((n): Resolved[] => {
        const o = (n.options ?? {}) as Record<string, unknown>;
        // Для подключений без ID пропускаем ввод и проверку ID в сохранённом шаблоне OptDrop.
        if (marketplace?.name && marketplace.externalId === null &&
            ((n.action === 'FILL' && n.valueSource === 'marketplace.externalId') ||
             (n.action === 'READ' && (o.expect as { value?: string } | undefined)?.value === '{{marketplace.externalId}}'))) return [];
        const children = n.steps ?? [];
        if (n.action === 'IF') {
          if (o.when && !matchWhen(o.when as When, whenCtx, groups)) return [];
          const inner = resolveTree(children, ctx, `${where} → ${n.name}`);
          if (!o.check) return inner;
          return [{ ...resolveStep(n, ctx, where), check: renderDeep(o.check, ctx), steps: inner }];
        }
        if (n.action === 'REPEAT') {
          return [{ ...resolveStep(n, ctx, where), steps: resolveTree(children, ctx, `${where} → ${n.name}`) }];
        }
        if (n.action === 'FOR_EACH_ITEM') {
          const opts = (n.options ?? {}) as { match?: string };
          if ((opts.match ?? 'SKU') === 'SKU') warnNoSku(`${where}, «${n.name}»`);
          return [
            {
              ...resolveStep(n, ctx, where),
              items: order.items.map((item, idx) => {
                const ic = itemCtx(item);
                return {
                  itemId: item.id,
                  index: idx + 1,
                  sku: ic['item.sku'],
                  name: ic['item.name'],
                  variant: item.variant,
                  quantity: item.quantity,
                  price: ic['item.price'],
                  steps: resolveTree(children, ic, `${where} → ${n.name} [товар ${idx + 1}]`)
                };
              })
            }
          ];
        }
        if (n.action === 'VERIFY_CART') {
          const opts = (n.options ?? {}) as { matchBy?: string };
          if ((opts.matchBy ?? 'SKU') === 'SKU') warnNoSku(`${where}, «${n.name}»`);
          return [{ ...resolveStep(n, ctx, where), expected: expectedCart }];
        }
        return [resolveStep(n, ctx, where)];
      });

  // Контекст товара + поиск: запрос по шаблону (по умолчанию артикул, если нет - название)
  const itemCtx = (item: (typeof order.items)[number]): Ctx => {
    // Цена продажи - со скидкой из заявки CRM (по ней поставщик считает наложенный платёж):
    // сумма позиции = «Сумма со скидкой» SalesDrive, цена за 1 шт. = эта сумма / количество.
    // lineTotal нет (заявка синхронизирована до учёта скидок) - цена из CRM без скидки
    const basePrice = Number(item.price);
    const total = item.lineTotal !== null ? Number(item.lineTotal) : basePrice * item.quantity;
    const price = total / item.quantity;
    const ctx: Ctx = {
      ...base,
      'item.index': String(order.items.indexOf(item) + 1),
      'item.name': item.name ?? item.product.name,
      // Артикул для поиска у поставщика: верный из базы товаров, иначе - как в CRM
      // (в CRM в артикуле бывает модель, по которой у поставщика товар не найти)
      // Без приставки поставщика: «Jam331 (OD)» -> «Jam331» (настройка поставщика skuSuffix)
      'item.sku': stripSkuSuffix(item.baseSku ?? item.sku ?? item.product.article, supplier.skuSuffix),
      'item.crmSku': item.sku ?? item.product.article,
      'item.model': item.baseModel ?? item.product.model,
      'item.variant': item.variant,
      'item.quantity': String(item.quantity),
      'item.price': price.toFixed(2),
      'item.total': total.toFixed(2),
      'item.basePrice': basePrice.toFixed(2),
      'item.discount': (item.discount !== null ? Number(item.discount) : 0).toFixed(2)
    };
    ctx['item.skuXPath'] = novaposhta.xpathLiteral(ctx['item.sku']?.trim() || '');
    const query = t?.searchQueryTemplate ? render(t.searchQueryTemplate, ctx).trim() : ctx['item.sku'] || ctx['item.name'];
    ctx['search.query'] = query || null;
    ctx['search.url'] = t?.searchUrlTemplate
      ? render(t.searchUrlTemplate, { ...ctx, 'search.query': encodeURIComponent(query ?? '') })
      : null;
    return ctx;
  };

  // Блок сопоставляет товары по артикулу, а у товара его нет: BAS не найдёт строку в корзине
  const warnNoSku = (where: string) => {
    for (const e of expectedCart)
      if (!e.sku) warnings.push(`${where}: у товара «${e.name}» нет артикула - сопоставить его в корзине по артикулу нельзя`);
  };

  // Ожидаемый состав корзины для VERIFY_CART: артикул (без приставки), название, количество
  const expectedCart = order.items.map(item => {
    const ic = itemCtx(item);
    return { itemId: item.id, sku: ic['item.sku'], name: ic['item.name'], variant: item.variant, quantity: item.quantity };
  });

  const itemRe = /\{\{\s*(item|search)\./;
  const stepUsesItem = (s: { valueSource: string | null; value: string | null; selector: string; options?: unknown }) =>
    /^(item|search)\./.test(s.valueSource ?? '') ||
    itemRe.test(s.value ?? '') ||
    itemRe.test(s.selector) ||
    // {{item.*}} в селекторе проверки (expect) тоже делает шаг товарным
    itemRe.test(s.options ? JSON.stringify(s.options) : '');

  const pages = (t?.supplierForms ?? [])
    .filter(f => conditionMatches(f.condition, mode, fileRequired))
    .map(f => {
      // Шаги верхнего уровня; блоки (REPEAT / IF / FOR_EACH_ITEM) содержат вложенные
      const tree = selectorTree(f.supplierFormSelector);
      const steps = tree.filter(s => conditionMatches(s.condition, mode, fileRequired));
      const isLeaf = (s: SelectorNode) => !['REPEAT', 'IF', 'FOR_EACH_ITEM', 'VERIFY_CART'].includes(s.action);
      const usesItem =
        f.pageType === 'PRODUCT' ||
        f.pageType === 'SEARCH' ||
        steps.some(s => isLeaf(s) && stepUsesItem(s)) ||
        itemRe.test(f.urlPattern ?? '');
      const head = { formId: f.id, name: f.name, pageType: f.pageType };
      if (!usesItem) {
        return { ...head, perItem: false, url: f.urlPattern ? render(f.urlPattern, base) : null, steps: resolveTree(steps, base, f.name) };
      }
      // Корзина и оформление - одна страница на весь заказ: шаги по товарам (количество, цена продажи)
      // повторяются для каждой позиции подряд, остальные шаги - один раз. В шаге есть itemId/itemIndex.
      if ((f.pageType === 'CART' || f.pageType === 'CHECKOUT') && !itemRe.test(f.urlPattern ?? '')) {
        return {
          ...head,
          perItem: false,
          url: f.urlPattern ? render(f.urlPattern, base) : null,
          steps: steps.flatMap(s =>
            isLeaf(s) && stepUsesItem(s)
              ? order.items.map((item, idx) => ({
                  ...resolveStep(s, itemCtx(item), `${f.name} [товар ${idx + 1}]`),
                  itemId: item.id,
                  itemIndex: idx + 1
                }))
              : resolveTree([s], base, f.name)
          )
        };
      }
      // Страница товара (и любая страница с товаром в URL) повторяется для каждого товара заказа
      return {
        ...head,
        perItem: true,
        items: order.items.map((item, idx) => {
          const ctx = itemCtx(item);
          return {
            itemId: item.id,
            name: ctx['item.name'],
            quantity: item.quantity,
            price: ctx['item.price'],
            skipTtn: item.skipTtn,
            search: { query: ctx['search.query'], url: ctx['search.url'] },
            url: f.urlPattern ? render(f.urlPattern, ctx) : null,
            steps: resolveTree(steps, ctx, `${f.name} [товар ${idx + 1}]`)
          };
        })
      };
    });

  return {
    orderId: order.id,
    crmId: order.originalId,
    supplier: order.supplier,
    ttnMode: mode,
    ttnFileRequired: fileRequired,
    ttnPolicy: describePolicy(order),
    kind,
    supplierOrderId: order.supplierOrderId,
    template: t ? { id: t.id, name: t.name, version: t.version, appliesTo: t.appliesTo, kind: t.kind } : null,
    comment: base['supplier.comment'],
    // Номер варианта комментария (с 1), если они чередуются; pending - ещё не закреплён за заданием
    // Откуда комментарий: CRM - колонка заявки, VARIANT - вариант по кругу, TEMPLATE - шаблон
    commentSource,
    commentVariant: commentVariant !== null ? { number: commentVariant + 1, of: variants.length, pending: order.commentVariant === null } : null,
    // Доставка и оплата заказа (с группами из настроек) и оплата поставщику - для отладки условий IF
    delivery: { method: base['delivery.method'], methodId: order.deliveryMethod?.crmId ?? null, groups: groupKeys(groups.delivery, order.deliveryMethod?.crmId) },
    payment: { method: base['payment.method'], methodId: order.paymentMethod?.crmId ?? null, groups: groupKeys(groups.payment, order.paymentMethod?.crmId) },
    supplierPayment: { mode: paymentMode, note: supplier.paymentNote },
    // Учёт баланса включён: BAS читает баланс и списание (READ в переменные balance / charged) и шлёт в отчёте
    trackBalance: supplier.trackBalance,
    // Ожидаемая корзина (для VERIFY_CART и своей сверки)
    cart: expectedCart,
    // Поиск товаров: откуда начинать и что искать по каждому товару
    search: {
      startUrl: t?.searchStartUrl ?? null,
      items: order.items.map(item => {
        const ctx = itemCtx(item);
        return {
          itemId: item.id,
          name: ctx['item.name'],
          sku: ctx['item.sku'],
          // Артикул из CRM и что нашлось в базе товаров (FOUND / NOT_FOUND / AMBIGUOUS; null - проверка выключена)
          crmSku: ctx['item.crmSku'],
          baseStatus: item.baseStatus,
          // Наличие у поставщика по базе товаров (null - неизвестно) - для информации
          supplierStock: item.supplierStockQty,
          variant: item.variant,
          quantity: item.quantity,
          price: ctx['item.price'],
          total: ctx['item.total'],
          // Скидка на позицию из CRM в деньгах (отрицательная - наценка); price и total - уже со скидкой
          discount: ctx['item.discount'],
          query: ctx['search.query'],
          url: ctx['search.url']
        };
      })
    },
    pages,
    // Всплывающие окна: при открытии страницы и перед повтором неудавшегося шага проверить видимые
    // (с учётом pageTypes; пусто - на любой странице) и закрыть: клик по closeSelector или клавиша closeKey
    popups: (t?.popups ?? []).map(p => ({
      id: p.id,
      name: p.name,
      selectorType: p.selectorType,
      selector: p.selector,
      closeSelector: p.closeSelector,
      closeKey: p.closeKey,
      pageTypes: p.pageTypes,
      waitAfterMs: p.waitAfterMs,
      // Ждать появления окна после открытия страницы (0 - проверить сразу)
      appearTimeoutMs: p.appearTimeoutMs
    })),
    warnings,
    ok: warnings.length === 0
  };
}

/** Перечень источников с подсказками - для конструктора */
export function sourcesList() {
  return Object.entries(VALUE_SOURCES).map(([key, def]) => ({ key, ...def }));
}

/**
 * Safe Schema: BAS не нашёл элемент / сайт поставщика изменился → тикет для модератора.
 * Один открытый тикет на поставщика + селектор.
 */
export async function reportMismatch(orderId: number, dto: MismatchDto, auth?: AuthContext) {
  await orders.assertClaim(orderId, auth, dto.claimToken);
  const order = await orders.getById(orderId);
  let step: { id: number; name: string; selector: string; fieldKey: string | null } | null = null;
  let page: { id: number; name: string; pageType: string } | null = null;
  let popup: { id: number; name: string; selector: string; closeSelector: string | null } | null = null;
  if (dto.popupId) {
    popup = await prisma.supplierPopup.findUnique({
      where: { id: dto.popupId },
      select: { id: true, name: true, selector: true, closeSelector: true }
    });
  }
  if (dto.selectorId) {
    const s = await prisma.supplierFormSelector.findUnique({
      where: { id: dto.selectorId },
      include: { supplierForm: { select: { id: true, name: true, pageType: true } } }
    });
    if (s) {
      step = s;
      page = s.supplierForm;
    }
  } else if (dto.formId) {
    page = await prisma.supplierForm.findUnique({ where: { id: dto.formId }, select: { id: true, name: true, pageType: true } });
  }

  const supplierName = order.supplier?.name ?? `поставщик #${order.supplierId}`;
  const where = [page?.name ?? dto.pageType, popup ? `окно «${popup.name}»` : (step?.name ?? dto.fieldKey)]
    .filter(Boolean)
    .join(' → ');
  const selector = step?.selector ?? (popup ? (popup.closeSelector ?? popup.selector) : undefined) ?? dto.selector;
  await attachScreenshots(order.id, [dto.screenshotKey]);
  return tickets.create({
    title: `Изменился сайт поставщика: ${supplierName}${where ? ` - ${where}` : ''}`,
    message: [
      dto.message,
      selector ? `Селектор: ${selector}` : '',
      dto.pageUrl ? `Страница: ${dto.pageUrl}` : '',
      `Задание #${order.id} (CRM ${order.originalId}). Исправьте шаблон поставщика.`
    ]
      .filter(Boolean)
      .join('\n'),
    source: auth?.type === 'apiKey' ? 'BAS' : 'PANEL',
    severity: 'HIGH',
    orderId: order.id,
    dedupeKey: `template:${order.supplierId}:${dto.popupId ? `popup:${dto.popupId}` : (dto.selectorId ?? selector ?? dto.formId ?? 'page')}`,
    screenshots: dto.screenshotKey ? [{ storageKey: dto.screenshotKey }] : undefined
  });
}
