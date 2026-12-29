import { rememberStatusLabels, shipmentAtRefusal, shippedInCrm } from './order-status';
import { schedule } from '@/modules/orders/cancellation.service';
import { env } from '@/config/env';
import type { RefusalStage, TaskStatus } from '@/generated/prisma/enums';
import { prisma } from '@/lib/prisma';
import * as settings from '@/modules/settings/settings.service';
import * as tickets from '@/modules/tickets/tickets.service';
import { PROVIDER } from './crm-sync.service';
import * as sd from './salesdrive/salesdrive.client';
import { CrmRateLimitError } from './salesdrive/salesdrive.rate-limiter';
import { fromCrmTime, toCrmTime } from './salesdrive/salesdrive.time';

// Мониторинг отказов покупателя.
// Отказ = статус заявки из списка «статусы отказа» (настройки) или заполненная причина отказа.
// Источники: обычная синхронизация заданий + отдельный опрос заявок со статусами отказа
// (ловит и заявки, у которых при отказе сняли галочку «Автозамовлення»).

export const STAGE_LABEL: Record<RefusalStage, string> = {
  BEFORE_SUPPLIER: 'до отправки поставщику',
  DURING_PLACEMENT: 'во время оформления у поставщика',
  AFTER_SUPPLIER: 'после размещения у поставщика',
  AFTER_TTN: 'после создания ТТН'
};

export function stageOf(o: { taskStatus: TaskStatus; placedAt: Date | null; deliveryNumber: string | null }): RefusalStage {
  switch (o.taskStatus) {
    case 'NEW':
    case 'AWAITING_DECISION':
      return 'BEFORE_SUPPLIER';
    // Отправка с нашего склада: поставщику ничего не уходило; с ТТН - посылка уже оформлена
    case 'OWN_STOCK':
      return o.deliveryNumber ? 'AFTER_TTN' : 'BEFORE_SUPPLIER';
    case 'PROCESSING':
      return 'DURING_PLACEMENT';
    case 'WAITING_TTN':
      return 'AFTER_SUPPLIER';
    case 'TTN_RECEIVED':
    case 'COMPLETED':
      return o.deliveryNumber ? 'AFTER_TTN' : 'AFTER_SUPPLIER';
    case 'FAILED':
    case 'CANCELED':
      if (!o.placedAt) return 'BEFORE_SUPPLIER';
      return o.deliveryNumber ? 'AFTER_TTN' : 'AFTER_SUPPLIER';
  }
}

export async function isRefusal(crmStatusId: number | null | undefined, rejectionReasonId: number | null | undefined) {
  const cfg = await settings.get('refusalMonitoring');
  if (!cfg.enabled) return false;
  if (crmStatusId && (await settings.refusalStatusIds()).includes(crmStatusId)) return true;
  return Boolean(cfg.useRejectionReason && rejectionReasonId);
}

/**
 * Фиксирует отказ по заданию (один раз), снимает задание, если оно ещё не ушло поставщику,
 * и создаёт тикет -> уведомление в Telegram.
 */
