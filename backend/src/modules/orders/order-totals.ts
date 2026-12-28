import { refusalStatusIds } from '@/modules/settings/settings.service';
import { Prisma } from '@/generated/prisma/client';
import { blindIndex } from '@/lib/crypto';
import { normalizePhone } from '@/modules/crm/salesdrive/salesdrive.mapper';
import { isActive as buyerCheckActive } from '@/modules/blackbox/buyer-check.service';
import { BUSY, COST, FRESH, QUEUED, REQUIRES_BALANCE, TRACKED } from '@/modules/suppliers/balance-gate';
import type { ListOrdersQuery, ttnChanges } from './orders.schema';

// Новое расхождение имеет приоритет над предыдущей принятой заменой.
// Первый номер без прежней ТТН не считаем заменой.
const changeState = Prisma.sql`CASE
  WHEN orders.supplier_ttn_review IS NOT NULL THEN CASE
    WHEN NULLIF(orders.supplier_ttn_review->>'from','') IS NULL THEN 'NEW'
    WHEN orders.supplier_ttn_review->>'autoId' IS NOT NULL AND EXISTS (
      SELECT 1 FROM crm_outbox b WHERE b.order_id=orders.id AND b.kind='TTN:auto'
        AND b.status='PENDING' AND b.id::text=orders.supplier_ttn_review->>'autoId'
    ) THEN 'PENDING'
    ELSE 'REVIEW' END
  WHEN NULLIF(orders.supplier_ttn_accepted->>'from','') IS NULL THEN 'NONE'
  WHEN orders.supplier_ttn_accepted->>'automatic'='true' THEN 'AUTO'
  ELSE 'MANUAL' END`;

export async function ttnChangeStates(tx:Prisma.TransactionClient,ids:number[]) {
  if(!ids.length)return new Map<number,(typeof ttnChanges)[number]>();
  const rows=await tx.$queryRaw<{id:number;state:(typeof ttnChanges)[number]}[]>`
    SELECT id, ${changeState} AS state FROM orders WHERE id IN (${Prisma.join(ids)})`;
  return new Map(rows.map(row=>[row.id,row.state]));
}

// Общий предикат для номеров страницы и итогов. Ни фильтры, ни искомый текст
// не интерполируются в SQL как фрагменты запроса.
async function filter(q: ListOrdersQuery) {
  const clauses: Prisma.Sql[] = [];
  if(q.ttnChange)clauses.push(q.ttnChange==='ANY'
    ? Prisma.sql`${changeState} IN ('REVIEW','PENDING','MANUAL','AUTO')`
    : Prisma.sql`${changeState} = ${q.ttnChange}`);
  if (q.taskStatus?.length) {
    const statuses = q.taskStatus.filter(v => v !== 'WAITING_TOP_UP' && v !== 'REFUSED');
    const choices: Prisma.Sql[] = [];
    if (q.taskStatus.includes('REFUSED')) {
      const ids = await refusalStatusIds();
      choices.push(ids.length ? Prisma.sql`(orders.refused_at IS NOT NULL OR orders.crm_status_id IN (${Prisma.join(ids)}))` :
        Prisma.sql`orders.refused_at IS NOT NULL`);
    }
    if (statuses.length) {
      choices.push(Prisma.sql`orders.task_status IN (${Prisma.join(statuses.map(v => Prisma.sql`${v}::task_status`))})`);
    }
    // «Ожидание пополнения» - уточнение NEW из waitInfo. Исключаем ожидание
    // цены, проверки покупателя, свежего баланса и расчёта по другой заявке.
    if (q.taskStatus.includes('WAITING_TOP_UP') && !statuses.includes('NEW')) {
      const checked = (await buyerCheckActive()) ? Prisma.sql`AND orders.buyer_checked_at IS NOT NULL` : Prisma.empty;
      choices.push(Prisma.sql`EXISTS (
        SELECT 1 FROM supplies s WHERE s.id = orders.supplier_id
          AND ${TRACKED} AND ${QUEUED} ${checked}
          AND NOT ${BUSY} AND ${REQUIRES_BALANCE} AND ${FRESH} AND s.balance < ${COST}
      )`);
    }
    clauses.push(Prisma.sql`(${Prisma.join(choices, ' OR ')})`);
  }
  if (q.supplierId) clauses.push(Prisma.sql`orders.supplier_id = ${q.supplierId}`);
  if (q.supplierStatusIds?.length)
    clauses.push(Prisma.sql`EXISTS (
    SELECT 1 FROM supplier_statuses st WHERE st.supplier_id = orders.supplier_id
    AND st.key = orders.supplier_status_code AND st.id IN (${Prisma.join(q.supplierStatusIds)}))`);
  if (q.paymentMethodIds?.length) clauses.push(Prisma.sql`orders.payment_method_id IN (${Prisma.join(q.paymentMethodIds)})`);
  if (q.deliveryMethodIds?.length) clauses.push(Prisma.sql`orders.delivery_company_id IN (${Prisma.join(q.deliveryMethodIds)})`);
  if (q.autoOrder !== undefined) clauses.push(Prisma.sql`orders.auto_order = ${q.autoOrder}`);
  if (q.createdFrom) clauses.push(Prisma.sql`orders.created_at >= (${q.createdFrom}::timestamptz AT TIME ZONE 'UTC')`);
  if (q.createdTo) clauses.push(Prisma.sql`orders.created_at <= (${q.createdTo}::timestamptz AT TIME ZONE 'UTC')`);
  if (q.search) {
    const phone = normalizePhone(q.search);
    const byPhone = phone?.length === 12 ? Prisma.sql`OR orders.recipient_phone_hash = ${blindIndex(phone)}` : Prisma.empty;
    clauses.push(Prisma.sql`(orders.original_id = ${q.search} OR strpos(orders.delivery_number, ${q.search}) > 0
      OR strpos(orders.supplier_order_id, ${q.search}) > 0 ${byPhone})`);
  }
  return clauses.length ? Prisma.join(clauses, ' AND ') : Prisma.sql`TRUE`;
}

