import { observeNumber } from './supplier-review';
import { supplierSent } from '@/modules/crm/order-status';
import crypto from 'node:crypto';
import { normalizeTtn } from './ttn-format';
import { Prisma } from '@/generated/prisma/client';
import type { TemplateKind } from '@/generated/prisma/enums';
import { env } from '@/config/env';
import { prisma } from '@/lib/prisma';
import * as crm from '@/modules/crm/crm-writeback.service';
import * as supplierStatuses from '@/modules/suppliers/supplier-statuses.service';
import * as tickets from '@/modules/tickets/tickets.service';
import { HttpError } from '@/shared/errors/http-error';
import type { AuthContext } from '@/shared/types/express';
import { attachScreenshots } from './bas-report';
import * as orders from './orders.service';

// Мониторинг заказа у поставщика: исполнитель получает «проверку» - открыть кабинет поставщика по шаблону
// мониторинга, найти заказ по номеру у поставщика и прочитать:
//   STATUS - статус заказа (READ fieldKey supplierStatus); статус сопоставляется с нашим (supplier_statuses);
//   TTN    - ТТН поставщика (READ fieldKey ttnNumber); найденная ТТН ставится в задание как при POST /orders/:id/ttn.
// Проверка - не задание: статус задания не меняется, блокировка отдельная (checkToken), оформление не мешает.
//
// Когда проверять:
//   TTN    - задание ждёт ТТН (WAITING_TTN), раз в ttnCheckIntervalMin, пока не найдена или не истёк ttnDeadline;
//   STATUS - заказ размещён, раз в statusCheckIntervalMin в течение statusCheckDays после размещения,
//            пока статус не конечный (isFinal) и поставщик не отменил заказ.
// Нужен активный шаблон этого вида у поставщика и номер заказа у поставщика (supplierOrderId).
// Если у поставщика включён мониторинг через API (suppliers/api), проверки делает сам сервис (api-monitor.service),
// исполнителю они не выдаются.

export type CheckClaimDto = { supplierId?: number; kind?: 'STATUS' | 'TTN' };
export type CheckResultDto = {
  checkToken: string;
  success: boolean;
  // Прочитанные поля: supplierStatus (STATUS), ttnNumber (+ carrier) - TTN. Шаблон статуса может прочитать и ТТН
  fields?: {
    supplierStatus?: string;
    ttnNumber?: string;
    carrier?: 'novaposhta' | 'ukrposhta' | 'meest' | 'rozetka_delivery';
  };
  error?: string;
  screenshotKey?: string;
};

function lockOwner(auth: AuthContext | undefined) {
  if (!auth) return 'unknown';
  return auth.type === 'apiKey' ? `apikey:${auth.apiKeyId}` : `user:${auth.userId}`;
}

/** Условия «проверка этого вида нужна сейчас» (o - orders, s - supplies) */
export const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
/** У поставщика включён мониторинг через API (s - supplies) */
export const API_MONITOR_ON = Prisma.sql`(s.api_monitor AND s.api_provider IS NOT NULL AND s.api_token IS NOT NULL)`;
const MANUAL_ALLOWED = Prisma.sql`o.placed_at IS NOT NULL AND o.task_status IN ('WAITING_TTN','TTN_RECEIVED','COMPLETED','FAILED')`;
const TRACKING = Prisma.sql`NOT o.status_monitor_done AND o.placed_at > ${NOW} - make_interval(days => s.status_check_days)`;
const TTN_DUE = Prisma.sql`(
  ((o.manual_ttn_check AND ${MANUAL_ALLOWED}) OR
   ((o.task_status = 'WAITING_TTN' OR
      (o.task_status IN ('COMPLETED','TTN_RECEIVED') AND o.delivery_number IS NOT NULL AND ${TRACKING}))
      AND COALESCE(o.next_ttn_check_at, o.placed_at) <= ${NOW}))
  AND EXISTS (SELECT 1 FROM suppliers_templates t WHERE t.supplier_id = o.supplier_id AND t.kind = 'TTN'::template_kind AND t.is_active)
)`;
const STATUS_DUE = Prisma.sql`(
  ((o.manual_status_check AND ${MANUAL_ALLOWED}) OR
   (o.task_status IN ('WAITING_TTN','TTN_RECEIVED','COMPLETED')
      AND ${TRACKING} AND COALESCE(o.next_status_check_at, o.placed_at) <= ${NOW}))
  AND EXISTS (SELECT 1 FROM suppliers_templates t WHERE t.supplier_id = o.supplier_id AND t.kind = 'STATUS'::template_kind AND t.is_active)
)`;