export async function handleRefusal(
  orderId: number,
  info: { crmStatusId?: number | null; rejectionReasonId?: number | null; source: 'sync' | 'monitor' }
) {
  const cfg = await settings.get('refusalMonitoring');
  if (!cfg.enabled) return null;

  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      originalId: true,
      taskStatus: true,
      placedAt: true,
      deliveryNumber: true,
      shipmentConfirmedAt: true, supplierStatusAt: true, supplierStatusCode: true, supplierStatus: true,
      outcome: true, outcomeAt: true, placementUncertain: true, refusalStage: true, crmStatusId: true,
      supplierOrderId: true,
      refusedAt: true,
      createdAt: true,
      supplier: { select: { name: true } }
    }
  });
  if (!order || order.refusedAt) return null;
  // Следим только в окне windowHours после создания задания
  if (order.createdAt.getTime() < Date.now() - cfg.windowHours * 3_600_000) return null;

  let stage = stageOf(order);
  const refusedAt = new Date();
  const shipped = await shippedInCrm(info.crmStatusId) || await shippedInCrm(order.crmStatusId);
  const { count } = await prisma.order.updateMany({
    where: { id: order.id, refusedAt: null },
    data: {
      refusedAt,
      refusalShipment: shipped ? 'AFTER' : shipmentAtRefusal(order, stage, refusedAt),
      refusalStage: stage,
      rejectionReasonId: info.rejectionReasonId ?? undefined,
      crmStatusId: info.crmStatusId ?? undefined
    }
  });
  if (!count) return null;

  // Снимаем атомарно и только если задание всё ещё не ушло в работу (BAS мог взять его только что)
  let cancel = false;
  if (stage === 'BEFORE_SUPPLIER' && cfg.autoCancelBeforeSupplier) {
    const res = await prisma.order.updateMany({
      where: { id: order.id, taskStatus: { in: ['NEW', 'FAILED', 'AWAITING_DECISION'] }, placedAt: null },
      data: {
        taskStatus: 'CANCELED',
        canceledBy: 'REFUSAL',
        errorMessage: 'Покупатель отказался до отправки поставщику',
        lockedBy: null,
        lockedAt: null,
        claimToken: null
      }
    });
    cancel = res.count === 1;
    if (!cancel) {
      // Статус успел измениться - пересчитываем этап по свежим данным
      const fresh = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
        select: { taskStatus: true, placedAt: true, deliveryNumber: true }
      });
      stage = stageOf(fresh);
      await prisma.order.update({ where: { id: order.id }, data: { refusalStage: stage } });
    }
  }

  const afterShipment = shipped || shipmentAtRefusal(order,stage,refusedAt) === 'AFTER';
  const queued = !afterShipment && stage !== 'BEFORE_SUPPLIER' && await schedule(orderId).catch(() => false);
  const supplier = order.supplier?.name ?? 'поставщика';
  const todo: Record<RefusalStage, string> = {
    BEFORE_SUPPLIER: cancel
      ? 'Задание снято автоматически, поставщику ничего не отправлено.'
      : 'Задание ещё не отправлено поставщику - снимите его, если заказ не нужен.',
    DURING_PLACEMENT: `Исполнитель оформляет заказ прямо сейчас! Проверьте и отмените заказ у ${supplier}.`,
    AFTER_SUPPLIER: `Отмените заказ у ${supplier}${order.supplierOrderId ? ` (заказ у поставщика ${order.supplierOrderId})` : ''}.`,
    AFTER_TTN: `Есть ТТН ${order.deliveryNumber ?? ''}. Отмените заказ у ${supplier}${order.supplierOrderId ? ` (${order.supplierOrderId})` : ''} и ТТН/отправку.`
  };

  // Отправка с нашего склада: поставщик ни при чём - отменять нужно свою посылку
  const ownStock = order.taskStatus === 'OWN_STOCK';
  const ownStockTodo = order.deliveryNumber
    ? `Отправка с нашего склада, ТТН ${order.deliveryNumber}: не отгружайте посылку или отмените ТТН.`
    : 'Отправка с нашего склада: не собирайте и не отгружайте заказ.';

  await tickets.raise({
    title: `Отказ покупателя: CRM #${order.originalId} - ${ownStock ? 'отправка с нашего склада' : STAGE_LABEL[stage]}`,
    message: [
      afterShipment ? 'Посылка отправлена. Проверьте возврат и расчёты с поставщиком.' : ownStock ? ownStockTodo : queued
        ? 'Запрошена автоматическая отмена. Дождитесь подтверждения, ТТН проверьте отдельно.'
        : todo[stage],
      info.crmStatusId ? `Статус в CRM: ${info.crmStatusId}` : '',
      info.rejectionReasonId ? `Причина отказа (ID): ${info.rejectionReasonId}` : ''
    ]
      .filter(Boolean)
      .join('\n'),
    source: 'BACKEND',
    severity: stage === 'DURING_PLACEMENT' ? 'CRITICAL' : stage === 'BEFORE_SUPPLIER' ? 'MEDIUM' : 'HIGH',
    orderId: order.id,
    dedupeKey: `order:${order.id}:refusal`
  });
  return { stage, canceled: cancel };
}

