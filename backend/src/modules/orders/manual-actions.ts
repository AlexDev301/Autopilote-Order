import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { HttpError } from '@/shared/errors/http-error';
import { stageOf } from '@/modules/crm/refusal-monitor.service';
import { shipmentAtRefusal, statusIndex } from '@/modules/crm/order-status';
import { enqueue, isWritebackEnabled } from '@/modules/crm/crm-writeback.service';
import { schedule } from './cancellation.service';
import * as tickets from '@/modules/tickets/tickets.service';
import type { Prisma } from '@/generated/prisma/client';

import { linkAction, linkSupplierOrder } from './link-supplier-order';

const version = z.iso.datetime();
const crmId = z.int().positive().max(2147483647);
export const manualAction = z.discriminatedUnion('action', [
  linkAction,
  z.strictObject({
    action: z.literal('TASK'),
    updatedAt: version,
    taskStatus: z.enum(['COMPLETED', 'CANCELED', 'FAILED'])
  }),
  z.strictObject({ action: z.literal('CRM'), updatedAt: version, crmStatusId: crmId }),
  z.strictObject({
    action: z.literal('REFUSAL'),
    updatedAt: version,
    shipment: z.enum(['BEFORE', 'AFTER', 'UNKNOWN']),
    crmStatusId: crmId.optional()
  })
]);

const active = ['PENDING', 'CLAIMED', 'AUTHORIZED'];