/**
 * Взять следующую проверку. Сначала ТТН (она нужна для отправки), потом статус; внутри - самая давняя.
 * Следующая проверка этого вида сразу переносится на интервал вперёд: если исполнитель пропадёт,
 * заказ проверят снова через интервал, а блокировка снимется через TASK_LOCK_TIMEOUT_MIN.
 */
export async function claim(dto: CheckClaimDto, auth: AuthContext | undefined) {
  const token = crypto.randomUUID();
  const supplierFilter = dto.supplierId ? Prisma.sql`AND o.supplier_id = ${dto.supplierId}` : Prisma.empty;
  const due = dto.kind === 'TTN' ? TTN_DUE : dto.kind === 'STATUS' ? STATUS_DUE : Prisma.sql`(${TTN_DUE} OR ${STATUS_DUE})`;
  const kindExpr =
    dto.kind === 'STATUS'
      ? Prisma.sql`'STATUS'`
      : dto.kind === 'TTN'
        ? Prisma.sql`'TTN'`
        : Prisma.sql`CASE WHEN o.manual_status_check AND NOT o.manual_ttn_check AND ${STATUS_DUE} THEN 'STATUS' WHEN ${TTN_DUE} THEN 'TTN' ELSE 'STATUS' END`;

  const rows = await prisma.$queryRaw<Array<{ id: number; kind: TemplateKind }>>`
    WITH cand AS (
      SELECT o.id, ${kindExpr} AS kind
        FROM orders o
        JOIN supplies s ON s.id = o.supplier_id
       WHERE o.supplier_order_id IS NOT NULL
         AND o.supplier_canceled_at IS NULL
         -- Статус и ТТН этого поставщика проверяет сам сервис через API - исполнителю не выдаём
         AND NOT ${API_MONITOR_ON}
         AND NOT EXISTS (SELECT 1 FROM supplier_cancellations c WHERE c.order_id = o.id AND c.state IN ('PENDING','CLAIMED','AUTHORIZED'))
         AND (o.check_token IS NULL OR o.check_locked_at < ${NOW} - make_interval(mins => ${env.TASK_LOCK_TIMEOUT_MIN}))
         AND ${due}
         ${supplierFilter}
       ORDER BY (o.manual_ttn_check OR o.manual_status_check) DESC, (${kindExpr}) = 'TTN' DESC, o.placed_at ASC
       LIMIT 1
       FOR UPDATE OF o SKIP LOCKED
    )
    UPDATE orders u
       SET check_kind = cand.kind::template_kind,
           check_token = ${token},
           check_locked_at = ${NOW},
           check_locked_by = ${lockOwner(auth)},
           next_ttn_check_at = CASE WHEN cand.kind = 'TTN' THEN ${NOW} + make_interval(mins => CASE WHEN u.task_status='WAITING_TTN' THEN s.ttn_check_interval_min ELSE s.status_check_interval_min END) ELSE u.next_ttn_check_at END,
           next_status_check_at = CASE WHEN cand.kind = 'STATUS' THEN ${NOW} + make_interval(mins => s.status_check_interval_min) ELSE u.next_status_check_at END
      FROM cand, supplies s
     WHERE u.id = cand.id AND s.id = u.supplier_id
    RETURNING u.id, cand.kind::template_kind AS kind`;

  const row = rows[0];
  if (!row) return null;
  const order = await prisma.order.findUniqueOrThrow({
    where: { id: row.id },
    select: { id: true, originalId: true, supplierId: true, supplierOrderId: true, supplierStatus: true, taskStatus: true }
  });
  return { checkId: order.id, orderId: order.id, crmId: order.originalId, kind: row.kind, checkToken: token, order };
}

