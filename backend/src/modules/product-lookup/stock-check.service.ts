import { env } from '@/config/env';
import { Prisma } from '@/generated/prisma/client';
import type { FulfillmentSource, TaskStatus } from '@/generated/prisma/enums';
import { HttpError } from '@/shared/errors/http-error';
import { prisma } from '@/lib/prisma';
import * as crm from '@/modules/crm/crm-writeback.service';
import * as tickets from '@/modules/tickets/tickets.service';
import { dropReason, holdForDecision, reasonTicketKey } from '@/modules/orders/decision-reasons';
import * as calls from '@/modules/calls/call-list.service';

import { policyForSupplierId } from '@/modules/orders/ttn-policy';
import * as ttnPdf from '@/modules/orders/ttn-pdf.service';

import { NOW, REQUIRES_BALANCE, TRACKED } from '@/modules/suppliers/balance-gate';
import * as baseSupplier from './base-supplier';
import { type BaseProduct, isConfigured, isSearchable, lookup, ProductLookupError } from './product-lookup.client';

/**
 * Проверка заданий по базе товаров и остаткам нашего склада.
 *
 *  1. Новое задание (NEW) не выдаётся BAS, пока не проверено (stockCheckedAt = null) - условие в claimNext.
 *  2. Фоновая проверка ищет каждый товар в базе по артикулу из CRM (точное совпадение артикула или модели):
 *     - найден один товар - запоминаем верный артикул (baseSku): по нему BAS ищет товар у поставщика;
 *     - найдено несколько - AMBIGUOUS: артикул не меняем, кандидатов показываем оператору;
 *     - остаток на нашем складе > 0 (или хватает на количество - PRODUCT_LOOKUP_STOCK_RULE=enough) -
 *       задание переходит в AWAITING_DECISION и ждёт решения оператора.
 *  3. Решение (decide): SUPPLIER - задание уходит BAS как обычно; OWN_STOCK - BAS его не получает, ТТН ставит оператор.
 *  4. База недоступна - задания ждут (повтор с паузой), после PRODUCT_LOOKUP_ALERT_AFTER неудач - тикет.
 *     Оператор может пропустить проверку конкретного задания (skip).
 */

export const isEnabled = isConfigured;

const DOWN_TICKET_KEY = 'product-lookup:down';
const stockTicketKey = (orderId: number) => reasonTicketKey(orderId, 'OWN_STOCK');
/** Задание, которое ждёт проверки склада: в очереди или уже ждёт решения по другой причине (BlackBox) */
const CHECKABLE: TaskStatus[] = ['NEW', 'AWAITING_DECISION'];

// Состояние последнего прогона - для панели (в памяти процесса)
const state = {
  lastRunAt: null as Date | null,
  lastSuccessAt: null as Date | null,
  lastError: null as string | null,
  lastChecked: 0,
  lastAwaiting: 0,
  consecutiveFailures: 0
};

/** Пауза перед повтором после ошибки: 30 с, 1, 2, 5, 10, дальше 15 мин */
function backoffMs(attempt: number) {
  const steps = [30, 60, 120, 300, 600];
  return (steps[attempt - 1] ?? 900) * 1000;
}

// ---------------------------------------------------------------------------
// Сопоставление позиции с товарами базы
// ---------------------------------------------------------------------------

export interface ItemMatch {
  status: 'FOUND' | 'NOT_FOUND' | 'AMBIGUOUS';
  product: BaseProduct | null;
  candidates: BaseProduct[];
  /** Остаток для решения: у найденного товара или максимальный среди кандидатов */
  ownStock: number | null;
  /** Наличие у поставщика: у найденного товара или максимальное среди кандидатов. Только для информации */
  supplierStock: number | null;
}

/**
 * Какой товар базы соответствует позиции.
 * auto-поиск возвращает совпадения и по артикулу, и по модели: приоритет - точное совпадение артикула,
 * затем единственный активный товар. Иначе - неоднозначно (артикул не трогаем, решение за человеком).
 */
