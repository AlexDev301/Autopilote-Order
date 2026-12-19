import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { decryptOpt } from '@/lib/crypto';
import { HttpError } from '@/shared/errors/http-error';
import { CALL_STATUSES, OPEN_CALL_STATUSES, type CallReason, type CallStatus } from '@/modules/calls/call-list.service';
import * as outcomes from '@/modules/crm/outcome-tracker.service';

/**
 * Аналитика за период: сколько заказов пришло из CRM, сколько оформлено, чего не было в наличии,
 * разбивка по дням и поставщикам, и список заказов для обзвона покупателей.
 *
 * Период - [from, to) по дате поступления заказа в сервис (created_at), список обзвона - по дате пометки (call_marked_at).
 * Дни считаются в часовом поясе tz (по умолчанию Europe/Kyiv), чтобы «сегодня» совпадало с днём оператора.
 */

export interface PeriodQuery {
  from: string;
  to: string;
  tz?: string;
  supplierId?: number;
}

/** Старые и новые имена одного пояса: браузер может прислать любое, а Postgres знать только одно из них */
const TZ_ALIASES: Record<string, string[]> = {
  'Europe/Kiev': ['Europe/Kyiv'],
  'Europe/Kyiv': ['Europe/Kiev'],
  'Europe/Uzhgorod': ['Europe/Kyiv', 'Europe/Kiev'],
  'Europe/Zaporozhye': ['Europe/Kyiv', 'Europe/Kiev']
};

/** Как считать «день» в SQL: имя пояса, известное Postgres, или (если он не знает ни одного варианта) сдвиг от UTC */
export interface TzPlan {
  tz: string;
  pgTz: string | null;
  offsetMin: number;
}

const pgTzCache = new Map<string, boolean>();
async function pgKnows(name: string): Promise<boolean> {
  if (!pgTzCache.has(name)) {
    const rows = await prisma.$queryRaw<{ ok: number }[]>`SELECT 1 AS ok FROM pg_timezone_names WHERE name = ${name} LIMIT 1`;
    pgTzCache.set(name, rows.length > 0);
  }
  return pgTzCache.get(name)!;
}

/** Смещение пояса от UTC в минутах на момент at (Kyiv зимой: +120) */
export function offsetMinutes(tz: string, at: Date): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .formatToParts(at)
      .map(p => [p.type, p.value])
  );
  const local = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!);
  return Math.round((local - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
}

/**
 * Часовой пояс для группировки по дням. Неизвестный и Node, и браузеру - 400.
 * Postgres может не знать имя (у новых версий нет «Europe/Kiev», у старых - «Europe/Kyiv»):
 * пробуем варианты, а если не подошёл ни один - считаем по смещению от UTC (без ошибки).
 */
export async function planTz(tz: string, at: Date, knows: (name: string) => Promise<boolean> = pgKnows): Promise<TzPlan> {
  let canonical: string;
  try {
    canonical = new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone;
  } catch {
    throw HttpError.badRequest(`Неизвестный часовой пояс: ${tz}`);
  }
  for (const name of [...new Set([tz, canonical, ...(TZ_ALIASES[tz] ?? []), ...(TZ_ALIASES[canonical] ?? [])])]) {
    if (await knows(name)) return { tz, pgTz: name, offsetMin: 0 };
  }
  // TODO(review): при переходе на летнее время внутри периода дни у границы сдвинутся на час
  return { tz, pgTz: null, offsetMin: offsetMinutes(tz, at) };
}

/** Местное время столбца для группировки по дням */
function localTs(column: Prisma.Sql, plan: TzPlan): Prisma.Sql {
  return plan.pgTz
    ? Prisma.sql`((${column} AT TIME ZONE 'UTC') AT TIME ZONE ${plan.pgTz})`
    : Prisma.sql`(${column} + make_interval(mins => ${plan.offsetMin}::int))`;
}

function range(q: PeriodQuery) {
  const from = new Date(q.from);
  const to = new Date(q.to);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) throw HttpError.badRequest('Неверный период');
  if (to.getTime() - from.getTime() > 400 * 86_400_000) throw HttpError.badRequest('Период не больше 400 дней');
  return { from, to };
}