/** Результат проверки от исполнителя */
export async function report(orderId: number, dto: CheckResultDto) {
  const before = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      originalId: true,
      supplierId: true,
      checkKind: true,
      deliveryNumber: true,
      checkToken: true,
      supplierStatus: true,
      supplierStatusCode: true,
      taskStatus: true,
      placedAt: true,
      supplierOrderId: true,
      supplier: { select: { name: true } }
    }
  });
  if (!before) throw HttpError.notFound('Order not found');
  if (before.checkToken !== dto.checkToken || (before.checkKind !== 'STATUS' && before.checkKind !== 'TTN'))
    throw HttpError.conflict('Проверка уже закрыта или устарела.');
  const finishing = crypto.randomUUID();
  // Атомарно закрываем проверку: отчитаться может только тот, кто её взял
  const { count } = await prisma.order.updateMany({
    where: { id: orderId, checkToken: dto.checkToken },
    data: { checkToken: finishing }
  });
  if (!count) throw HttpError.conflict('Проверка уже закрыта или взята другим исполнителем (checkToken не совпал)');
  const kind = before.checkKind;
  try {
    await attachScreenshots(orderId, [dto.screenshotKey]);

    if (!dto.success) {
      const error = (dto.error || 'Проверка не удалась').slice(0, 500);
      await prisma.order.updateMany({
        where: { id: orderId, checkToken: finishing },
        data: kind === 'TTN' ? { supplierTtnCheckError: error } : { supplierStatusCheckError: error }
      });
      await tickets.raise({
        title: `Не удалась проверка ${kind === 'TTN' ? 'ТТН' : 'статуса'} у поставщика «${before.supplier?.name ?? before.supplierId}»`,
        message: `Заказ CRM #${before.originalId}: ${dto.error ?? 'без описания'}. Проверьте шаблон «${kind === 'TTN' ? 'Ожидание ТТН' : 'Статус заказа'}».`,
        source: 'BAS',
        severity: 'MEDIUM',
        orderId,
        // Один открытый тикет на поставщика и вид проверки - чтобы сломанный шаблон не засыпал тикетами
        dedupeKey: `supplier:${before.supplierId}:check:${kind}`,
        screenshots: dto.screenshotKey ? [{ storageKey: dto.screenshotKey }] : undefined
      });
      return { orderId, kind, applied: [] as string[] };
    }

    const applied = await applyFields(before, dto.fields ?? {}, undefined, undefined, kind);
    return { orderId, kind, applied };
  } finally {
    await prisma.order.updateMany({
      where: { id: orderId, checkToken: finishing },
      data: {
        checkToken: null,
        checkKind: null,
        checkLockedAt: null,
        checkLockedBy: null,
        ...(kind === 'TTN' ? { manualTtnCheck: false } : { manualStatusCheck: false })
      }
    });
  }
}

type CheckedOrder = {
  id: number;
  originalId: string;
  supplierId: number | null;
  supplierStatus: string | null;
  supplierStatusCode: string | null;
  taskStatus: string;
  deliveryNumber: string | null;
  /** Попытка оформления, к которой относится проверка: ТТН запишется, только если она не сменилась */
  placedAt: Date | null;
  supplierOrderId: string | null;
  supplier: { name: string | null } | null;
};

/**
 * Применить прочитанное у поставщика (общая часть для исполнителя и API поставщика):
 * ТТН - в задание, если оно её ждёт; статус - в «Статусы поставщика» и сопоставление.
 * statusHints - подсказки API для нового статуса (отмена / конечный), только при его первом появлении.
 */