export function matchItem(query: string | null, found: BaseProduct[] | undefined): ItemMatch {
  if (!query || !found?.length) return { status: 'NOT_FOUND', product: null, candidates: [], ownStock: null, supplierStock: null };
  const bySku = found.filter(p => p.sku === query);
  const active = found.filter(p => p.active);
  const one = bySku.length === 1 ? bySku[0]! : found.length === 1 ? found[0]! : active.length === 1 ? active[0]! : null;
  if (one) return { status: 'FOUND', product: one, candidates: [], ownStock: one.ownStock, supplierStock: one.supplierStock };
  const stocks = found.map(p => p.ownStock).filter((n): n is number => n !== null);
  const supplier = found.map(p => p.supplierStock).filter((n): n is number => n !== null);
  return {
    status: 'AMBIGUOUS',
    product: null,
    candidates: found.slice(0, 10),
    // Хоть у одного кандидата есть остаток - пусть решает оператор (безопаснее, чем заказать у поставщика)
    ownStock: stocks.length ? Math.max(...stocks) : null,
    supplierStock: supplier.length ? Math.max(...supplier) : null
  };
}

/** Нужно ли решение оператора по остаткам */
export function needsDecision(items: { quantity: number; ownStock: number | null }[]): boolean {
  return items.some(i =>
    i.ownStock !== null && (env.PRODUCT_LOOKUP_STOCK_RULE === 'enough' ? i.ownStock >= i.quantity : i.ownStock > 0)
  );
}

/** Что ищем по позиции: артикул из CRM (снимок в позиции), иначе артикул товара */
function queryOf(item: { sku: string | null; product: { article: string | null } }): string | null {
  const v = (item.sku ?? item.product.article ?? '').trim();
  return v || null;
}

// ---------------------------------------------------------------------------
// Фоновая проверка
// ---------------------------------------------------------------------------

const dueWhere = (now: Date): Prisma.OrderWhereInput => ({
  taskStatus: { in: CHECKABLE },
  stockCheckedAt: null,
  refusedAt: null,
  OR: [{ stockCheckNextAt: null }, { stockCheckNextAt: { lte: now } }]
});

/** Проверить задания, которые ждут проверки. Возвращает число проверенных */
export async function runDue(limit = 100): Promise<number> {
  if (!isEnabled()) return 0;
  const now = new Date();
  const orders = await prisma.order.findMany({
    where: dueWhere(now),
    select: { id: true },
    orderBy: { createdAt: 'asc' },
    take: limit
  });
  if (!orders.length) return 0;
  return checkOrders(orders.map(o => o.id));
}

const orderSelect = {
  id: true,
  originalId: true,
  taskStatus: true,
  fulfillment: true,
  stockCheckAttempts: true,
  supplierId: true,
  supplierManual: true,
  deliveryNumber: true,
  dataIssue: true,
  items: {
    select: { id: true, quantity: true, name: true, sku: true, product: { select: { article: true, name: true } } },
    orderBy: { id: 'asc' as const }
  }
} satisfies Prisma.OrderSelect;

/** Проверить конкретные задания одним (пакетным) запросом к базе */
export async function checkOrders(ids: number[]): Promise<number> {
  const orders = await prisma.order.findMany({ where: { id: { in: ids }, taskStatus: { in: CHECKABLE }, stockCheckedAt: null }, select: orderSelect });
  if (!orders.length) return 0;
  state.lastRunAt = new Date();

  const values = orders.flatMap(o => o.items.map(queryOf)).filter((v): v is string => Boolean(v && isSearchable(v)));
  let found: Map<string, BaseProduct[]>;
  try {
    found = values.length ? await lookup(values) : new Map();
  } catch (err) {
    await onLookupFailure(orders, err);
    return 0;
  }
  await onLookupSuccess();

  let awaiting = 0;
  for (const o of orders) {
    if (await applyResult(o, found)) awaiting++;
  }
  state.lastChecked = orders.length;
  state.lastAwaiting = awaiting;
  return orders.length;
}

type CheckedOrder = Prisma.OrderGetPayload<{ select: typeof orderSelect }>;

async function saveItemChecks(
  tx: Prisma.TransactionClient,
  matches: { item: { id: number }; match: ItemMatch }[],
  checkedAt: Date,
  updateCost: boolean
) {
  for (const { item, match } of matches) {
    await tx.orderItem.update({
      where: { id: item.id },
      data: {
        baseStatus: match.status,
        baseProductId: match.product?.productId ?? null,
        baseSku: match.product?.sku ?? null,
        baseModel: match.product?.model ?? null,
        baseName: match.product?.name ?? null,
        ownStockQty: match.ownStock,
        supplierStockQty: match.supplierStock,
        baseSupplierId: baseSupplier.baseSupplierOf(match),
        baseCandidates: match.candidates.length
          ? match.candidates.map(c => ({
              productId: c.productId,
              sku: c.sku,
              model: c.model,
              name: c.name,
              ownStock: c.ownStock,
              supplierStock: c.supplierStock,
              supplierId: c.supplierId,
              active: c.active
            }))
          : Prisma.DbNull,
        ...(updateCost && { purchasePrice: match.product?.purchasePrice ?? null, purchaseCheckedAt: checkedAt }),
        baseCheckedAt: checkedAt
      }
    });
  }
}