type Totals = {
  sales: string | null;
  purchase: string | null;
  profit: string | null;
  payable: string | null;
  unconfirmed: string | null;
  unconfirmedCount: number;
  missingSales: number;
  missingPurchase: number;
  missingProfit: number;
  missingPayment: number;
};

// Суммы считаются в PostgreSQL в numeric, с округлением закупки вверх по каждому
// заказу как при проверке баланса. Для истории берём сохранённые цены без срока давности.
function summary(where: Prisma.Sql) {
  return Prisma.sql`
    -- Вычисляем правило оплаты по шаблону и наложке один раз на заказ для всех пяти сумм.
    WITH matched AS MATERIALIZED (
      SELECT orders.payment_amount AS sale, prices.cost, coalesce(orders.supplier_charged, 0) AS paid,
        CASE
          WHEN orders.task_status IN ('CANCELED','OWN_STOCK') OR orders.fulfillment = 'OWN_STOCK'
            OR orders.refused_at IS NOT NULL OR orders.supplier_canceled_at IS NOT NULL
            OR orders.outcome = 'RETURNED' OR s.payment_mode = 'NONE' THEN 'skip'
          WHEN s.id IS NULL THEN 'unassigned'
          WHEN s.payment_mode = 'BALANCE' AND (orders.balance_exempt OR NOT ${REQUIRES_BALANCE}) THEN 'skip'
          WHEN orders.supplier_charged IS NULL AND (orders.placed_at IS NOT NULL OR orders.supplier_order_id IS NOT NULL
            OR orders.placement_uncertain OR orders.task_status IN ('WAITING_TTN','TTN_RECEIVED','COMPLETED')) THEN 'unknown'
          ELSE 'due' END AS state
      FROM orders LEFT JOIN supplies s ON s.id = orders.supplier_id
      LEFT JOIN LATERAL (
        SELECT CASE WHEN bool_and(i.purchase_price IS NOT NULL AND i.purchase_price > 0 AND i.quantity > 0
            AND (s.lookup_supplier_id IS NULL OR i.base_supplier_id IS NULL OR i.base_supplier_id = s.lookup_supplier_id))
          THEN ceil(sum(i.purchase_price * i.quantity) * 100) / 100 END AS cost
        FROM order_items i WHERE i.order_id = orders.id
      ) prices ON true
      WHERE ${where}
    )
    SELECT count(*)::int AS total,
      (CASE WHEN count(*) = 0 THEN 0 ELSE sum(sale) END)::text AS sales,
      (CASE WHEN count(*) = 0 THEN 0 ELSE sum(cost) END)::text AS purchase,
      (CASE WHEN count(*) = 0 THEN 0 ELSE sum(sale - cost) END)::text AS profit,
      (CASE WHEN count(*) FILTER (WHERE state = 'due') = 0 THEN 0
        ELSE sum(CASE WHEN state = 'due' AND cost IS NOT NULL THEN greatest(cost - paid, 0) END) END)::text AS payable,
      (CASE WHEN count(*) FILTER (WHERE state = 'unknown') = 0 THEN 0
        ELSE sum(cost) FILTER (WHERE state = 'unknown') END)::text AS unconfirmed,
      count(*) FILTER (WHERE state = 'unknown')::int AS "unconfirmedCount",
      count(*) FILTER (WHERE sale IS NULL)::int AS "missingSales",
      count(*) FILTER (WHERE cost IS NULL)::int AS "missingPurchase",
      count(*) FILTER (WHERE sale IS NULL OR cost IS NULL)::int AS "missingProfit",
      count(*) FILTER (WHERE state = 'unassigned' OR (state IN ('due','unknown') AND cost IS NULL))::int AS "missingPayment"
    FROM matched`;
}

export async function orderPage(tx: Prisma.TransactionClient, q: ListOrdersQuery) {
  const where = await filter(q);
  const totals = q.includeTotals ? summary(where) : Prisma.sql`SELECT count(*)::int AS total FROM orders WHERE ${where}`;
  const [{ ids, total, ...amounts }] = await tx.$queryRaw<({ ids: number[]; total: number } & Totals)[]>`
    SELECT aggregate.*, ARRAY(
      SELECT orders.id FROM orders WHERE ${where}
      ORDER BY orders.created_at DESC, orders.id DESC LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}
    ) AS ids FROM (${totals}) aggregate`;
  return { ids, total, totals: q.includeTotals ? amounts : undefined };
}

// Снимок всех страниц под теми же фильтрами. Не загружаем контакты, товары или исходный ответ CRM.
export async function orderSelection(db: Prisma.TransactionClient, q: ListOrdersQuery) {
  const where = await filter(q);
  return db.$queryRaw`
    SELECT orders.id, original_id AS "originalId", updated_at AS "updatedAt",
           task_status::text AS "taskStatus", supplier_id AS "supplierId",
           CASE WHEN supplier_ttn_review IS NOT NULL AND ${changeState} <> 'PENDING' THEN jsonb_build_object(
             'from', supplier_ttn_review->'from', 'to', supplier_ttn_review->'to', 'at', supplier_ttn_review->'at'
           ) END AS "supplierTtnReview"
      FROM orders WHERE ${where}
     ORDER BY orders.created_at DESC, orders.id DESC`;
}
