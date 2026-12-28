import { randomUUID } from 'node:crypto';
import { Prisma } from '@/generated/prisma/client';
import { decrypt } from '@/lib/crypto';
import { prisma } from '@/lib/prisma';
import { API_MONITOR_ON, applyFields, NOW } from '@/modules/orders/checks.service';
import * as tickets from '@/modules/tickets/tickets.service';
import { getAdapter } from './registry';
import { SupplierApiError, type SupplierApiAdapter } from './types';

// Мониторинг заказов через API поставщика (вместо шаблонов «Статус» и «ТТН» и исполнителя).
// Те же правила, что у проверок исполнителя (checks.service):
//   ТТН    - задание ждёт ТТН (WAITING_TTN), раз в ttnCheckIntervalMin;
//   статус - заказ размещён, раз в statusCheckIntervalMin в течение statusCheckDays, пока статус не конечный и не отмена.
// Одним запросом проверяется пачка заказов (до maxBatch адаптера); из ответа берутся и статус, и ТТН.
// Шаблоны мониторинга для такого поставщика не нужны: проверки исполнителю не выдаются.

const TICK_MS = 60_000;
/** Сколько пачек за один проход по поставщику (чтобы один поставщик не занял весь тик) */
const MAX_BATCHES = 20;

const TTN_DUE = (force: boolean) => Prisma.sql`(
  o.task_status = 'WAITING_TTN'::task_status
  ${force ? Prisma.empty : Prisma.sql`AND COALESCE(o.next_ttn_check_at, o.placed_at) <= ${NOW}`}
)`;
const STATUS_DUE = (force: boolean) => Prisma.sql`(
  o.task_status IN ('WAITING_TTN'::task_status, 'TTN_RECEIVED'::task_status, 'COMPLETED'::task_status)
  AND NOT o.status_monitor_done
  AND o.placed_at > ${NOW} - make_interval(days => s.status_check_days)
  ${force ? Prisma.empty : Prisma.sql`AND COALESCE(o.next_status_check_at, o.placed_at) <= ${NOW}`}
)`;

type Claimed = { id: number; supplier_order_id: string; check_token: string; placed_at: Date | null };

/**
 * Взять пачку заказов поставщика, которым пора проверка, и сразу перенести следующую проверку на интервал вперёд
 * (атомарно, FOR UPDATE SKIP LOCKED: два экземпляра сервиса не проверят один заказ дважды).
 * force - без учёта времени следующей проверки («Проверить сейчас» в панели); exclude - уже проверенные в этом проходе.
 */
async function claimBatch(supplierId: number, limit: number, force: boolean, exclude: number[], selectionIds?: number[]) {
  const token = randomUUID();
  if (selectionIds && !selectionIds.length) return [];
  const selection = selectionIds
    ? Prisma.sql`o.id IN (${Prisma.join(selectionIds)}) AND o.placed_at IS NOT NULL AND o.task_status IN ('WAITING_TTN','TTN_RECEIVED','COMPLETED','FAILED')`
    : Prisma.sql`(${TTN_DUE(force)} OR ${STATUS_DUE(force)})`;
  const notIn = exclude.length ? Prisma.sql`AND o.id NOT IN (${Prisma.join(exclude)})` : Prisma.empty;
  return prisma.$queryRaw<Claimed[]>`
    WITH cand AS (
      SELECT o.id
        FROM orders o
        JOIN supplies s ON s.id = o.supplier_id
       WHERE o.supplier_id = ${supplierId}
         AND ${API_MONITOR_ON}
         AND o.supplier_order_id IS NOT NULL
         AND o.supplier_canceled_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM supplier_cancellations c WHERE c.order_id = o.id AND c.state IN ('PENDING','CLAIMED','AUTHORIZED'))
         AND o.check_token IS NULL AND ${selection}
         ${notIn}
       ORDER BY o.placed_at ASC, o.id ASC
       LIMIT ${limit}
       FOR UPDATE OF o SKIP LOCKED
    )
    UPDATE orders u
       SET check_token=${token}, check_locked_at=${NOW}, check_locked_by='supplier-api',check_kind=NULL,
           manual_ttn_check=false,manual_status_check=false,
           next_ttn_check_at = CASE WHEN u.task_status = 'WAITING_TTN'::task_status
                                    THEN ${NOW} + make_interval(mins => s.ttn_check_interval_min) ELSE u.next_ttn_check_at END,
           next_status_check_at = ${NOW} + make_interval(mins => s.status_check_interval_min)
      FROM cand, supplies s
     WHERE u.id = cand.id AND s.id = u.supplier_id
    RETURNING u.id, u.supplier_order_id,u.check_token,u.placed_at`;
}

