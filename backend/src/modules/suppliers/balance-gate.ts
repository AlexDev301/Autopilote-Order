import { isConfigured } from '@/modules/product-lookup/product-lookup.client';
import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import * as tickets from '@/modules/tickets/tickets.service';
import { MISSING_CREDENTIALS } from './credentials-gate';

// In all fragments "orders" is the candidate order and "s" is its supplier.
// Require a purchase price for every line, including orders already in the queue.
export const TRACKED = Prisma.sql`s.track_balance AND s.payment_mode = 'BALANCE'`;
// Match templates.service.variantChain. Absent templates keep the previous supplier policy.
// Explicit COD rules match SalesDrive IDs. Unknown payment methods follow the template.
const MATCH_TEMPLATE = Prisma.sql`FROM suppliers_templates t
  WHERE t.supplier_id = orders.supplier_id AND t.kind = 'ORDER' AND t.is_active AND (
    t.applies_to = 'ALWAYS'
    OR (orders.ttn_mode = 'SUPPLIER_TTN' AND t.applies_to = 'SUPPLIER_TTN')
    OR (orders.ttn_mode = 'OWN_TTN' AND (t.applies_to = 'OWN_TTN' OR (orders.ttn_file_required AND t.applies_to = 'OWN_TTN_FILE')))
  )
  ORDER BY CASE t.applies_to WHEN 'OWN_TTN_FILE' THEN 0 WHEN 'ALWAYS' THEN 2 ELSE 1 END, t.version DESC
  LIMIT 1`;
export const REQUIRES_BALANCE = Prisma.sql`COALESCE(
  CASE WHEN s.cod_balance_required IS NOT NULL AND EXISTS (
    SELECT 1 FROM payment_methods pm WHERE pm.id = orders.payment_method_id AND pm.crm_code = ANY(s.cod_payment_crm_ids)
  ) THEN s.cod_balance_required END, (
  SELECT t.requires_balance ${MATCH_TEMPLATE}), true)`;
export const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
export const COST = Prisma.sql`(
  SELECT CASE WHEN bool_and(i.purchase_price IS NOT NULL AND i.purchase_price > 0 AND i.quantity > 0
                      AND i.purchase_checked_at IS NOT NULL AND i.purchase_checked_at > ${NOW} - interval '1 hour'
                      AND (s.lookup_supplier_id IS NULL OR i.base_supplier_id IS NULL OR i.base_supplier_id = s.lookup_supplier_id))
         THEN ceil(sum(i.quantity * i.purchase_price) * 100) / 100 END
    FROM order_items i WHERE i.order_id = orders.id
)`;
export const FRESH = Prisma.sql`s.balance IS NOT NULL AND s.balance_at IS NOT NULL AND s.balance_at > ${NOW} - make_interval(mins => s.balance_fresh_min)`;
// Шаблон запрашивает отдельное чтение кабинета до выдачи. Ручной остаток и отчёт
// предыдущего заказа не считаются проверкой. reserve потребляет результат один раз.
export const NEEDS_PROBE = Prisma.sql`EXISTS (
  SELECT 1 FROM suppliers_forms f JOIN suppliers_forms_selectors fs ON fs."supplierFormId" = f.id
  WHERE f."supplierTemplateId" = (SELECT t.id ${MATCH_TEMPLATE}) AND f.page_type = 'OTHER'
    AND fs.action = 'READ' AND fs.options @> '{"var":"balance","optionalBalancePage":true,"beforeOrder":true}'::jsonb
)`;
export const PROBED = Prisma.sql`(s.balance_probe_token IS NULL AND s.balance_probe_at IS NOT NULL
  AND s.balance_at IS NOT NULL AND s.balance_at >= s.balance_probe_at
  AND s.balance_at > ${NOW} - interval '2 minutes' AND ${FRESH})`;
const VERIFIED = Prisma.sql`(NOT ${NEEDS_PROBE} OR ${PROBED})`;
export const BUSY = Prisma.sql`EXISTS (SELECT 1 FROM orders busy WHERE busy.supplier_id = s.id AND busy.task_status = 'PROCESSING')`;
export const WAIT_FOR_FUNDS = Prisma.sql`EXISTS (
  SELECT 1 FROM supplies s WHERE s.id = orders.supplier_id AND ${TRACKED}
  AND (${BUSY} OR (${REQUIRES_BALANCE} AND (NOT (${FRESH}) OR NOT ${VERIFIED} OR (s.balance >= ${COST}) IS NOT TRUE)))
)`;

// The supplier row serializes concurrent claims. Recheck in a fresh READ COMMITTED
// statement after acquiring the lock. Consume this snapshot, never the actual funds.
export async function reserve(tx: Prisma.TransactionClient, id: number, supplierId: number) {
  const [s] = await tx.$queryRaw<{ gated: boolean }[]>`
    SELECT (${TRACKED}) AS gated FROM supplies s WHERE s.id = ${supplierId} AND s.paused_at IS NULL FOR NO KEY UPDATE`;
  if (!s) return null;
  if (!s.gated) return { balanceExempt: false };
  // Keep one checkout per tracked account even when the order does not debit it.
  const [policy] = await tx.$queryRaw<{ required: boolean }[]>`
    SELECT ${REQUIRES_BALANCE} AS required FROM orders JOIN supplies s ON s.id = orders.supplier_id
    WHERE orders.id = ${id} AND s.id = ${supplierId} AND NOT ${BUSY}`;
  if (!policy) return null;
  if (!policy.required) return { balanceExempt: true };
  const changed = await tx.$executeRaw`
    UPDATE supplies s SET balance_at = NULL, balance_probe_token = NULL, balance_probe_at = NULL
      FROM orders WHERE orders.id = ${id} AND s.id = orders.supplier_id AND s.paused_at IS NULL
      AND NOT ${BUSY} AND ${FRESH} AND ${VERIFIED} AND s.balance >= ${COST}`;
  return changed === 1 ? { balanceExempt: false } : null;
}