export async function applyFields(
  order: CheckedOrder,
  fields: NonNullable<CheckResultDto['fields']>,
  statusHints?: supplierStatuses.StatusHints,
  /** Подпись статуса из API - название нового статуса (fields.supplierStatus тогда - код API) */
  statusLabel?: string,
  kind: 'STATUS' | 'TTN' | 'API' = 'API'
) {
  const applied: string[] = [];
  // Текст вместо номера («Не готова», «Очікує») - ТТН ещё нет, задание ждёт дальше
  const ttn = normalizeTtn(fields.ttnNumber);
  if (ttn && order.taskStatus === 'WAITING_TTN' && (!order.deliveryNumber || normalizeTtn(order.deliveryNumber) === ttn)) {
    try {
      await orders.setTtn(order.id, { deliveryNumber: ttn, carrier: fields.carrier }, undefined, {
        placedAt: order.placedAt,
        supplierOrderId: order.supplierOrderId,
        deliveryNumber: order.deliveryNumber,
        supplierId: order.supplierId
      });
      applied.push('ttn');
    } catch (err) {
      // Задание успели перевести (например, ТТН поставили вручную) - не ошибка проверки
      if (!(err instanceof HttpError)) throw err;
    }
  }
  const status = fields.supplierStatus?.trim();
  if (!status && kind !== 'TTN') {
    await prisma.order.updateMany({
      where: {
        id: order.id,
        supplierId: order.supplierId,
        placedAt: order.placedAt,
        supplierOrderId: order.supplierOrderId
      },
      data: { supplierStatusCheckError: 'Поставщик не вернул статус заказа.' }
    });
  }
  if (status && order.supplierId) applied.push(...(await applyStatus(order, status, statusHints, statusLabel)));
  if (kind !== 'STATUS' || fields.ttnNumber !== undefined) {
    if (await observeNumber(order, ttn, fields.carrier, !!status, kind === 'TTN')) applied.push('ttn-review');
  }
  return applied;
}

/** Новый статус у поставщика: запомнить и выполнить сопоставление */
async function applyStatus(order: CheckedOrder, raw: string, hints?: supplierStatuses.StatusHints, label?: string) {
  const row = await supplierStatuses.observe(order.supplierId!, raw, hints, label);
  // Сравниваем ключи (значение в API), а не названия: название можно переименовать
  const changed = order.supplierStatusCode !== row.key;
  const now = new Date();
  const updated = await prisma.order.updateMany({
    where: {
      id: order.id,
      supplierId: order.supplierId,
      taskStatus: { in: ['WAITING_TTN', 'TTN_RECEIVED', 'COMPLETED', 'FAILED'] },
      supplierCanceledAt: null,
      supplierOrderId: order.supplierOrderId,
      placedAt: order.placedAt,
      NOT: { cancellation: { state: { in: ['PENDING', 'CLAIMED', 'AUTHORIZED'] } } }
    },
    data: {
      supplierStatus: row.name,
      supplierStatusCheckedAt: now,
      supplierStatusCheckError: null,
      supplierStatusCode: row.key,
      ...(changed && { supplierStatusAt: now }),
      ...(changed && supplierSent(row.key) && { shipmentConfirmedAt: now }),
      // Отмена и конечный статус - дальше не проверяем
      statusMonitorDone: row.isCancel || row.isFinal,
      ...(row.isCancel && { manualStatusCheck: false, manualTtnCheck: false }),
      ...(row.isCancel && changed && { supplierCanceledAt: now })
    }
  });
  if (!updated.count || !changed) return [] as string[];

  const applied = ['status'];
  if (row.crmStatusId) {
    await crm.enqueueStatus(order, row.crmStatusId, 'supplier-status');
    applied.push('crm-status');
  }
  if (row.isCancel) {
    await tickets.raise({
      title: `Поставщик «${order.supplier?.name ?? order.supplierId}» отменил заказ (CRM #${order.originalId})`,
      message: `Статус у поставщика: «${row.name}». Проверьте заказ и свяжитесь с поставщиком или покупателем.`,
      source: 'BACKEND',
      severity: 'HIGH',
      orderId: order.id,
      dedupeKey: `order:${order.id}:supplier-canceled`
    });
    applied.push('canceled');
  }
  return applied;
}

/** Снять зависшие проверки (исполнитель не ответил): следующая уже запланирована при выдаче */
export async function releaseStaleChecks() {
  const { count } = await prisma.order.updateMany({
    where: { checkToken: { not: null }, checkLockedAt: { lt: new Date(Date.now() - env.TASK_LOCK_TIMEOUT_MIN * 60_000) } },
    data: { checkToken: null, checkKind: null, checkLockedAt: null, checkLockedBy: null }
  });
  return count;
}