/** Условие «создан в периоде» (+ поставщик). created_at хранится в UTC без пояса */
function periodWhere(column: Prisma.Sql, from: Date, to: Date, supplierId?: number) {
  return Prisma.sql`${column} >= (${from.toISOString()}::timestamptz AT TIME ZONE 'UTC')
    AND ${column} < (${to.toISOString()}::timestamptz AT TIME ZONE 'UTC')
    ${supplierId ? Prisma.sql`AND o.supplier_id = ${supplierId}` : Prisma.empty}`;
}

const n = (v: unknown) => Number(v ?? 0);

/** «Нет товара»: BAS не нашёл у поставщика, или по базе нет нигде */
const NO_STOCK_SQL = Prisma.sql`(o.fail_reason = 'OUT_OF_STOCK' OR o.call_reason IN ('OUT_OF_STOCK', 'NO_STOCK'))`;
/** Оформлено у поставщика или отправлено со своего склада */
const SHIPPED_SQL = Prisma.sql`(o.placed_at IS NOT NULL OR o.task_status = 'OWN_STOCK')`;
/** Отправлено: есть ТТН у оформленного заказа (у поставщика или со своего склада) */
const SENT_SQL = Prisma.sql`(o.delivery_number IS NOT NULL AND (o.placed_at IS NOT NULL OR o.task_status = 'OWN_STOCK' OR o.fulfillment = 'OWN_STOCK'))`;

