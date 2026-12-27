import { env } from '@/config/env';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import * as tickets from '@/modules/tickets/tickets.service';
import * as settings from '@/modules/settings/settings.service';
import { HttpError } from '@/shared/errors/http-error';
import * as sd from './salesdrive/salesdrive.client';
import { CrmRateLimitError } from './salesdrive/salesdrive.rate-limiter';

// Обратная запись в SalesDrive через очередь (таблица crm_outbox):
// события сервиса ставят запись в очередь, воркер отправляет с учётом лимитов и повторяет при сбоях.

type Db = Prisma.TransactionClient | typeof prisma;

export type OutboxKind = 'TASK_ID' | 'TTN' | 'STATUS' | 'TASK_STATUS' | 'SUPPLIER_ORDER';

export function isWritebackEnabled() {
  return env.SALESDRIVE_WRITEBACK_ENABLED && sd.isConfigured();
}

export async function enqueue(
  input: { orderId: number; crmId: string; kind: OutboxKind | string; data: Record<string, unknown> },
  db: Db = prisma
) {
  if (!isWritebackEnabled() || Object.keys(input.data).length === 0) return null;
  return db.crmOutbox.create({
    data: {
      orderId: input.orderId,
      crmId: input.crmId,
      kind: input.kind,
      data: input.data as Prisma.InputJsonValue
    }
  });
}

/** «ID Автозамовлення» = ID задания в сервисе (заодно признак, что заявка уже в сервисе) */
export function enqueueTaskId(order: { id: number; originalId: string }, db: Db = prisma) {
  return enqueue(
    { orderId: order.id, crmId: order.originalId, kind: 'TASK_ID', data: { [env.SALESDRIVE_FIELD_TASK_ID]: String(order.id) } },
    db
  );
}

/** Статус заявки в CRM (если ID статуса задан в .env) */
export function enqueueStatus(
  order: { id: number; originalId: string },
  statusId: number | undefined,
  reason: string,
  db: Db = prisma
) {
  if (!statusId) return Promise.resolve(null);
  return enqueue({ orderId: order.id, crmId: order.originalId, kind: `STATUS:${reason}`, data: { statusId } }, db);
}

/** ТТН в заявку: data.<служба>.ttn (+ статус, если задан) - одним запросом */
export async function prepareTtn(
  order: { id: number; originalId: string; deliveryProvider: string | null },
  ttn: string,
  carrier?: sd.Carrier
) {
  const data: Record<string, unknown> = {};
  if (env.SALESDRIVE_PUSH_TTN) data[carrier ?? sd.carrierFromProvider(order.deliveryProvider)] = { ttn };
  const onTtn = await settings.ownStatusId('ON_TTN');
  if (onTtn) data.statusId = onTtn;
  return { orderId: order.id, crmId: order.originalId, kind: 'TTN', data };
}

// ---------------------------------------------------------------------------
// Воркер
// ---------------------------------------------------------------------------

const LEASE_MS = 5 * 60_000;

function backoffMs(attempts: number) {
  return Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 60 * 60_000); // 30с, 1м, 2м ... до 1ч
}

/**
 * Отправляет до `limit` записей. Записи одной заявки уходят строго по порядку:
 * если запись не прошла или ещё не время - следующие по этой заявке ждут.
 */
export async function processOutbox(limit = 10, opts: { manual?: boolean } = {}) {
  const stats = { sent: 0, failed: 0, deferred: 0 };
  if (!isWritebackEnabled()) return stats;

  const pending = await prisma.crmOutbox.findMany({
    where: { status: 'PENDING' },
    orderBy: { id: 'asc' },
    take: 500,
    select: { id: true, crmId: true, nextAttemptAt: true }
  });

  const groups = new Map<string, typeof pending>();
  for (const p of pending) groups.set(p.crmId, [...(groups.get(p.crmId) ?? []), p]);

  let processed = 0;
  outer: for (const items of groups.values()) {
    for (const item of items) {
      if (processed >= limit) break outer;
      if (item.nextAttemptAt.getTime() > Date.now()) break; // ждём бэкофф - следующие по заявке тоже ждут
      processed++;
      const result = await sendOne(item.id, opts.manual);
      if (result === 'sent') {
        stats.sent++;
        continue;
      }
      if (result === 'rate_limited') {
        stats.deferred++;
        break outer;
      }
      if (result === 'failed') stats.failed++;
      else stats.deferred++;
      break; // по этой заявке дальше не идём
    }
  }
  return stats;
}

