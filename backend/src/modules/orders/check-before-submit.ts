import { env } from '@/config/env';
import { prisma } from '@/lib/prisma';
import * as sd from '@/modules/crm/salesdrive/salesdrive.client';
import { CrmRateLimitError } from '@/modules/crm/salesdrive/salesdrive.rate-limiter';
import * as settings from '@/modules/settings/settings.service';
import * as tickets from '@/modules/tickets/tickets.service';
import { HttpError } from '@/shared/errors/http-error';

const retryDelay = 5 * 60_000;
const stale = () => HttpError.conflict('Задание изменилось или уже не принадлежит исполнителю. Оформление остановлено.');
type Decision =
  | { kind: 'retry'; message: string; retryAt?: Date }
  | { kind: 'refused'; statusId?: number; reasonId?: number }
  | { kind: 'allow'; statusId: number };

function positiveId(value: unknown) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value.trim()))) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

// Read one order without running CRM sync, changing items or advancing a poll cursor.
async function decision(id: string): Promise<Decision> {
  const ids = await settings.refusalStatusIds();
  if (!ids.length) return { kind: 'retry', message: 'В настройках CRM не указаны статусы отказа' };
  if (!sd.isConfigured()) return { kind: 'retry', message: 'Нет подключения к SalesDrive' };
  const { useRejectionReason } = await settings.get('refusalMonitoring');
  try {
    const res = await sd.listOrders(
      { page: 1, limit: 5, filter: { id: { from: id, to: id } } },
      { noWait: true, timeoutMs: 10000, operation: 'preflight' }
    );
    const rows = (res.data as Array<{ id?: unknown; statusId?: unknown; rejectionReasonId?: unknown }>)
      .filter(row => row && String(row.id) === id);
    if (rows.length !== 1) return { kind: 'retry', message: 'Не удалось однозначно найти заявку в SalesDrive' };
    const statusId = positiveId(rows[0].statusId);
    const reason = rows[0].rejectionReasonId;
    const reasonId = positiveId(reason);
    if ((statusId && ids.includes(statusId)) || (useRejectionReason && reasonId)) {
      return { kind: 'refused', statusId, reasonId };
    }
    if (!statusId || (useRejectionReason && reason != null && reason !== '' && reason !== 0 && reason !== '0' && !reasonId)) {
      return { kind: 'retry', message: 'Некорректный статус или причина отказа в ответе SalesDrive' };
    }
    return { kind: 'allow', statusId };
  } catch (e) {
    if (e instanceof CrmRateLimitError) return { kind: 'retry', message: 'Достигнут лимит SalesDrive', retryAt: e.retryAt };
    return { kind: 'retry', message: 'Нет подтверждения статуса из SalesDrive' };
  }
}

// No transaction across HTTP. Every decision is bound to the current claim, supplier and order.
export async function checkBeforeSubmit(id: number, claimToken: string) {
  const owner = { id, taskStatus: 'PROCESSING' as const, claimToken };
  const order = await prisma.order.findFirst({
    where: owner,
    select: { originalId: true, supplierId: true, refusedAt: true, attempts: true,
      supplier: { select: { name: true, checkCrmBeforeSubmit: true } } }
  });
  if (!order?.supplier) throw stale();
  const required = order.supplier.checkCrmBeforeSubmit;
  const where = { ...owner, supplierId: order.supplierId, originalId: order.originalId };
  const result: Decision = order.refusedAt ? { kind: 'refused' }
    : !required ? { kind: 'allow', statusId: 0 } : await decision(order.originalId);
  const now = new Date();
  const release = { lockedAt: null, lockedBy: null, claimToken: null, basStep: null, basStepAt: null };
  if (result.kind === 'allow') {
    const granted = await prisma.order.updateMany({
      where: { ...where, supplier: { checkCrmBeforeSubmit: required }, refusedAt: null },
      data: { lockedAt: now, basStepAt: now, basStep: required ? 'Проверено в SalesDrive перед оформлением' : 'Проверка перед оформлением',
        ...(required && { crmStatusId: result.statusId }) }
    });
    if (granted.count) return { ok: true, crmChecked: required, taskStatus: 'PROCESSING' as const,
      lockedUntil: new Date(now.getTime() + env.TASK_LOCK_TIMEOUT_MIN * 60_000) };
  }

  // The background monitor may have detected a refusal during the request.
  const refused = result.kind === 'refused';
  const message = 'Зафиксирован отказ покупателя. Заказ поставщику не отправлен.';
  const canceled = await prisma.order.updateMany({
    where: { ...where, ...(!refused && { refusedAt: { not: null } }) },
    data: { ...release, taskStatus: 'CANCELED', canceledBy: 'REFUSAL', refusalStage: 'BEFORE_SUPPLIER',
      refusedAt: order.refusedAt ?? now, retryAt: null, errorMessage: message,
      ...(refused && { crmStatusId: result.statusId, rejectionReasonId: result.reasonId }) }
  });
  if (canceled.count) {
    await tickets.raise({ title: 'Отказ перед оформлением, CRM #' + order.originalId, message, source: 'BACKEND',
      orderId: id, severity: 'MEDIUM', dedupeKey: 'order:' + id + ':refusal' });
    throw HttpError.conflict(message);
  }
  const issue = result.kind === 'retry' ? result.message : 'Изменилась настройка проверки CRM';
  const retryAt = new Date(Math.max(now.getTime() + retryDelay, result.kind === 'retry' ? result.retryAt?.getTime() ?? 0 : 0));
  const deferred = await prisma.order.updateMany({
    where: { ...where, refusedAt: null },
    data: { ...release, taskStatus: 'NEW', retryAt, attempts: Math.max(0, order.attempts - 1), errorMessage: issue }
  });
  if (!deferred.count) throw stale();
  await tickets.raise({ title: 'Проверка CRM перед оформлением, ' + (order.supplier.name ?? order.supplierId),
    message: issue + '. Заявка #' + order.originalId + ' оставлена в очереди. Повтор не раньше ' +
      retryAt.toLocaleString('ru-RU', { timeZone: env.SALESDRIVE_TIMEZONE }),
    orderId: id, source: 'BACKEND', severity: 'HIGH', dedupeKey: 'supplier:' + order.supplierId + ':crm-check' });
  throw HttpError.conflict(issue + '. Заказ не отправлен, задание возвращено в очередь.');
}