export async function summary(q: PeriodQuery) {
  const { from, to } = range(q);
  const plan = await planTz(q.tz ?? 'Europe/Kyiv', from);
  const tz = plan.tz;
  const where = periodWhere(Prisma.sql`o.created_at`, from, to, q.supplierId);

  const [totals] = await prisma.$queryRaw<Record<string, unknown>[]>`
    SELECT
      count(*)                                                                   AS received,
      count(*) FILTER (WHERE o.placed_at IS NOT NULL)                            AS placed,
      count(*) FILTER (WHERE o.task_status = 'OWN_STOCK')                        AS own_stock,
      count(*) FILTER (WHERE ${SENT_SQL})                                        AS sent,
      count(*) FILTER (WHERE ${SENT_SQL} AND o.outcome IS NULL AND o.refused_at IS NULL) AS in_transit,
      count(*) FILTER (WHERE o.outcome = 'DELIVERED')                            AS delivered,
      count(*) FILTER (WHERE o.outcome = 'RETURNED')                             AS returned,
      coalesce(sum(o.payment_amount) FILTER (WHERE o.outcome = 'DELIVERED'), 0)  AS amount_delivered,
      count(*) FILTER (WHERE ${NO_STOCK_SQL})                                    AS no_stock,
      count(*) FILTER (WHERE o.fail_reason = 'PRICE_CHANGED')                    AS price_changed,
      count(*) FILTER (WHERE o.task_status = 'FAILED')                           AS failed,
      count(*) FILTER (WHERE o.task_status = 'CANCELED')                         AS canceled,
      count(*) FILTER (WHERE o.task_status IN ('NEW', 'PROCESSING'))             AS in_queue,
      count(*) FILTER (WHERE o.task_status = 'AWAITING_DECISION')                AS awaiting_decision,
      count(*) FILTER (WHERE o.task_status = 'WAITING_TTN')                      AS waiting_ttn,
      count(*) FILTER (WHERE o.buyer_risk = 'FLAGGED')                           AS buyer_flagged,
      count(*) FILTER (WHERE o.refused_at IS NOT NULL)                           AS refused,
      coalesce(sum(o.payment_amount), 0)                                         AS amount_received,
      coalesce(sum(o.payment_amount) FILTER (WHERE ${SHIPPED_SQL}), 0)           AS amount_shipped,
      coalesce(sum(o.payment_amount) FILTER (WHERE ${NO_STOCK_SQL}), 0)          AS amount_no_stock,
      avg(extract(epoch FROM (o.placed_at - o.created_at)) / 60)
        FILTER (WHERE o.placed_at IS NOT NULL)                                   AS avg_place_min
    FROM orders o
    WHERE ${where}`;

  const byDayRows = await prisma.$queryRaw<Record<string, unknown>[]>`
    SELECT to_char(date_trunc('day', ${localTs(Prisma.sql`o.created_at`, plan)}), 'YYYY-MM-DD') AS day,
           count(*)                                                    AS received,
           count(*) FILTER (WHERE ${SHIPPED_SQL})                      AS shipped,
           count(*) FILTER (WHERE ${NO_STOCK_SQL})                     AS no_stock,
           count(*) FILTER (WHERE o.task_status = 'FAILED' AND NOT ${NO_STOCK_SQL}) AS failed_other
      FROM orders o
     WHERE ${where}
     GROUP BY 1 ORDER BY 1`;

  const bySupplierRows = await prisma.$queryRaw<Record<string, unknown>[]>`
    SELECT o.supplier_id, s.name,
           count(*)                                                AS received,
           count(*) FILTER (WHERE o.placed_at IS NOT NULL)         AS placed,
           count(*) FILTER (WHERE o.task_status = 'OWN_STOCK')     AS own_stock,
           count(*) FILTER (WHERE ${SENT_SQL})                     AS sent,
           count(*) FILTER (WHERE o.outcome = 'DELIVERED')         AS delivered,
           count(*) FILTER (WHERE o.outcome = 'RETURNED')          AS returned,
           count(*) FILTER (WHERE ${NO_STOCK_SQL})                 AS no_stock,
           count(*) FILTER (WHERE o.fail_reason = 'PRICE_CHANGED') AS price_changed,
           count(*) FILTER (WHERE o.task_status = 'FAILED')        AS failed
      FROM orders o
      LEFT JOIN supplies s ON s.id = o.supplier_id
     WHERE ${where}
     GROUP BY o.supplier_id, s.name
     ORDER BY count(*) DESC`;

  // Каких товаров чаще всего нет: позиции, которых не нашёл BAS или которых по базе нет нигде
  const missingRows = await prisma.$queryRaw<Record<string, unknown>[]>`
    SELECT coalesce(i.base_sku, i.sku, p.article)              AS sku,
           coalesce(i.name, i.base_name, p.name)               AS name,
           count(DISTINCT o.id)                                AS orders,
           coalesce(sum(i.quantity), 0)                        AS quantity
      FROM order_items i
      JOIN orders o ON o.id = i.order_id
      JOIN products p ON p.id = i.product_id
     WHERE ${where}
       AND (i.supplier_issue = 'OUT_OF_STOCK'
            OR (i.supplier_stock_qty = 0 AND coalesce(i.own_stock_qty, 0) < i.quantity))
     GROUP BY 1, 2
     ORDER BY count(DISTINCT o.id) DESC, 2
     LIMIT 10`;

  // Обзвон: заказы, помеченные в этом периоде, по статусу звонка
  const callRows = await prisma.$queryRaw<{ call_status: string; count: bigint }[]>`
    SELECT o.call_status, count(*) AS count
      FROM orders o
     WHERE o.call_status IS NOT NULL AND ${periodWhere(Prisma.sql`o.call_marked_at`, from, to, q.supplierId)}
     GROUP BY o.call_status`;
  // Ждут звонка - за всё время (то, что не обзвонили вчера, никуда не делось)
  const [openCalls] = await prisma.$queryRaw<{ count: bigint }[]>`
    SELECT count(*) AS count FROM orders o
     WHERE o.call_status IN (${Prisma.join(OPEN_CALL_STATUSES)})
       ${q.supplierId ? Prisma.sql`AND o.supplier_id = ${q.supplierId}` : Prisma.empty}`;

  const t = totals ?? {};
  return {
    period: { from: from.toISOString(), to: to.toISOString(), tz },
    // Отмечены ли статусы «забрал» / «возврат» - без них «забрано» всегда 0
    outcomeTracking: await outcomes.trackerStatus(),
    totals: {
      received: n(t.received),
      placed: n(t.placed),
      ownStock: n(t.own_stock),
      sent: n(t.sent),
      inTransit: n(t.in_transit),
      delivered: n(t.delivered),
      returned: n(t.returned),
      amountDelivered: n(t.amount_delivered),
      noStock: n(t.no_stock),
      priceChanged: n(t.price_changed),
      failed: n(t.failed),
      canceled: n(t.canceled),
      inQueue: n(t.in_queue),
      awaitingDecision: n(t.awaiting_decision),
      waitingTtn: n(t.waiting_ttn),
      buyerFlagged: n(t.buyer_flagged),
      refused: n(t.refused),
      amountReceived: n(t.amount_received),
      amountShipped: n(t.amount_shipped),
      amountNoStock: n(t.amount_no_stock),
      avgPlaceMinutes: t.avg_place_min === null || t.avg_place_min === undefined ? null : Math.round(n(t.avg_place_min))
    },
    byDay: fillDays(
      from,
      to,
      tz,
      byDayRows.map(r => ({
        day: String(r.day),
        received: n(r.received),
        shipped: n(r.shipped),
        noStock: n(r.no_stock),
        failedOther: n(r.failed_other)
      }))
    ),
    bySupplier: bySupplierRows.map(r => ({
      supplierId: r.supplier_id === null ? null : n(r.supplier_id),
      name: (r.name as string | null) ?? null,
      received: n(r.received),
      placed: n(r.placed),
      ownStock: n(r.own_stock),
      sent: n(r.sent),
      delivered: n(r.delivered),
      returned: n(r.returned),
      noStock: n(r.no_stock),
      priceChanged: n(r.price_changed),
      failed: n(r.failed)
    })),
    topMissing: missingRows.map(r => ({
      sku: (r.sku as string | null) ?? null,
      name: (r.name as string | null) ?? null,
      orders: n(r.orders),
      quantity: n(r.quantity)
    })),
    calls: {
      byStatus: Object.fromEntries(CALL_STATUSES.map(s => [s, n(callRows.find(r => r.call_status === s)?.count)])) as Record<CallStatus, number>,
      openTotal: n(openCalls?.count)
    }
  };
}