export type SupplierRunResult = {
  supplierId: number;
  checked: number;
  ttn: number;
  statusChanged: number;
  canceled: number;
  notFound: string[];
  badIds: string[];
  error?: string;
};

async function recordError(supplier: { id: number; name: string | null }, err: SupplierApiError | Error) {
  const message = err.message.slice(0, 500);
  await prisma.supplier.update({ where: { id: supplier.id }, data: { apiLastError: message, apiLastErrorAt: new Date() } });
  await tickets.raise({
    title: `API поставщика «${supplier.name ?? supplier.id}» не работает`,
    message: `${message}. Статус и ТТН заказов этого поставщика сейчас не проверяются. Проверьте токен API в настройках поставщика.`,
    source: 'BACKEND',
    severity: err instanceof SupplierApiError && err.auth ? 'HIGH' : 'MEDIUM',
    // Один открытый тикет на поставщика
    dedupeKey: `supplier:${supplier.id}:api`
  });
}

async function recordOk(supplierId: number) {
  await prisma.supplier.update({
    where: { id: supplierId },
    data: { apiLastOkAt: new Date(), apiLastError: null, apiLastErrorAt: null }
  });
  await tickets.resolveByKey(`supplier:${supplierId}:api`);
}

/** Проверить заказы одного поставщика через его API */
export async function runSupplier(
  supplierId: number,
  opts: { force?: boolean; orderId?: number; orderIds?: number[]; verifiedIds?: Set<number> } = {}
): Promise<SupplierRunResult> {
  const result: SupplierRunResult = {
    supplierId,
    checked: 0,
    ttn: 0,
    statusChanged: 0,
    canceled: 0,
    notFound: [],
    badIds: []
  };
  const supplier = await prisma.supplier.findUnique({
    where: { id: supplierId },
    select: { id: true, name: true, apiProvider: true, apiToken: true, apiMonitor: true }
  });
  if (!supplier?.apiMonitor || !supplier.apiToken)
    return { ...result, error: 'Мониторинг через API выключен или нет токена' };
  const adapter = getAdapter(supplier.apiProvider);
  if (!adapter) {
    const error = `Неизвестный адаптер API «${supplier.apiProvider ?? ''}»`;
    await recordError(supplier, new Error(error));
    return { ...result, error };
  }
  const token = decrypt(supplier.apiToken);
  const done: number[] = [];

  for (let i = 0; i < MAX_BATCHES; i++) {
    const batch = await claimBatch(supplier.id, adapter.maxBatch, Boolean(opts.force), done, opts.orderId ? [opts.orderId] : opts.orderIds);
    if (!batch.length) break;
    done.push(...batch.map((b) => b.id));
    const verified = new Set<number>();
    try {
      const ok = await checkBatch(supplier, adapter, token, batch, result, verified);
      for (const id of verified) opts.verifiedIds?.add(id);
      if (!ok || opts.orderId) break;
    } finally {
      // Не позволяем подтвердить предыдущее предложение после недостоверного ответа.
      const unknown = batch.filter((row) => !verified.has(row.id)).map((row) => row.id);
      const ids = unknown.length ? Prisma.sql`id IN (${Prisma.join(unknown)})` : Prisma.sql`FALSE`;
      await prisma.$executeRaw`UPDATE orders SET check_token=NULL,check_locked_at=NULL,check_locked_by=NULL,
          supplier_ttn_check_error=CASE WHEN ${ids} THEN 'Не получен ответ API по ТТН. Повторите проверку.' ELSE supplier_ttn_check_error END,
          supplier_status_check_error=CASE WHEN ${ids} THEN 'Не получен ответ API по статусу.' ELSE supplier_status_check_error END
        WHERE id IN (${Prisma.join(batch.map((b) => b.id))}) AND check_token=${batch[0]!.check_token}`;
    }
    if (batch.length < adapter.maxBatch) break;
  }
  return result;
}