// Справочная проверка при ошибке. Не запускает принятие решений, повторное оформление или запись в CRM.
async function inspectFailure(order: CheckedOrder & { updatedAt: Date; placedAt: Date | null; supplierOrderId: string | null; placementUncertain: boolean }) {
  const values = order.items.map(queryOf).filter((v): v is string => Boolean(v && isSearchable(v)));
  if (!values.length) throw HttpError.badRequest('Нет подходящих артикулов для поиска в базе товаров');
  let found: Map<string, BaseProduct[]>;
  try {
    found = await lookup(values);
  } catch (err) {
    if (err instanceof ProductLookupError) throw HttpError.serviceUnavailable(err.message, { code: err.code });
    throw err;
  }
  const matches = order.items.map(item => {
    const q = queryOf(item);
    return { item, match: matchItem(q, q ? found.get(q) : undefined) };
  });
  await prisma.$transaction(async tx => {
    const checkedAt = new Date();
    const { count } = await tx.order.updateMany({
      where: { id: order.id, taskStatus: 'FAILED', updatedAt: order.updatedAt },
      data: { stockCheckedAt: checkedAt, stockCheckError: null, stockCheckAttempts: 0, stockCheckNextAt: null }
    });
    if (!count) throw HttpError.conflict('Задание изменилось во время проверки. Обновите карточку.');
    await saveItemChecks(tx, matches, checkedAt, !order.placedAt && !order.supplierOrderId && !order.placementUncertain);
  });
}

/** Сохранить результат по позициям и перевести задание. Возвращает true, если задание ждёт решения */
async function applyResult(o: CheckedOrder, found: Map<string, BaseProduct[]>): Promise<boolean> {
  const checkedAt = new Date();
  const matches = o.items.map(item => {
    const q = queryOf(item);
    return { item, query: q, match: matchItem(q, q ? found.get(q) : undefined) };
  });
  const noStockAnywhere = matches.some(
    m => m.match.status === 'FOUND' && m.match.supplierStock === 0 && (m.match.ownStock ?? 0) < m.item.quantity
  );
  // Оператор уже выбрал «от поставщика» (например, решая по BlackBox) - второй раз про склад не спрашиваем
  const decision = o.fulfillment !== 'SUPPLIER' && needsDecision(matches.map(m => ({ quantity: m.item.quantity, ownStock: m.match.ownStock })));

  let supplierDecision: baseSupplier.BaseSupplierDecision | null = null;
  let supplierChanged = false;
  const moved = await prisma.$transaction(async tx => {
    await saveItemChecks(tx, matches, checkedAt, true);
    // Атомарно: только если задание всё ещё в очереди и не проверено (синхронизация могла его снять/изменить)
    const { count } = await tx.order.updateMany({
      where: { id: o.id, taskStatus: { in: CHECKABLE }, stockCheckedAt: null },
      data: { stockCheckedAt: checkedAt, stockCheckAttempts: 0, stockCheckNextAt: null, stockCheckError: null }
    });
    if (count && decision) await holdForDecision(tx, o.id, 'OWN_STOCK', Prisma.sql`, fulfillment = NULL`);
    // Поставщик - из базы товаров (поле CRM не используется). Назначенный вручную не трогаем
    if (count && !o.supplierManual) {
      supplierDecision = await baseSupplier.decide(
        matches.map(m => ({ name: m.item.name ?? m.item.product.name ?? 'товар', baseSupplierId: baseSupplier.baseSupplierOf(m.match) })),
        tx
      );
      const dataError = o.dataIssue ? `Проблема с данными заявки: ${o.dataIssue}` : null;
      if (supplierDecision.kind === 'ONE') {
        supplierChanged = supplierDecision.supplierId !== o.supplierId;
        await tx.order.update({
          where: { id: o.id },
          data: {
            supplierId: supplierDecision.supplierId,
            errorMessage: dataError,
            // Режим ТТН - от поставщика (если он принимает оба варианта - по наличию ТТН в заявке)
            ...(supplierChanged && (await policyForSupplierId(supplierDecision.supplierId, tx, Boolean(o.deliveryNumber))))
          }
        });
        await dropReason(tx, o.id, 'SUPPLIER_CHOICE');
      } else if (supplierDecision.kind === 'MANY') {
        await tx.order.update({ where: { id: o.id }, data: { supplierId: null, errorMessage: dataError } });
        await holdForDecision(tx, o.id, 'SUPPLIER_CHOICE');
      } else {
        await tx.order.update({ where: { id: o.id }, data: { supplierId: null, errorMessage: supplierDecision.issue } });
        await dropReason(tx, o.id, 'SUPPLIER_CHOICE');
      }
    }
    // Нет ни у нас (не хватает), ни у поставщика по базе - задание всё равно уходит BAS (как раньше),
    // но покупателю, скорее всего, придётся позвонить: заказ попадает в обзвон
    if (count && !decision && noStockAnywhere) await calls.markForCall(tx, o.id, 'NO_STOCK');
    return count === 1;
  });

  if (moved && decision) {
    const lines = matches
      .filter(m => (m.match.ownStock ?? 0) > 0)
      .map(m => `• ${m.item.name ?? m.item.product.name} ×${m.item.quantity} - на складе ${m.match.ownStock} шт.`);
    await tickets.raise({
      title: `Товар есть на нашем складе - решите, откуда отправка (CRM #${o.originalId})`,
      message: `${lines.join('\n')}\n\nОтправка от поставщика - задание уйдёт исполнителю. Со своего склада - исполнитель задание не получит, ТТН ставите вы.`,
      source: 'BACKEND',
      severity: 'MEDIUM',
      orderId: o.id,
      dedupeKey: stockTicketKey(o.id)
    });
  }
  // Присваивается внутри транзакции - TS этого не видит
  const sd = supplierDecision as baseSupplier.BaseSupplierDecision | null;
  if (moved && sd) await afterSupplierDecision(o, sd, supplierChanged);
  return moved && (decision || sd?.kind === 'MANY');
}

