import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { HttpError } from '@/shared/errors/http-error';

/**
 * Обзвон покупателей: заказы, по которым нужно связаться с покупателем.
 *
 * Сервис помечает заказ сам:
 *   OUT_OF_STOCK  - BAS сообщил, что товара нет у поставщика (или не найден на сайте);
 *   PRICE_CHANGED - у поставщика другая цена;
 *   NO_STOCK      - по базе товаров товара нет ни на нашем складе, ни у поставщика
 *                   (задание всё равно уходит BAS, как и раньше: база может отставать от сайта поставщика).
 * Оператор может отметить любой заказ вручную (MANUAL) и ведёт статус звонка.
 * Если заказ потом всё-таки оформился у поставщика, пометка NO_STOCK закрывается сама (DONE).
 */
export const CALL_REASONS = ['OUT_OF_STOCK', 'NO_STOCK', 'PRICE_CHANGED', 'MANUAL'] as const;
export type CallReason = (typeof CALL_REASONS)[number];

export const CALL_STATUSES = ['TO_CALL', 'NO_ANSWER', 'WAIT', 'INFORMED', 'CANCELED', 'DONE'] as const;
export type CallStatus = (typeof CALL_STATUSES)[number];

/** Статусы, при которых звонок ещё нужен (для счётчиков «к обзвону») */
export const OPEN_CALL_STATUSES: CallStatus[] = ['TO_CALL', 'NO_ANSWER'];

type Db = Prisma.TransactionClient | typeof prisma;

/**
 * Поставить заказ в обзвон. Если заказ уже в обзвоне и вопрос не закрыт - только обновляем причину.
 * Закрытый (DONE) или ещё не отмеченный - снова TO_CALL.
 */
export async function markForCall(db: Db, orderId: number, reason: CallReason): Promise<void> {
  await db.$executeRaw`
    UPDATE orders
       SET call_reason = ${reason},
           call_status = CASE WHEN call_status IS NULL OR call_status = 'DONE' THEN 'TO_CALL' ELSE call_status END,
           call_marked_at = CASE WHEN call_status IS NULL OR call_status = 'DONE' THEN (now() AT TIME ZONE 'UTC') ELSE call_marked_at END
     WHERE id = ${orderId}`;
}

/** Заказ оформлен у поставщика: пометка «нет по базе» оказалась ложной - закрываем, если ещё не звонили */
export async function resolveAfterPlacement(db: Db, orderId: number): Promise<void> {
  await db.$executeRaw`
    UPDATE orders
       SET call_status = 'DONE',
           call_note = COALESCE(call_note, 'Заказ оформлен у поставщика'),
           call_updated_at = (now() AT TIME ZONE 'UTC'),
           call_updated_by = 'system'
     WHERE id = ${orderId} AND call_reason = 'NO_STOCK' AND call_status = 'TO_CALL'`;
}

export interface CallUpdateDto {
  callStatus: CallStatus | null;
  callNote?: string | null;
}

/**
 * Оператор меняет статус звонка. callStatus: null - убрать заказ из обзвона.
 * Заказ, который сервис не помечал, при первой отметке получает причину MANUAL.
 */
export async function setCall(id: number, dto: CallUpdateDto, actor: { username?: string } | undefined) {
  const order = await prisma.order.findUnique({ where: { id }, select: { callReason: true, callMarkedAt: true } });
  if (!order) throw HttpError.notFound('Задание не найдено');
  const now = new Date();
  const by = actor?.username ? `user:${actor.username}` : 'user';

  if (dto.callStatus === null) {
    await prisma.order.update({
      where: { id },
      data: { callStatus: null, callReason: null, callMarkedAt: null, callNote: dto.callNote ?? null, callUpdatedAt: now, callUpdatedBy: by }
    });
    return;
  }
  await prisma.order.update({
    where: { id },
    data: {
      callStatus: dto.callStatus,
      callReason: order.callReason ?? 'MANUAL',
      callMarkedAt: order.callMarkedAt ?? now,
      ...(dto.callNote !== undefined && { callNote: dto.callNote }),
      callUpdatedAt: now,
      callUpdatedBy: by
    }
  });
}