/** Тикет: один номер у поставщика записан в нескольких заявках (статус и ТТН по нему не применяются) */
async function duplicateIdTicket(
  supplier: { id: number; name: string | null },
  supplierOrderId: string,
  orderIds: number[]
) {
  const rows = await prisma.order.findMany({ where: { id: { in: orderIds } }, select: { id: true, originalId: true } });
  await tickets.raise({
    title: `Один номер у поставщика «${supplier.name ?? supplier.id}» в нескольких заявках: ${supplierOrderId}`,
    message:
      `Номер ${supplierOrderId} записан в заявках CRM ${rows.map((r) => `#${r.originalId}`).join(', ')}. ` +
      'Статус и ТТН по нему не применяются, пока номер не исправят: у каждой заявки должен быть свой заказ у поставщика.',
    source: 'BACKEND',
    severity: 'HIGH',
    orderId: orderIds[0],
    dedupeKey: `supplier:${supplier.id}:dup-order:${supplierOrderId}`
  });
}

async function checkBatch(
  supplier: { id: number; name: string | null },
  adapter: SupplierApiAdapter,
  token: string,
  batch: Claimed[],
  result: SupplierRunResult,
  verified: Set<number>
) {
  // Номер у поставщика -> наши задания (номер мог прочитаться по-разному: «№ 123» и «123» - один заказ)
  const byId = new Map<string, number[]>();
  for (const row of batch) {
    const id = adapter.normalizeId(row.supplier_order_id);
    if (!id) {
      result.badIds.push(row.supplier_order_id);
      await tickets.raise({
        title: `Номер заказа у поставщика «${supplier.name ?? supplier.id}» не подходит для API`,
        message: `В задании номер у поставщика «${row.supplier_order_id}», а API ждёт другой формат. Исправьте номер в задании или шаг READ supplierOrderId в шаблоне.`,
        source: 'BACKEND',
        severity: 'MEDIUM',
        orderId: row.id,
        dedupeKey: `order:${row.id}:api-bad-id`
      });
      continue;
    }
    byId.set(id, [...(byId.get(id) ?? []), row.id]);
  }
  if (!byId.size) return true;

  // Номер, записанный ещё в другой (не снятой) заявке этого поставщика, - тоже неоднозначный, даже если та не в этой пачке
  const elsewhere = await prisma.order.findMany({
    where: { supplierId: supplier.id, supplierOrderId: { not: null }, taskStatus: { not: 'CANCELED' } },
    select: { id: true, supplierOrderId: true }
  });
  for (const o of elsewhere) {
    const key = adapter.normalizeId(o.supplierOrderId!);
    const ids = key ? byId.get(key) : undefined;
    if (ids && !ids.includes(o.id)) ids.push(o.id);
  }

  let fetched;
  try {
    fetched = await adapter.fetchOrders(token, [...byId.keys()]);
  } catch (err) {
    const e = err instanceof Error ? err : new Error(String(err));
    result.error = e.message;
    await recordError(supplier, e);
    return false;
  }
  await recordOk(supplier.id);

  const counts = new Map<string, number>();
  for (const state of fetched.orders) {
    const key = adapter.normalizeId(state.id) ?? state.id;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const state of fetched.orders) {
    const key = adapter.normalizeId(state.id) ?? state.id;
    if (counts.get(key) !== 1 || fetched.notFound.includes(key)) continue;
    const ids = byId.get(state.id) ?? byId.get(adapter.normalizeId(state.id) ?? '') ?? [];
    // Один номер у поставщика у нескольких заявок - ответ не наш однозначно: ничего не применяем, тикет
    if (ids.length > 1) {
      await duplicateIdTicket(supplier, state.id, ids);
      continue;
    }
    for (const orderId of ids) {
      const claimed = batch.find((b) => b.id === orderId);
      if (!claimed) continue;
      const order = await prisma.order.findUnique({
        where: {
          id: orderId,
          supplierId: supplier.id,
          checkToken: claimed.check_token,
          placedAt: claimed.placed_at,
          supplierOrderId: claimed.supplier_order_id,
          supplierCanceledAt: null,
          NOT: { cancellation: { state: { in: ['PENDING', 'CLAIMED', 'AUTHORIZED'] } } }
        },
        select: {
          id: true,
          originalId: true,
          supplierId: true,
          supplierStatus: true,
          deliveryNumber: true,
          supplierStatusCode: true,
          taskStatus: true,
          placedAt: true,
          supplierOrderId: true,
          supplier: { select: { name: true } }
        }
      });
      if (!order) continue;
      result.checked++;
      // Статус узнаётся по коду API; подпись - название нового статуса (оператор может переименовать)
      const applied = await applyFields(
        order,
        { supplierStatus: state.statusCode ?? undefined, ttnNumber: state.ttn ?? undefined, carrier: state.carrier },
        state.statusHints,
        state.status ?? undefined
      );
      verified.add(orderId);
      if (applied.includes('ttn')) result.ttn++;
      if (applied.includes('status')) result.statusChanged++;
      if (applied.includes('canceled')) result.canceled++;
    }
  }
  for (const id of fetched.notFound) {
    result.notFound.push(id);
    for (const orderId of byId.get(id) ?? []) {
      const order = await prisma.order.findUnique({
        where: { id: orderId },
        select: { originalId: true, supplierOrderId: true }
      });
      await tickets.raise({
        title: `Заказ не найден в API поставщика «${supplier.name ?? supplier.id}» (CRM #${order?.originalId ?? orderId})`,
        message: `Номер у поставщика «${order?.supplierOrderId ?? id}» API не знает (нет такого или он другого аккаунта). Проверьте номер заказа у поставщика в задании - статус и ТТН по нему не придут.`,
        source: 'BACKEND',
        severity: 'MEDIUM',
        orderId,
        dedupeKey: `order:${orderId}:api-not-found`
      });
    }
  }
  return true;
}