/** Тикеты и PDF ТТН после назначения поставщика по базе (после коммита) */
async function afterSupplierDecision(o: CheckedOrder, d: baseSupplier.BaseSupplierDecision, changed: boolean) {
  const choiceKey = reasonTicketKey(o.id, 'SUPPLIER_CHOICE');
  if (d.kind === 'ONE') {
    await tickets.resolveByKey(`order:${o.id}:supplier`);
    await tickets.resolveByKey(choiceKey);
    // Новый поставщик и в заявке наша ТТН - скачать PDF, если он ему нужен
    if (changed && o.deliveryNumber) await ttnPdf.schedule(o.id).catch(err => console.warn('[stock-check] PDF', err));
    return;
  }
  if (d.kind === 'MANY') {
    await tickets.resolveByKey(`order:${o.id}:supplier`);
    await tickets.raise({
      title: `Товары у разных поставщиков - выберите поставщика (CRM #${o.originalId})`,
      message: `${d.groups.map(g => `• ${g.name}: ${g.items.join(', ')}`).join('\n')}\n\nВыберите в карточке задания, кому отдать всю заявку, или снимите задание.`,
      source: 'BACKEND',
      severity: 'MEDIUM',
      orderId: o.id,
      dedupeKey: choiceKey
    });
    return;
  }
  await tickets.resolveByKey(choiceKey);
  await tickets.raise({
    title: `Не удалось определить поставщика (CRM #${o.originalId})`,
    message: `${d.issue}\n\nНазначьте поставщика в карточке задания или сопоставьте поставщика базы («ID в базе товаров» в карточке поставщика) и перепроверьте задание.`,
    source: 'BACKEND',
    severity: 'MEDIUM',
    orderId: o.id,
    dedupeKey: `order:${o.id}:supplier`
  });
  for (const id of d.unmapped) {
    await tickets.raise({
      title: `Поставщик из базы товаров не сопоставлен: ID ${id}`,
      message: `В базе товаров у товаров указан supplier_id = ${id}, а в сервисе нет поставщика с таким «ID в базе товаров». Укажите его в карточке поставщика.`,
      source: 'BACKEND',
      severity: 'MEDIUM',
      dedupeKey: `base-supplier:${id}:unmapped`
    });
  }
}