export const QUEUED = Prisma.sql`
  ${isConfigured() ? Prisma.sql`orders.stock_checked_at IS NOT NULL AND` : Prisma.empty}
  orders.task_status = 'NEW' AND orders.auto_order AND NOT orders.placement_uncertain
  AND orders.refused_at IS NULL AND orders.data_issue IS NULL AND s.paused_at IS NULL
  AND (orders.retry_at IS NULL OR orders.retry_at <= ${NOW})
  AND (orders.ttn_mode = 'SUPPLIER_TTN' OR (orders.ttn_mode = 'OWN_TTN' AND orders.delivery_number IS NOT NULL
    AND (NOT orders.ttn_file_required OR orders.ttn_file_key IS NOT NULL))) AND NOT ${MISSING_CREDENTIALS}`;

type Row = {
  id: number;
  originalId: string;
  supplierId: number;
  name: string | null;
  cost: Prisma.Decimal | null;
  balance: Prisma.Decimal | null;
  fresh: boolean;
  verified?: boolean;
  busy: boolean;
  muted: string[];
};
export function waitInfo(r: Row) {
  if (r.busy) return { label: 'Ожидание расчёта', reason: 'Исполнитель оформляет другой заказ этого поставщика. Ждём завершения оформления.' };
  if (r.cost === null)
    return {
      label: 'Ожидание цены',
      reason:
        'В базе товаров проверьте поставщика и цены всех позиций (price_cost, price_rrc, price). После обновления сервис проверит их повторно.'
    };
  if (r.verified === false && (r.balance === null || r.balance.gte(r.cost)))
    return { label: 'Проверка баланса', reason: 'Перед выдачей задания исполнитель сверит доступный остаток в кабинете поставщика.' };
  if (!r.fresh || r.balance === null)
    return {
      label: 'Ожидание баланса',
      reason: `Нужен свежий остаток в кабинете. Для заказа нужно ${r.cost.toFixed(2)} грн. Проверьте шаблон чтения баланса или укажите текущую сумму в карточке поставщика.`
    };
  if (r.balance.lt(r.cost))
    return {
      label: 'Ожидание пополнения',
      reason: `Для заказа нужно ${r.cost.toFixed(2)} грн, на балансе ${r.balance.toFixed(2)} грн. Не хватает ${r.cost.minus(r.balance).toFixed(2)} грн.`
    };
  return null;
}

export async function waiting(ids?: number[]) {
  if (ids && !ids.length) return new Map<number, NonNullable<ReturnType<typeof waitInfo>> & { row: Row }>();
  const rows = await prisma.$queryRaw<Row[]>`
    SELECT orders.id, orders.original_id AS "originalId", s.id AS "supplierId", s.name,
      ${COST} AS cost, s.balance, (${FRESH}) AS fresh, ${VERIFIED} AS verified, ${BUSY} AS busy, s.muted_balance_alerts AS muted
    FROM orders JOIN supplies s ON s.id = orders.supplier_id
    WHERE ${TRACKED} AND ${QUEUED} AND (${REQUIRES_BALANCE} OR ${BUSY})
      ${ids ? Prisma.sql`AND orders.id IN (${Prisma.join(ids)})` : Prisma.empty}
    ORDER BY orders.created_at, orders.id`;
  const result = new Map<number, NonNullable<ReturnType<typeof waitInfo>> & { row: Row }>();
  for (const row of rows) {
    const info = waitInfo(row);
    if (info) result.set(row.id, { row, ...info });
  }
  return result;
}

// One open ticket per supplier and cause. Existing Telegram subscriptions deliver it.
export async function alarmBalance() {
  const blocked = await waiting();
  const keep = new Set<string>();
  const busy = new Set<number>();
  for (const { row, label, reason } of blocked.values()) {
    if (row.busy) {
      busy.add(row.supplierId);
      continue;
    }
    // Штатная сверка перед выдачей не должна создавать тикет на каждый заказ.
    if (label === 'Проверка баланса' && row.fresh) continue;
    const code = row.cost === null ? 'price' : row.fresh ? 'low' : 'unknown';
    if (row.muted.includes(code)) continue;
    const key = `supplier:${row.supplierId}:funds:${code}`;
    if (keep.has(key)) continue;
    keep.add(key);
    await tickets.raise({
      dedupeKey: key,
      orderId: row.id,
      source: 'BACKEND',
      severity: 'HIGH',
      title: `${label} · ${row.name ?? row.supplierId} · CRM #${row.originalId}`,
      message: reason + ' Задание остаётся в очереди. При достаточном балансе оно уйдёт в работу автоматически.'
    });
  }
  const open = await prisma.ticket.findMany({
    where: { status: { in: ['OPEN', 'PROCESSING'] }, dedupeKey: { startsWith: 'supplier:', contains: ':funds:' } },
    select: { dedupeKey: true }
  });
  for (const { dedupeKey: key } of open) {
    if (key && !keep.has(key) && !busy.has(Number(key.split(':')[1]))) await tickets.resolveByKey(key);
  }
}