export async function manualChange(
  id: number,
  change: z.infer<typeof manualAction>,
  actor: { userId: number; role: string }
) {
  const target = 'crmStatusId' in change ? change.crmStatusId : undefined;
  if ((target || change.action === 'TASK' || change.action === 'LINK') && actor.role !== 'ADMIN')
    throw HttpError.forbidden('Доступно администратору');
  if (target && !isWritebackEnabled()) throw HttpError.conflict('Запись в SalesDrive отключена');
  const index = await statusIndex();
  if (target && (!index.names.has(target) || (change.action === 'REFUSAL' && !index.refused.has(target)))) {
    throw HttpError.badRequest('Проверьте статус заявки и роли в справочнике SalesDrive');
  }
  const state = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${id} FOR UPDATE`;
    const order = await tx.order.findUnique({ where: { id }, include: { cancellation: { select: { state: true } } } });
    if (!order) throw HttpError.notFound('Задание не найдено');
    if (order.updatedAt.toISOString() !== change.updatedAt)
      throw HttpError.conflict('Задание изменилось. Обновите карточку.');
    if (order.cancellation && active.includes(order.cancellation.state))
      throw HttpError.conflict('Выполняется отмена у поставщика. Дождитесь результата.');
    if (change.action === 'LINK') {
      if (order.cancellation || (order.crmStatusId && index.refused.has(order.crmStatusId)))
        throw HttpError.conflict('По заявке есть отказ или отмена.');
      await linkSupplierOrder(tx, order, change, actor.userId);
      return { recorded: false };
    }
    const now = new Date();
    if (change.action === 'TASK') {
      const next = change.taskStatus;
      if (order.taskStatus === 'PROCESSING') throw HttpError.conflict('Задание у исполнителя');
      if (order.refusedAt && next !== 'CANCELED' && ['NEW', 'AWAITING_DECISION'].includes(order.taskStatus))
        throw HttpError.conflict('По заданию уже зафиксирован отказ');
      if (next === order.taskStatus) throw HttpError.conflict('Статус уже установлен');
      if (order.supplierCanceledAt && next !== 'CANCELED') throw HttpError.conflict('Заказ уже отменён поставщиком');
      const patch: Prisma.OrderUpdateInput = {
        taskStatus: next,
        canceledBy: next === 'CANCELED' ? 'USER' : null,
        retryAt: null,
        lockedAt: null,
        lockedBy: null,
        claimToken: null,
        manualTtnCheck:false,manualStatusCheck:false,checkKind: null,
        checkToken: null,
        checkLockedBy: null,
        checkLockedAt: null,
        ttnDeadline: null,
        nextTtnCheckAt: null,
        errorMessage: next === 'FAILED' ? 'Статус «Ошибка» установлен вручную' : null,
        failReason: null,
        manualTaskChange: { from: order.taskStatus, to: next, userId: actor.userId, at: now.toISOString() }
      };
      await tx.order.update({ where: { id }, data: patch });
      return { recorded: false };
    }
    if (target) {
      if (target === order.crmStatusId) throw HttpError.conflict('Этот статус уже указан в CRM');
      if (await tx.crmOutbox.count({ where: { orderId: id, kind: 'STATUS:manual', status: 'PENDING' } })) {
        throw HttpError.conflict('Дождитесь отправки предыдущего статуса в CRM');
      }
      await enqueue(
        {
          orderId: id,
          crmId: order.originalId,
          kind: 'STATUS:manual',
          data: { statusId: target, expected: order.crmStatusId, by: actor.userId, wasRefused: !!order.refusedAt }
        },
        tx
      );
    }
    if (change.action !== 'REFUSAL') return { recorded: false };
    const stage = order.refusalStage ?? stageOf(order);
    const known =
      order.refusalShipment ??
      (order.crmStatusId && index.shipped.has(order.crmStatusId) ? 'AFTER' : shipmentAtRefusal(order, stage));
    if (order.refusedAt && (known !== 'UNKNOWN' || change.shipment === 'UNKNOWN')) {
      throw HttpError.conflict('Отказ уже зафиксирован');
    }
    if (change.shipment === 'BEFORE' && known === 'AFTER')
      throw HttpError.conflict('Есть подтверждение отправки. Проверьте этап отказа.');
    const shipment = change.shipment === 'UNKNOWN' ? known : change.shipment;
    const stop =
      ['NEW', 'AWAITING_DECISION', 'FAILED', 'OWN_STOCK'].includes(order.taskStatus) &&
      !order.placedAt &&
      !order.supplierOrderId &&
      !order.placementUncertain;
    await tx.order.update({
      where: { id },
      data: {
        refusedAt: order.refusedAt ?? now,
        refusalStage: stage,
        refusalShipment: shipment,
        refusalManualBy: actor.userId,
        ...(stop && {
          taskStatus: 'CANCELED',
          canceledBy: 'REFUSAL',
          retryAt: null,
          errorMessage: 'Отказ покупателя зафиксирован вручную'
        })
      }
    });
    return { recorded: true, originalId: order.originalId, shipment, stage, stop };
  });
  const queued = !!(state.recorded && !state.stop && state.shipment !== 'AFTER' && !target && (await schedule(id)));
  if (state.recorded) {
    const stage =
      state.shipment === 'AFTER'
        ? 'после отправки'
        : state.shipment === 'BEFORE'
          ? 'до отправки'
          : 'этап отправки неизвестен';
    const todo = state.stop
      ? 'Задание снято.'
      : state.shipment === 'AFTER'
        ? 'Проверьте возврат отправления.'
        : queued
          ? 'Запрошена отмена у поставщика. Дождитесь подтверждения.'
          : target
            ? 'Статус отправляется в CRM. После подтверждения сервис проверит возможность отмены.'
            : 'Автоотмена не запрошена. Проверьте статус CRM и заказ у поставщика.';
    await tickets.raise({
      source: 'PANEL',
      orderId: id,
      severity: state.stage === 'DURING_PLACEMENT' ? 'CRITICAL' : 'HIGH',
      title: 'Отказ покупателя: CRM #' + state.originalId,
      message: 'Отказ отмечен вручную, ' + stage + '. ' + todo,
      dedupeKey: 'order:' + id + ':refusal'
    });
  }
  return { crmQueued: !!target, cancellationQueued: queued, stopped: !!state.stop };
}