async function onLookupFailure(orders: CheckedOrder[], err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  state.lastError = message;
  state.consecutiveFailures++;
  console.error('[product-lookup] lookup failed:', message);
  for (const o of orders) {
    const attempt = o.stockCheckAttempts + 1;
    await prisma.order.updateMany({
      where: { id: o.id, taskStatus: { in: CHECKABLE }, stockCheckedAt: null },
      data: { stockCheckAttempts: attempt, stockCheckNextAt: new Date(Date.now() + backoffMs(attempt)), stockCheckError: message.slice(0, 500) }
    });
  }
  // Неверный токен / выключенный модуль не пройдут сами - тикет сразу
  const fatal = err instanceof ProductLookupError && ['token_invalid', 'token_missing', 'token_disabled', 'service_disabled'].includes(err.code);
  if (fatal || state.consecutiveFailures >= env.PRODUCT_LOOKUP_ALERT_AFTER) {
    await tickets.raise({
      title: 'База товаров недоступна - новые задания ждут проверки',
      message: `${message}\n\nЗадания не уходят исполнителю, пока товары не проверены по базе. Если база не заработает - откройте задание и нажмите «Пропустить проверку».`,
      source: 'BACKEND',
      severity: 'HIGH',
      dedupeKey: DOWN_TICKET_KEY
    });
  }
}

async function onLookupSuccess() {
  if (state.consecutiveFailures > 0) await tickets.resolveByKey(DOWN_TICKET_KEY);
  state.consecutiveFailures = 0;
  state.lastError = null;
  state.lastSuccessAt = new Date();
}

// ---------------------------------------------------------------------------
// Действия оператора
// ---------------------------------------------------------------------------

export type DecisionActor = { username?: string; id?: number } | undefined;

const actorName = (a: DecisionActor) => (a?.username ? `user:${a.username}` : 'user');

/**
 * Решение по заданию с товаром на нашем складе.
 * SUPPLIER: AWAITING_DECISION / OWN_STOCK → NEW (уходит BAS).
 * OWN_STOCK: AWAITING_DECISION / NEW / FAILED / CANCELED → OWN_STOCK (BAS не получает). Можно сразу указать ТТН - она уйдёт в CRM.
 */
export async function decide(
  id: number,
  dto: { source: FulfillmentSource; deliveryNumber?: string | null; confirmNoOrder?: boolean },
  actor: DecisionActor
) {
  const order = await prisma.order.findUnique({
    where: { id },
    select: {
      id: true,
      originalId: true,
      taskStatus: true,
      supplierOrderId: true,
      placedAt: true,
      placementUncertain: true,
      deliveryProvider: true,
      deliveryNumber: true,
      decisionReasons: true
    }
  });
  if (!order) throw HttpError.notFound('Задание не найдено');
  if (order.placementUncertain && !dto.confirmNoOrder) {
    throw HttpError.conflict('Проверьте кабинет поставщика и подтвердите в панели, что заказа нет. Иначе возможна двойная отправка');
  }
  const snapshot = { id, taskStatus: order.taskStatus, placementUncertain: order.placementUncertain,
    deliveryNumber: order.deliveryNumber, decisionReasons: { equals: order.decisionReasons } };
  // Решение снимает причины ожидания (склад и BlackBox): оператор видел обе
  const decided = { placementUncertain: false, fulfillment: dto.source, decidedBy: actorName(actor), decidedAt: new Date(), decisionReasons: [] as string[] };

  if (dto.source === 'SUPPLIER') {
    // Поставщик ещё не выбран (товары у разных) - «от поставщика» снимает только склад / BlackBox, задание ждёт выбора
    const choice = order.decisionReasons.includes('SUPPLIER_CHOICE');
    const { count } = await prisma.order.updateMany({
      where: { ...snapshot, AND: { taskStatus: { in: ['AWAITING_DECISION', 'OWN_STOCK'] } } },
      // stockCheckedAt остаётся: проверка пройдена, задание можно выдавать BAS
      data: {
        ...decided,
        decisionReasons: choice ? ['SUPPLIER_CHOICE'] : [],
        taskStatus: choice ? 'AWAITING_DECISION' : 'NEW',
        attempts: 0,
        errorMessage: null,
        failReason: null
      }
    });
    if (!count) throw HttpError.conflict(`Нельзя передать поставщику задание в статусе ${order.taskStatus}`);
  } else {
    // Заказ уже у поставщика - отправка со склада означала бы второй заказ
    if (order.supplierOrderId || order.placedAt) {
      throw HttpError.conflict(
        `У поставщика уже есть заказ ${order.supplierOrderId ?? '(размещён)'} - сначала отмените его у поставщика и снимите задание`
      );
    }
    const ttn = dto.deliveryNumber?.trim() || null;
    const pending = ttn && ttn !== order.deliveryNumber ? await crm.prepareTtn(order, ttn) : null;
    const { count } = await prisma.$transaction(async tx => {
      const result = await tx.order.updateMany({
        where: { ...snapshot, AND: { taskStatus: { in: ['AWAITING_DECISION', 'NEW', 'FAILED', 'CANCELED'] } }, supplierOrderId: null, placedAt: null },
        data: {
          ...decided,
          taskStatus: 'OWN_STOCK',
          lockedBy: null,
          lockedAt: null,
          claimToken: null,
          errorMessage: null,
          failReason: null,
          canceledBy: null,
          ...(ttn && ttn !== order.deliveryNumber && { deliveryNumber: ttn, ...ttnPdf.resetForNumber })
        }
      });
      if (result.count && pending) await crm.enqueue(pending, tx);
      return result;
    });
    if (!count) throw HttpError.conflict(`Нельзя отправить со склада задание в статусе ${order.taskStatus}`);
  }
  await tickets.resolveByKey(stockTicketKey(id));
  await tickets.resolveByKey(reasonTicketKey(id, 'BUYER_RISK'));
  // Со своего склада - выбирать поставщика больше не нужно
  if (dto.source === 'OWN_STOCK') await tickets.resolveByKey(reasonTicketKey(id, 'SUPPLIER_CHOICE'));
}

