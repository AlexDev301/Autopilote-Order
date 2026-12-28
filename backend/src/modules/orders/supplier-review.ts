import { policySelect, stopReason } from '@/modules/suppliers/ttn-replacement';
import { z } from 'zod';
import { env } from '@/config/env';
import { Prisma, type Order } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { HttpError } from '@/shared/errors/http-error';
import * as crm from '@/modules/crm/crm-writeback.service';
import { carrierFromProvider, type Carrier } from '@/modules/crm/salesdrive/salesdrive.client';
import { refusalStatusIds } from '@/modules/settings/settings.service';
import { publishTicket } from '@/modules/tickets/tickets.service';
import { normalizeTtn } from './ttn-format';
import { resetForNumber } from './ttn-pdf.service';

export const clearObservation = {
  ttnSeenStatuses: [],
  supplierTtnSeen: null,
  supplierTtnCheckedAt: null,
  supplierStatusCheckedAt: null,
  supplierTtnReview: Prisma.DbNull,
  supplierTtnAccepted: Prisma.DbNull,
  manualTtnCheck: false,
  manualStatusCheck: false,
  supplierTtnCheckError: null,
  supplierStatusCheckError: null
};
const key = (id: number) => 'order:' + id + ':supplier-ttn-change';
export const closeReview = (tx: Prisma.TransactionClient, id: number) =>
  tx.ticket.updateMany({
    where: { dedupeKey: key(id), status: { not: 'CLOSE' } },
    data: { status: 'CLOSE', resolvedAt: new Date() }
  });
const active = ['PENDING', 'CLAIMED', 'AUTHORIZED'];
export const canRead = (o: Order) =>
  !!(
    o.placedAt &&
    o.supplierId &&
    o.supplierOrderId?.trim() &&
    !o.supplierCanceledAt &&
    ['WAITING_TTN', 'COMPLETED', 'TTN_RECEIVED', 'FAILED'].includes(o.taskStatus)
  );
export const canWrite = () => crm.isWritebackEnabled() && env.SALESDRIVE_PUSH_TTN;

export async function checkOptions(o: Order) {
  if (!canRead(o)) return null;
  const s = await prisma.supplier.findUnique({
    where: { id: o.supplierId! },
    select: { apiMonitor: true, apiToken: true, apiProvider: true }
  });
  if (!s) return null;
  const api = !!(s.apiMonitor && s.apiToken && s.apiProvider);
  const templates = api
    ? []
    : await prisma.supplierTemplate.findMany({
        where: { supplierId: o.supplierId!, isActive: true, kind: { in: ['TTN', 'STATUS'] } },
        select: { kind: true }
      });
  return {
    api,
    ttn: api || templates.some((t) => t.kind === 'TTN'),
    status: api || templates.some((t) => t.kind === 'STATUS'),
    busy: !!o.checkToken
  };
}

export async function requestSupplierCheck(id: number) {
  const o = await prisma.order.findUnique({ where: { id }, include: { cancellation: { select: { state: true } } } });
  if (!o) throw HttpError.notFound('Задание не найдено');
  const opts = await checkOptions(o);
  if (!opts || (o.cancellation && active.includes(o.cancellation.state)))
    throw HttpError.conflict('Проверьте номер заказа у поставщика, статус и отмену.');
  if (opts.busy) throw HttpError.conflict('Проверка уже выполняется.');
  if (opts.api) {
    const { runSupplier } = await import('@/modules/suppliers/api/api-monitor.service');
    const result = await runSupplier(o.supplierId!, { orderId: id, force: true });
    if (result.error) throw HttpError.badGateway(result.error);
    if (result.badIds.length) throw HttpError.badRequest('Проверьте формат номера заказа у поставщика.');
    if (result.notFound.length) throw HttpError.conflict('Поставщик не нашёл заказ по этому номеру.');
    if (!result.checked)
      throw HttpError.conflict('Не удалось однозначно проверить заказ. Обновите карточку и проверьте номер у поставщика.');
    return { queued: false, ttn: true, status: true };
  }
  if (!opts.ttn && !opts.status) throw HttpError.badRequest('Включите API или добавьте шаблон проверки ТТН либо статуса.');
  const r = await prisma.order.updateMany({
    where: {
      id,
      updatedAt: o.updatedAt,
      checkToken: null,
      manualStatusCheck: false,
      manualTtnCheck: false,
      NOT: { cancellation: { state: { in: active } } }
    },
    data: { manualTtnCheck: opts.ttn, manualStatusCheck: opts.status }
  });
  if (!r.count) throw HttpError.conflict('Задание изменилось или уже ожидает проверки.');
  return { queued: true, ttn: opts.ttn, status: opts.status };
}