interface DayRow {
  day: string;
  received: number;
  shipped: number;
  noStock: number;
  failedOther: number;
}

/** Дни периода без заказов - нулями, чтобы график шёл без пропусков */
function fillDays(from: Date, to: Date, tz: string, rows: DayRow[]): DayRow[] {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  const byDay = new Map(rows.map(r => [r.day, r]));
  const out: DayRow[] = [];
  const seen = new Set<string>();
  // Шаг 6 часов: переходы на летнее время не теряют и не дублируют дни
  for (let t = from.getTime(); t < to.getTime(); t += 6 * 3_600_000) {
    const day = fmt.format(new Date(t));
    if (seen.has(day)) continue;
    seen.add(day);
    out.push(byDay.get(day) ?? { day, received: 0, shipped: 0, noStock: 0, failedOther: 0 });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Список для обзвона
// ---------------------------------------------------------------------------

export interface CallListQuery extends PeriodQuery {
  callStatus?: CallStatus[];
  reason?: CallReason;
  /** Номер заказа CRM */
  q?: string;
  page: number;
  pageSize: number;
  /** Все пометки, без фильтра по периоду (для «кому ещё не позвонили») */
  allTime?: boolean;
}

function callWhere(q: CallListQuery): Prisma.OrderWhereInput {
  const where: Prisma.OrderWhereInput = { callStatus: q.callStatus?.length ? { in: q.callStatus } : { not: null } };
  if (!q.allTime) {
    const { from, to } = range(q);
    where.callMarkedAt = { gte: from, lt: to };
  }
  if (q.reason) where.callReason = q.reason;
  if (q.supplierId) where.supplierId = q.supplierId;
  if (q.q) where.originalId = { contains: q.q.trim() };
  return where;
}

const callSelect = {
  id: true,
  originalId: true,
  createdAt: true,
  taskStatus: true,
  failReason: true,
  callReason: true,
  callStatus: true,
  callNote: true,
  callMarkedAt: true,
  callUpdatedAt: true,
  callUpdatedBy: true,
  recipientName: true,
  recipientPhone: true,
  paymentAmount: true,
  supplier: { select: { id: true, name: true } },
  customer: { select: { first_name: true, last_name: true, phone: true } },
  items: {
    select: {
      id: true,
      name: true,
      variant: true,
      quantity: true,
      sku: true,
      baseSku: true,
      supplierIssue: true,
      ownStockQty: true,
      supplierStockQty: true,
      product: { select: { name: true, article: true } }
    },
    orderBy: { id: 'asc' }
  }
} satisfies Prisma.OrderSelect;

type CallRow = Prisma.OrderGetPayload<{ select: typeof callSelect }>;

/** Строка обзвона: ПДн расшифрованы (только для пользователей панели) */
function presentCall(o: CallRow) {
  const customerName = [decryptOpt(o.customer.first_name), decryptOpt(o.customer.last_name)].filter(Boolean).join(' ') || null;
  return {
    id: o.id,
    originalId: o.originalId,
    createdAt: o.createdAt,
    taskStatus: o.taskStatus,
    failReason: o.failReason,
    callReason: o.callReason,
    callStatus: o.callStatus,
    callNote: o.callNote,
    callMarkedAt: o.callMarkedAt,
    callUpdatedAt: o.callUpdatedAt,
    callUpdatedBy: o.callUpdatedBy,
    paymentAmount: o.paymentAmount === null ? null : Number(o.paymentAmount),
    supplier: o.supplier,
    buyerName: decryptOpt(o.recipientName) ?? customerName,
    phone: decryptOpt(o.recipientPhone) ?? decryptOpt(o.customer.phone),
    items: o.items.map(i => ({
      id: i.id,
      name: i.name ?? i.product.name,
      variant: i.variant,
      quantity: i.quantity,
      sku: i.baseSku ?? i.sku ?? i.product.article,
      supplierIssue: i.supplierIssue,
      ownStockQty: i.ownStockQty,
      supplierStockQty: i.supplierStockQty,
      // Именно этой позиции нет: BAS не нашёл, или по базе нет нигде
      missing: i.supplierIssue === 'OUT_OF_STOCK' || (i.supplierStockQty === 0 && (i.ownStockQty ?? 0) < i.quantity)
    }))
  };
}

export async function callList(q: CallListQuery) {
  const where = callWhere(q);
  const [total, rows] = await Promise.all([
    prisma.order.count({ where }),
    prisma.order.findMany({
      where,
      select: callSelect,
      // Сначала те, кому ещё не звонили, внутри - самые старые пометки
      orderBy: [{ callStatus: 'desc' }, { callMarkedAt: 'asc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize
    })
  ]);
  return { items: rows.map(presentCall), total, page: q.page, limit: q.pageSize };
}

const REASON_TEXT: Record<string, string> = {
  OUT_OF_STOCK: 'Нет у поставщика',
  NO_STOCK: 'Нет по базе (ни у нас, ни у поставщика)',
  PRICE_CHANGED: 'Другая цена у поставщика',
  MANUAL: 'Отметил оператор'
};
const STATUS_TEXT: Record<string, string> = {
  TO_CALL: 'Позвонить',
  NO_ANSWER: 'Не дозвонились',
  WAIT: 'Подождёт',
  INFORMED: 'Сообщили',
  CANCELED: 'Отказался',
  DONE: 'Закрыто'
};

/** CSV для обзвона (Excel: «;» и BOM, чтобы кириллица открылась без настроек) */
export async function callListCsv(q: Omit<CallListQuery, 'page' | 'pageSize'>, tz = 'Europe/Kyiv') {
  const rows = await prisma.order.findMany({
    where: callWhere({ ...q, page: 1, pageSize: 1 }),
    select: callSelect,
    orderBy: [{ callStatus: 'desc' }, { callMarkedAt: 'asc' }],
    take: 5000
  });
  const fmt = new Intl.DateTimeFormat('ru-RU', { timeZone: tz, dateStyle: 'short', timeStyle: 'short' });
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = ['Заказ CRM', 'Дата пометки', 'Покупатель', 'Телефон', 'Товар', 'Поставщик', 'Причина', 'Статус звонка', 'Заметка', 'Сумма'];
  const lines = rows.map(presentCall).map(r =>
    [
      r.originalId,
      r.callMarkedAt ? fmt.format(r.callMarkedAt) : '',
      r.buyerName,
      r.phone,
      r.items
        .filter(i => i.missing || r.items.length === 1)
        .map(i => `${i.name}${i.variant ? ` (${i.variant})` : ''} x${i.quantity}`)
        .join(', ') || r.items.map(i => i.name).join(', '),
      r.supplier?.name,
      REASON_TEXT[r.callReason ?? ''] ?? r.callReason,
      STATUS_TEXT[r.callStatus ?? ''] ?? r.callStatus,
      r.callNote,
      r.paymentAmount
    ]
      .map(esc)
      .join(';')
  );
  return '﻿' + [header.join(';'), ...lines].join('\r\n');
}