/** Проверить задание по базе заново (например, остатки на складе изменились) */
export async function recheck(id: number) {
  if (!isEnabled()) throw HttpError.badRequest('Проверка по базе товаров не настроена (PRODUCT_LOOKUP_URL)');
  const failed = await prisma.order.findFirst({
    where: { id, taskStatus: 'FAILED' },
    select: { ...orderSelect, updatedAt: true, placedAt: true, supplierOrderId: true, placementUncertain: true }
  });
  if (failed) return inspectFailure(failed);
  const { count } = await prisma.order.updateMany({
    where: { id, taskStatus: { in: CHECKABLE } },
    data: { stockCheckedAt: null, stockCheckAttempts: 0, stockCheckNextAt: null, stockCheckError: null, fulfillment: null }
  });
  if (!count) throw HttpError.conflict('Перепроверить можно задание в очереди, с ошибкой или ожидающее решения');
  // Ждало решения только из-за склада - возвращается в очередь; если есть и причина BlackBox - остаётся ждать
  await dropReason(prisma, id, 'OWN_STOCK');
  await tickets.resolveByKey(stockTicketKey(id));
  await checkOrders([id]);
}

/** Пропустить проверку (база недоступна, а заказ нужно отправить): задание сразу доступно BAS */
export async function skip(id: number, actor: DecisionActor) {
  const { count } = await prisma.order.updateMany({
    where: { id, taskStatus: { in: CHECKABLE }, stockCheckedAt: null },
    data: { stockCheckedAt: new Date(), stockCheckError: `Проверка пропущена вручную (${actorName(actor)})`, stockCheckNextAt: null }
  });
  if (!count) throw HttpError.conflict('Задание уже проверено или не в очереди');
}

/** Состояние для панели */
export async function getStatus() {
  const [pending, awaiting, ownStock] = isEnabled()
    ? await Promise.all([
        prisma.order.count({ where: { taskStatus: { in: CHECKABLE }, stockCheckedAt: null, refusedAt: null } }),
        prisma.order.count({ where: { taskStatus: 'AWAITING_DECISION', decisionReasons: { has: 'OWN_STOCK' } } }),
        prisma.order.count({ where: { taskStatus: 'OWN_STOCK' } })
      ])
    : [0, 0, 0];
  return {
    enabled: isEnabled(),
    url: env.PRODUCT_LOOKUP_URL ? new URL(env.PRODUCT_LOOKUP_URL).origin : null,
    by: env.PRODUCT_LOOKUP_BY,
    stockField: env.PRODUCT_LOOKUP_STOCK_FIELD,
    supplierField: env.PRODUCT_LOOKUP_SUPPLIER_FIELD,
    stockRule: env.PRODUCT_LOOKUP_STOCK_RULE,
    intervalSec: env.PRODUCT_LOOKUP_INTERVAL_SEC,
    ...state,
    pending,
    awaiting,
    ownStock
  };
}