/** Один проход по всем поставщикам с мониторингом через API */
export async function runAll() {
  const suppliers = await prisma.supplier.findMany({
    where: { apiMonitor: true, apiProvider: { not: null }, apiToken: { not: null } },
    select: { id: true }
  });
  const results: SupplierRunResult[] = [];
  for (const s of suppliers) {
    try {
      results.push(await runSupplier(s.id));
    } catch (err) {
      console.error(`[api-monitor] поставщик #${s.id}`, err);
    }
  }
  return results;
}

/** Проверка подключения: запрос одного номера (последний известный заказ или заведомо чужой) */
export async function testConnection(supplierId: number) {
  const supplier = await prisma.supplier.findUnique({
    where: { id: supplierId },
    select: { id: true, apiProvider: true, apiToken: true }
  });
  const adapter = getAdapter(supplier?.apiProvider);
  if (!supplier || !adapter) return { ok: false, error: 'Не выбран адаптер API' };
  if (!supplier.apiToken) return { ok: false, error: 'Не задан токен API' };
  const last = await prisma.order.findFirst({
    where: { supplierId, supplierOrderId: { not: null } },
    orderBy: { placedAt: 'desc' },
    select: { supplierOrderId: true }
  });
  const sampleId = (last?.supplierOrderId && adapter.normalizeId(last.supplierOrderId)) || '1';
  try {
    const r = await adapter.fetchOrders(decrypt(supplier.apiToken), [sampleId]);
    await recordOk(supplierId);
    const o = r.orders[0];
    return {
      ok: true,
      sampleId,
      sample: o ? { status: o.status, ttn: o.ttn } : null,
      notFound: r.notFound.includes(sampleId)
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await prisma.supplier.update({
      where: { id: supplierId },
      data: { apiLastError: message.slice(0, 500), apiLastErrorAt: new Date() }
    });
    return { ok: false, error: message };
  }
}

// --- Фоновый цикл: раз в минуту; следующий тик - только после завершения текущего ---
let timer: NodeJS.Timeout | null = null;
let stopped = true;

async function tick() {
  try {
    const results = await runAll();
    const busy = results.filter((r) => r.checked || r.error);
    if (busy.length) {
      console.log(
        `[api-monitor] ${busy.map((r) => `#${r.supplierId}: проверено ${r.checked}, ТТН ${r.ttn}, статусов ${r.statusChanged}${r.error ? `, ошибка: ${r.error}` : ''}`).join('; ')}`
      );
    }
  } catch (err) {
    console.error('[api-monitor] tick failed', err);
  } finally {
    if (!stopped) timer = setTimeout(tick, TICK_MS);
  }
}

export function startApiMonitor() {
  stopped = false;
  void tick();
}

export function stopApiMonitor() {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = null;
}
