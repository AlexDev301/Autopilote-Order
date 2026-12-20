import { isConfigured } from '@/modules/product-lookup/product-lookup.client';
import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import * as tickets from '@/modules/tickets/tickets.service';
import { MISSING_CREDENTIALS } from './credentials-gate';

// In all fragments "orders" is the candidate order and "s" is its supplier.
// Require a purchase price for every line, including orders already in the queue.
export const TRACKED = Prisma.sql`s.track_balance AND s.payment_mode = 'BALANCE'`;
export const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
export const COST = Prisma.sql`(
  SELECT CASE WHEN bool_and(i.purchase_price IS NOT NULL AND i.purchase_price > 0 AND i.quantity > 0
                      AND i.purchase_checked_at IS NOT NULL AND i.purchase_checked_at > ${NOW} - interval '1 hour'
                      AND (s.lookup_supplier_id IS NULL OR i.base_supplier_id IS NULL OR i.base_supplier_id = s.lookup_supplier_id))
         THEN ceil(sum(i.quantity * i.purchase_price) * 100) / 100 END
    FROM order_items i WHERE i.order_id = orders.id
)`;
export const FRESH = Prisma.sql`s.balance IS NOT NULL AND s.balance_at IS NOT NULL AND s.balance_at > ${NOW} - interval '15 minutes'`;
export const BUSY = Prisma.sql`EXISTS (SELECT 1 FROM orders busy WHERE busy.supplier_id = s.id AND busy.task_status = 'PROCESSING')`;
export const WAIT_FOR_FUNDS = Prisma.sql`EXISTS (
  SELECT 1 FROM supplies s WHERE s.id = orders.supplier_id AND ${TRACKED}
  AND (${BUSY} OR NOT (${FRESH}) OR (s.balance >= ${COST}) IS NOT TRUE)
)`;

// The supplier row serializes concurrent claims. Recheck in a fresh READ COMMITTED
// statement after acquiring the lock. Consume this snapshot, never the actual funds.
export async function reserve(tx: Prisma.TransactionClient, id: number, supplierId: number) {
  const [s] = await tx.$queryRaw<{ gated: boolean }[]>`
    SELECT (${TRACKED}) AS gated FROM supplies s WHERE s.id = ${supplierId} FOR NO KEY UPDATE`;
  if (!s) return false;
  if (!s.gated) return true;
  const changed = await tx.$executeRaw`
    UPDATE supplies s SET balance_at = NULL, balance_probe_token = NULL, balance_probe_at = NULL
      FROM orders WHERE orders.id = ${id} AND s.id = orders.supplier_id AND s.paused_at IS NULL
      AND NOT ${BUSY} AND ${FRESH} AND s.balance >= ${COST}`;
  return changed === 1;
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
  busy: boolean;
};
export function waitInfo(r: Row) {
  if (r.busy) return { label: 'Ожидание расчёта', reason: 'Исполнитель оформляет другой заказ этого поставщика. Ждём остаток после списания.' };
  if (r.cost === null)
    return {
      label: 'Ожидание цены',
      reason:
        'В базе товаров проверьте поставщика и цены всех позиций (price_cost, price_rrc, price). После обновления сервис проверит их повторно.'
    };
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
      ${COST} AS cost, s.balance, (${FRESH}) AS fresh, ${BUSY} AS busy
    FROM orders JOIN supplies s ON s.id = orders.supplier_id
    WHERE ${TRACKED} AND ${QUEUED}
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
    const code = row.cost === null ? 'price' : row.fresh ? 'low' : 'unknown';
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
