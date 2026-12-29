import { prisma } from '@/lib/prisma';
import * as sd from './salesdrive/salesdrive.client';
import { statusIndex } from './order-status';
import { checkFromSync } from './refusal-monitor.service';
import { applyOutcome } from './outcome-tracker.service';
import { schedule } from '@/modules/orders/cancellation.service';

const request = { manual: true, noWait: true };
async function currentStatus(crmId: string, attempt: number) {
  const list = await sd.listOrders({ page: 1, limit: 5, filter: { id: { from: crmId, to: crmId } } }, { ...request, attempt, operation: 'verifyStatus' });
  const matches = (list.data as { id?: unknown; statusId?: unknown }[]).filter(r => String(r?.id) === crmId);
  const value = Number(matches[0]?.statusId);
  if (matches.length !== 1 || !Number.isSafeInteger(value) || value < 1) {
    throw new sd.SalesDriveError('Не удалось однозначно проверить текущий статус заявки SalesDrive', 422);
  }
  return value;
}

// Идемпотентная отправка через общую очередь. После таймаута сперва сверяем, применилось ли изменение.
export async function sendManualStatus(orderId: number | null, crmId: string, payload: Record<string, unknown>, attempt = 1) {
  const target = Number(payload.statusId);
  const index = await statusIndex();
  if (!orderId || !index.names.has(target)) throw new sd.SalesDriveError('Проверьте заявку и справочник статусов', 422);
  const o = await prisma.order.findUnique({
    where: { id: orderId },
    include: { cancellation: { select: { state: true } } }
  });
  if (
    !o ||
    o.originalId !== crmId ||
    (o.cancellation && ['PENDING', 'CLAIMED', 'AUTHORIZED'].includes(o.cancellation.state))
  ) {
    throw new sd.SalesDriveError('Заявка изменилась или отмена уже в работе', 422);
  }
  if (o.refusedAt && !index.refused.has(target) && !payload.wasRefused) {
    throw new sd.SalesDriveError('Покупатель отказался после создания запроса. Проверьте заявку.', 422);
  }
  const current = await currentStatus(crmId, attempt);
  if (current !== target) {
    if (current !== payload.expected || o.crmStatusId !== payload.expected) {
      throw new sd.SalesDriveError('Статус изменился. Обновите заявку из CRM перед повторной правкой.', 422);
    }
    await sd.updateOrder(crmId, { statusId: target }, { ...request, attempt, operation: 'manualStatus' });
    if ((await currentStatus(crmId, attempt)) !== target)
      throw new sd.SalesDriveError('SalesDrive не подтвердил новый статус, проверьте заявку', 422);
  }
  const updated = await prisma.order.updateMany({
    where: { id: orderId, crmStatusId: o.crmStatusId },
    data: {
      crmStatusId: target,
      ...(index.shipped.has(target) && !o.shipmentConfirmedAt && { shipmentConfirmedAt: new Date() })
    }
  });
  if (!updated.count) throw new sd.SalesDriveError('Заявка была обновлена параллельно, повторите синхронизацию', 422);
  if (index.refused.has(target)) {
    if (o.refusedAt && o.refusalManualBy) await schedule(orderId);
    else await checkFromSync(orderId, target, null);
  }
  await applyOutcome(orderId, target);
}