/** Проверка из обычной синхронизации заданий */
export async function checkFromSync(orderId: number, crmStatusId: number | null, rejectionReasonId: number | null) {
  if (await isRefusal(crmStatusId, rejectionReasonId)) {
    const handled = await handleRefusal(orderId, { crmStatusId, rejectionReasonId, source: 'sync' });
    // Ручной отказ мог быть зарегистрирован чуть раньше статуса в CRM.
    if (!handled && await prisma.order.count({where:{id:orderId,refusalManualBy:{not:null},cancellation:null}})) await schedule(orderId);
    return handled;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Отдельный опрос: заявки со статусами отказа, изменённые с прошлого прогона
// ---------------------------------------------------------------------------

const OVERLAP_MS = 2 * 60_000;
const MAX_PAGES = 10;

export async function runMonitor(opts: { manual?: boolean } = {}) {
  const cfg = await settings.get('refusalMonitoring');
  const result = { status: 'ok' as 'ok' | 'skipped' | 'rate_limited' | 'error', checked: 0, refusals: 0, reason: undefined as string | undefined };
  if (!cfg.enabled) return { ...result, status: 'skipped' as const, reason: 'мониторинг выключен' };
  if (!sd.isConfigured()) return { ...result, status: 'skipped' as const, reason: 'SALESDRIVE_API_KEY не задан' };
  const statusIds = await settings.refusalStatusIds();
  if (!statusIds.length) {
    return { ...result, status: 'skipped' as const, reason: 'не заданы ID статусов отказа (справочник статусов CRM) - работает только проверка при синхронизации' };
  }

  const runStartedAt = new Date();
  const state = await prisma.crmSyncState.upsert({ where: { id: PROVIDER }, create: { id: PROVIDER }, update: {} });
  const from = state.monitorCursor
    ? new Date(state.monitorCursor.getTime() - OVERLAP_MS)
    : new Date(Date.now() - cfg.windowHours * 3_600_000);

  try {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const res = await sd.listOrders({
        page,
        limit: env.SALESDRIVE_PAGE_LIMIT,
        filter: { statusId: statusIds, updateAt: { from: toCrmTime(from, env.SALESDRIVE_TIMEZONE) } }
      }, { ...opts, operation: 'refusals' });
      if (page === 1) await rememberStatusLabels(res.meta);
      const rows = res.data as Array<{ id?: unknown; statusId?: unknown; rejectionReasonId?: unknown; updateAt?: unknown }>;
      const ids = rows.map(r => String(r.id)).filter(Boolean);
      result.checked += ids.length;
      const ours = await prisma.order.findMany({
        where: { originalId: { in: ids } },
        select: { id: true, originalId: true, updatedAt:true, createdAt:true, crmUpdatedAt:true,
          refusedAt:true, refusalManualBy:true, crmStatusId:true }
      });
      for (const o of ours) {
        const raw = rows.find(r => String(r.id) === o.originalId);
        const crmStatusId = Number(raw?.statusId);
        const observed = fromCrmTime(raw?.updateAt, env.SALESDRIVE_TIMEZONE);
        if (!statusIds.includes(crmStatusId) || (observed && o.crmUpdatedAt && observed < o.crmUpdatedAt)) continue;
        // Даже за пределами окна автоотмены показываем статус из CRM. Для старых
        // заявок не открываем тикеты и не запускаем действия у поставщика.
        if (o.refusedAt || o.createdAt.getTime() < Date.now() - cfg.windowHours * 3600000) {
          if (o.crmStatusId !== crmStatusId) {
            const seen = await prisma.order.updateMany({
              where:{id:o.id,updatedAt:o.updatedAt}, data:{crmStatusId}
            });
            if (seen.count && o.refusedAt && o.refusalManualBy) await schedule(o.id);
          }
          continue;
        }
        const handled = await handleRefusal(o.id, {
          crmStatusId,
          rejectionReasonId: raw?.rejectionReasonId ? Number(raw.rejectionReasonId) : null,
          source: 'monitor'
        });
        if (handled) result.refusals++;
      }
      const pageCount = res.pagination?.pageCount;
      if (pageCount ? page >= pageCount : rows.length < env.SALESDRIVE_PAGE_LIMIT) break;
    }
    await prisma.crmSyncState.update({
      where: { id: PROVIDER },
      data: { monitorCursor: runStartedAt, monitorLastRunAt: new Date(), monitorLastError: null }
    });
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await prisma.crmSyncState.update({
      where: { id: PROVIDER },
      data: { monitorLastRunAt: new Date(), monitorLastError: message.slice(0, 1000) }
    });
    return { ...result, status: err instanceof CrmRateLimitError ? ('rate_limited' as const) : ('error' as const), reason: message };
  }
}

export async function monitorStatus() {
  const [cfg, state] = await Promise.all([
    settings.get('refusalMonitoring'),
    prisma.crmSyncState.findUnique({ where: { id: PROVIDER }, select: { monitorCursor: true, monitorLastRunAt: true, monitorLastError: true } })
  ]);
  const since = new Date();
  since.setHours(0, 0, 0, 0);
  const today = await prisma.order.groupBy({ by: ['refusalStage'], where: { refusedAt: { gte: since } }, _count: { _all: true } });
  return {
    settings: cfg,
    refusalStatusIds: await settings.refusalStatusIds(),
    lastRunAt: state?.monitorLastRunAt ?? null,
    lastError: state?.monitorLastError ?? null,
    cursor: state?.monitorCursor ?? null,
    refusalsToday: Object.fromEntries(today.map(r => [r.refusalStage, r._count._all]))
  };
}

// ---------------------------------------------------------------------------
// Фоновый цикл: интервал берётся из настроек на каждом шаге
// ---------------------------------------------------------------------------

let timer: NodeJS.Timeout | null = null;
let stopped = true;

async function tick() {
  if (stopped) return;
  let delaySec = 300;
  try {
    const cfg = await settings.get('refusalMonitoring');
    delaySec = cfg.intervalSec;
    if (cfg.enabled) {
      const r = await runMonitor();
      if (r.refusals) console.log(`[refusal-monitor] отказов: ${r.refusals}`);
      if (r.status === 'error') console.error('[refusal-monitor]', r.reason);
    } else {
      delaySec = 60; // выключен - проверяем, не включили ли
    }
  } catch (err) {
    console.error('[refusal-monitor] tick failed', err);
  } finally {
    if (!stopped) timer = setTimeout(tick, delaySec * 1000);
  }
}

export function startRefusalMonitor() {
  if (!env.CRM_POLLER_ENABLED || !sd.isConfigured()) return;
  stopped = false;
  timer = setTimeout(tick, 20_000);
}

export function stopRefusalMonitor() {
  stopped = true;
  if (timer) clearTimeout(timer);
}