/** Проверочный поиск из панели: как сервис видит товары по этим артикулам */
export async function test(values: string[]) {
  if (!isEnabled()) throw HttpError.badRequest('Проверка по базе товаров не настроена (PRODUCT_LOOKUP_URL)');
  try {
    const found = await lookup(values);
    return values.map(v => {
      const q = v.trim();
      const products = isSearchable(q) ? (found.get(q) ?? []) : [];
      const m = matchItem(q, products);
      return {
        query: q,
        searchable: isSearchable(q),
        status: m.status,
        sku: m.product?.sku ?? null,
        ownStock: m.ownStock,
        supplierStock: m.supplierStock,
        purchasePrice: m.product?.purchasePrice ?? null,
        products
      };
    });
  } catch (err) {
    if (err instanceof ProductLookupError) throw HttpError.serviceUnavailable(err.message, { code: err.code });
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Фоновая задача
// ---------------------------------------------------------------------------

let timer: NodeJS.Timeout | null = null;
let stopped = true;
let running: Promise<unknown> | null = null;

async function tick() {
  try {
    running = runDue();
    await running;
  } catch (err) {
    console.error('[product-lookup] tick failed', err);
  } finally {
    running = null;
    if (!stopped) timer = setTimeout(tick, env.PRODUCT_LOOKUP_INTERVAL_SEC * 1000);
  }
}

/** Проверить сразу (после синхронизации с CRM), не дожидаясь тика */
export function kick() {
  if (stopped || running || !isEnabled()) return;
  if (timer) clearTimeout(timer);
  void tick();
}

export function startStockChecker() {
  if (!isEnabled()) {
    console.log('[product-lookup] disabled (PRODUCT_LOOKUP_URL / PRODUCT_LOOKUP_TOKEN не заданы)');
    return;
  }
  stopped = false;
  console.log(`[product-lookup] started, every ${env.PRODUCT_LOOKUP_INTERVAL_SEC}s`);
  timer = setTimeout(tick, 2_000);
}

export async function stopStockChecker() {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = null;
  if (running) await running.catch(() => undefined);
}

// Уже проверенные позиции старой очереди и задания, долго ждущие пополнения.
// Обновляем только цену, без повторного решения по складу или переназначения поставщика.
export async function refreshPurchasePrices() {
  if (!isEnabled()) return;
  const due = await prisma.$queryRaw<{ id: number }[]>`
    SELECT i.id FROM order_items i JOIN orders ON orders.id = i.order_id JOIN supplies s ON s.id = orders.supplier_id
    WHERE orders.task_status = 'NEW' AND orders.auto_order AND orders.refused_at IS NULL AND orders.stock_checked_at IS NOT NULL
      AND ${TRACKED} AND ${REQUIRES_BALANCE}
      AND (i.purchase_checked_at IS NULL OR i.purchase_checked_at < ${NOW} - interval '30 minutes'
        OR (i.purchase_price IS NULL AND i.purchase_checked_at < ${NOW} - interval '2 minutes'))
    ORDER BY i.purchase_checked_at ASC NULLS FIRST, i.id LIMIT 100`;
  if (!due.length) return;
  const rows = await prisma.orderItem.findMany({
    where: { id: { in: due.map(row => row.id) }, order: { taskStatus: 'NEW' } },
    select: { id: true, sku: true, baseProductId: true, purchaseCheckedAt: true, product: {select:{article:true}},
      order: {select:{supplier:{select:{lookupSupplierId:true}}}} }
  });
  if (!rows.length) return;
  const values = rows.map(queryOf).filter((q): q is string => !!q && isSearchable(q));
  const found = await lookup(values);
  for (const item of rows) {
    const q = queryOf(item);
    const p = matchItem(q, q ? found.get(q) : undefined).product;
    const supplier = item.order.supplier?.lookupSupplierId;
    const matches = p && (!item.baseProductId || p.productId === item.baseProductId)
      && (!supplier || !p.supplierId || p.supplierId === supplier);
    await prisma.orderItem.updateMany({
      where: {id: item.id, purchaseCheckedAt: item.purchaseCheckedAt, order:{taskStatus:'NEW'}},
      data: {purchasePrice: matches ? p.purchasePrice : null, purchaseCheckedAt:new Date()}
    });
  }
}