async function sendOne(id: number, manual = false): Promise<'sent' | 'deferred' | 'failed' | 'rate_limited' | 'skipped'> {
  // Захват записи (lease), чтобы два инстанса не отправили одно и то же
  const { count } = await prisma.crmOutbox.updateMany({
    where: { id, status: 'PENDING', nextAttemptAt: { lte: new Date() } },
    data: { nextAttemptAt: new Date(Date.now() + LEASE_MS) }
  });
  if (!count) return 'skipped';

  const row = await prisma.crmOutbox.findUniqueOrThrow({ where: { id } });
  try {
    // A late placement or TTN must not replace a refusal while the runner verifies it.
    const data = { ...(row.data as Record<string, unknown>) };
    if (row.kind === 'STATUS:manual') {
      const { sendManualStatus } = await import('./manual-status');
      await sendManualStatus(row.orderId,row.crmId,data);
    } else {
      if (row.orderId && data.statusId !== undefined) {
        const order = await prisma.order.findUnique({where:{id:row.orderId}, select:{
          refusedAt:true,crmStatusId:true,cancellation:{select:{state:true}}
        }});
        if (order?.refusedAt || (order?.crmStatusId && (await settings.refusalStatusIds()).includes(order.crmStatusId)) ||
          (order?.cancellation && ['PENDING','CLAIMED','AUTHORIZED','DONE'].includes(order.cancellation.state))) delete data.statusId;
      }
      if (Object.keys(data).length) await sd.updateOrder(row.crmId, data, { manual });
    }
    await prisma.crmOutbox.update({
      where: { id: row.id },
      data: { status: 'SENT', sentAt: new Date(), attempts: row.attempts + 1, lastError: null }
    });
    return 'sent';
  } catch (err) {
    if (err instanceof CrmRateLimitError) {
      // Лимит - не ошибка записи: откладываем без увеличения счётчика
      await prisma.crmOutbox.update({ where: { id: row.id }, data: { nextAttemptAt: err.retryAt } });
      return 'rate_limited';
    }

    const message = err instanceof Error ? err.message : String(err);
    const attempts = row.attempts + 1;
    const code = err instanceof sd.SalesDriveError ? err.statusCode : undefined;
    // 400/401/403/404/422 повтором не лечатся
    const permanent = code !== undefined && [400, 401, 403, 404, 422].includes(code);
    const giveUp = permanent || attempts >= env.SALESDRIVE_WRITE_MAX_ATTEMPTS;

    await prisma.crmOutbox.update({
      where: { id: row.id },
      data: {
        attempts,
        lastError: `${message}${err instanceof sd.SalesDriveError && err.body ? ` | ${err.body}` : ''}`.slice(0, 2000),
        status: giveUp ? 'FAILED' : 'PENDING',
        nextAttemptAt: new Date(Date.now() + backoffMs(attempts))
      }
    });

    if (!giveUp) return 'deferred';
    await tickets.raise({
      title: `Не удалось обновить заявку в CRM (#${row.crmId}, ${row.kind})`,
      message: `${message}\nДанные: ${JSON.stringify(row.data)}\nПопыток: ${attempts}`,
      source: 'BACKEND',
      severity: code === 401 || code === 403 ? 'CRITICAL' : 'HIGH',
      orderId: row.orderId,
      dedupeKey: code === 401 || code === 403 ? 'crm:salesdrive:write-auth' : `crm:outbox:${row.id}`
    });
    return 'failed';
  }
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

export async function list(query: { status?: 'PENDING' | 'SENT' | 'FAILED'; orderId?: number; page: number; limit: number }) {
  const where = { status: query.status, orderId: query.orderId };
  const [items, total] = await Promise.all([
    prisma.crmOutbox.findMany({
      where,
      orderBy: { id: 'desc' },
      skip: (query.page - 1) * query.limit,
      take: query.limit
    }),
    prisma.crmOutbox.count({ where })
  ]);
  return { items, total, page: query.page, limit: query.limit };
}

export async function counts() {
  const rows = await prisma.crmOutbox.groupBy({ by: ['status'], _count: { _all: true } });
  return Object.fromEntries(rows.map(r => [r.status, r._count._all]));
}

/** Повторить проваленную запись */
export async function retry(id: number) {
  const row = await prisma.crmOutbox.findUnique({ where: { id } });
  if (!row) throw HttpError.notFound('Outbox item not found');
  if (row.status === 'SENT') throw HttpError.conflict('Уже отправлено');
  // В PENDING запись может уже отправляться. Не сбрасывать блокировку воркера.
  const [retried] = await prisma.crmOutbox.updateManyAndReturn({
    where: { id, status: 'FAILED' },
    data: { status: 'PENDING', nextAttemptAt: new Date(), attempts: 0 }
  });
  if (!retried) throw HttpError.conflict('Запись уже в очереди или отправлена');
  return retried;
}

/**
 * Записать в CRM заново: ID автозаказа, статус автозаказа и номер ТТН - по всем заданиям (или с created >= since).
 * Нужно после исправления формата PUT: записи числились «отправленными», но SalesDrive их не применил.
 * Статус самой заявки не трогаем, чтобы не откатить заявки, которые уже ушли дальше.
 */
export async function resendAll(opts: { since?: Date } = {}) {
  if (!isWritebackEnabled()) return { orders: 0, taskIds: 0, ttns: 0 };
  const orders = await prisma.order.findMany({
    where: opts.since ? { createdAt: { gte: opts.since } } : {},
    select: { id: true, originalId: true, deliveryNumber: true, deliveryProvider: true },
    orderBy: { id: 'asc' }
  });
  let ttns = 0;
  for (const o of orders) {
    await enqueueTaskId(o);
    if (o.deliveryNumber && env.SALESDRIVE_PUSH_TTN) {
      await enqueue({ orderId: o.id, crmId: o.originalId, kind: 'TTN', data: { [sd.carrierFromProvider(o.deliveryProvider)]: { ttn: o.deliveryNumber } } });
      ttns++;
    }
  }
  // Статус автозаказа: сбросить «что уже записано» - следующий проход поставит в очередь заново
  // Сбросить «уже записано»: статус и номер у поставщика уйдут заново при следующем проходе
  await prisma.order.updateMany({ where: { id: { in: orders.map(o => o.id) } }, data: { crmTaskStatus: null, crmSupplierOrderId: null } });
  return { orders: orders.length, taskIds: orders.length, ttns };
}