type Identity = Pick<Order, 'id' | 'supplierId' | 'placedAt' | 'supplierOrderId'>;
export type Review = {
  reason?: string;
  autoId?: number;
  awaitStatus?: boolean;
  from: string | null;
  to: string;
  carrier: Carrier;
  at: string;
  supplierId: number;
  supplierOrderId: string;
  placedAt: string;
};
const asReview = (value: Prisma.JsonValue) => value as Review | null;
export async function observeNumber(
  order: Identity,
  number: string | null,
  carrier?: Carrier,
  freshStatus = false,
  split = false
) {
  const id = order.id;
  const ticket = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM orders WHERE id=${id} FOR UPDATE`;
    const o = await tx.order.findUnique({
      where: { id },
      include: { supplier: { select: policySelect }, cancellation: { select: { state: true } } }
    });
    if (
      !o ||
      !canRead(o) ||
      o.supplierId !== order.supplierId ||
      o.supplierOrderId !== order.supplierOrderId ||
      o.placedAt?.getTime() !== order.placedAt?.getTime() ||
      (o.cancellation && active.includes(o.cancellation.state))
    )
      return;
    const now = new Date();
    const fields: Prisma.OrderUpdateInput = {
      supplierTtnSeen: number,
      supplierTtnCheckedAt: now,
      supplierTtnCheckError: null
    };
    const previous = asReview(o.supplierTtnReview);
    // Пустой ответ не является отменой ранее обнаруженной замены.
    const changed =
      number && normalizeTtn(o.deliveryNumber) !== number && !(o.taskStatus === 'WAITING_TTN' && !o.deliveryNumber);
    const provider = carrier ?? carrierFromProvider(o.deliveryProvider);
    const fresh =
      changed &&
      (!previous || previous.from !== o.deliveryNumber || previous.to !== number || previous.carrier !== provider);
    if (!fresh) {
      if (number && !changed && previous) {
        await closeReview(tx, id);
        fields.supplierTtnReview = Prisma.DbNull;
      }
      await tx.order.update({ where: { id }, data: fields });
      return;
    }
    await closeReview(tx, id);
    const r: Review = {
      from: o.deliveryNumber,
      to: number!,
      carrier: provider,
      at: now.toISOString(),
      supplierId: o.supplierId!,
      supplierOrderId: o.supplierOrderId!,
      placedAt: o.placedAt!.toISOString()
    };
    const needsStatus =
      split &&
      !freshStatus &&
      o.supplier?.ttnReplacementMode === 'UNTIL_STATUS' &&
      o.supplier.ttnStopKeys.length > 0 &&
      !!(await tx.supplierTemplate.count({ where: { supplierId: o.supplierId!, kind: 'STATUS', isActive: true } }));
    const reason = await stopReason(tx, o, needsStatus ? 'scheduled' : freshStatus);
    if (reason) r.reason = reason;
    else if (!canWrite() || o.refusedAt || (o.crmStatusId && (await refusalStatusIds()).includes(o.crmStatusId)))
      r.reason = 'Проверьте отказ и доступность записи в SalesDrive.';
    else if (
      await tx.crmOutbox.count({
        where: { orderId: id, kind: { in: ['TTN', 'TTN:confirmed', 'TTN:auto'] }, status: 'PENDING' }
      })
    )
      r.reason = 'Предыдущая ТТН ещё в очереди SalesDrive.';
    else {
      if (needsStatus) {
        fields.manualStatusCheck = true;
        r.awaitStatus = true;
      }
      const queued = await crm.enqueue(
        { orderId: id, crmId: o.originalId, kind: 'TTN:auto', data: { [provider]: { ttn: r.to } } },
        tx
      );
      if (queued) r.autoId = queued.id;
    }
    fields.supplierTtnReview = r;
    await tx.order.update({ where: { id }, data: fields });
    return tx.ticket.create({
      data: {
        orderId: id,
        source: 'BACKEND',
        severity: 'HIGH',
        dedupeKey: key(id),
        title: (o.deliveryNumber ? 'Поставщик изменил ТТН' : 'У поставщика появилась ТТН') + ' · CRM #' + o.originalId,
        massage:
          'Заказ у поставщика №' +
          o.supplierOrderId +
          '\nВ задании ' +
          (o.deliveryNumber || 'нет номера') +
          '\nУ поставщика ' +
          number +
          (r.autoId
            ? '\nАвтозамена поставлена в очередь. Перед записью сервис сверит заявку в SalesDrive.'
            : '\n' + (r.reason ?? '') + ' Проверьте и подтвердите номер в карточке задания.')
      }
    });
  });
  if (ticket) publishTicket(ticket);
  return !!ticket;
}

export const confirmInput = z.strictObject({
  from: z.string().nullable(),
  to: z.string().min(1).max(30),
  at: z.iso.datetime()
});
export async function confirmTtn(id: number, input: z.infer<typeof confirmInput>, actor: number) {
  if (!canWrite()) throw HttpError.conflict('Передача ТТН в SalesDrive отключена. Номер не изменён.');
  const refused = await refusalStatusIds();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM orders WHERE id=${id} FOR UPDATE`;
    const o = await tx.order.findUnique({ where: { id }, include: { cancellation: { select: { state: true } } } });
    if (!o) throw HttpError.notFound('Задание не найдено');
    const r = asReview(o.supplierTtnReview);
    if (
      !canRead(o) ||
      o.refusedAt ||
      (o.crmStatusId && refused.includes(o.crmStatusId)) ||
      o.checkToken ||
      o.manualTtnCheck ||
      o.manualStatusCheck ||
      (o.cancellation && active.includes(o.cancellation.state)) ||
      !r ||
      o.supplierTtnCheckError ||
      r.from !== o.deliveryNumber ||
      r.to !== o.supplierTtnSeen ||
      r.to !== normalizeTtn(r.to) ||
      r.supplierId !== o.supplierId ||
      r.supplierOrderId !== o.supplierOrderId ||
      r.placedAt !== o.placedAt?.toISOString() ||
      r.at !== input.at ||
      r.from !== input.from ||
      r.to !== input.to
    )
      throw HttpError.conflict('Данные изменились или проверка не завершена. Проверьте ТТН у поставщика ещё раз.');
    if (
      await tx.crmOutbox.count({
        where: { orderId: id, kind: { in: ['TTN', 'TTN:confirmed', 'TTN:auto'] }, status: 'PENDING' }
      })
    )
      throw HttpError.conflict('Дождитесь отправки предыдущей ТТН в CRM.');
    delete r.autoId;
    await commitNumber(tx, o, r, actor);
    return { queued: true };
  });
}
export async function commitNumber(tx: Prisma.TransactionClient, o: Order, r: Review, actor: number | null) {
  const id = o.id;
  const finish =
    o.taskStatus === 'WAITING_TTN' ||
    o.taskStatus === 'TTN_RECEIVED' ||
    (o.taskStatus === 'FAILED' && o.failReason === 'TTN_TIMEOUT');
  await tx.order.update({
    where: { id },
    data: {
      deliveryNumber: r.to,
      ...resetForNumber,
      supplierTtnReview: Prisma.DbNull,
      supplierTtnAccepted: { ...r, userId: actor, automatic: actor === null, confirmedAt: new Date().toISOString() },
      ...(finish && {
        taskStatus: 'COMPLETED',
        status: 'DELIVERING',
        ttnDeadline: null,
        failReason: null,
        errorMessage: null,
        claimToken: null,
        lockedAt: null,
        lockedBy: null,
        retryAt: null
      })
    }
  });
  // Замена номера не должна повторно назначить CRM-статус первого получения ТТН.
  if (actor !== null) {
    const queued = await crm.enqueue(
      { orderId: id, crmId: o.originalId, kind: 'TTN:confirmed', data: { [r.carrier]: { ttn: r.to } } },
      tx
    );
    if (!queued) throw HttpError.conflict('Не удалось поставить ТТН в очередь SalesDrive.');
  }
  await closeReview(tx, id);
  if (finish)
    await tx.ticket.updateMany({
      where: { dedupeKey: 'order:' + id + ':ttn-timeout', status: { not: 'CLOSE' } },
      data: { status: 'CLOSE', resolvedAt: new Date() }
    });
}
