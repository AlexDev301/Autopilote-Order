import { prisma } from '@/lib/prisma';
import * as tickets from '@/modules/tickets/tickets.service';
import { HttpError } from '@/shared/errors/http-error';

// Авто-пауза поставщика: после failStreakLimit ошибок оформления подряд его задания перестают выдаваться
// исполнителю (остаются в очереди NEW), пока оператор не нажмёт «Возобновить».
// failStreakLimit = null - правило выключено (счётчик всё равно ведётся, чтобы было видно в карточке).
//
// Считаются только ошибки, похожие на поломку сценария или сайта: нет товара, другая цена и неподходящий способ оплаты -
// обычная ситуация с конкретным заказом, они не считаются и счётчик не сбрасывают.
// TODO(review): консервативный выбор - CART_MISMATCH, AUTH_FAILED, SITE_CHANGED, OTHER и зависшие задания считаются.

const NOT_COUNTED = new Set(['OUT_OF_STOCK', 'PRICE_CHANGED', 'PAYMENT_METHOD_MISMATCH']);

/** Заказ у поставщика оформлен - серия ошибок прервана */
export async function onPlacementSucceeded(supplierId: number | null | undefined) {
  if (!supplierId) return;
  await prisma.supplier.updateMany({ where: { id: supplierId, failStreak: { gt: 0 } }, data: { failStreak: 0 } });
}

/**
 * Оформление закончилось ошибкой (окончательно, без повтора).
 * Возвращает true, если поставщик только что поставлен на паузу.
 */
export async function onPlacementFailed(
  supplierId: number | null | undefined,
  info: { reason?: string | null; orderId: number; crmId: string; error?: string | null }
) {
  if (!supplierId || (info.reason && NOT_COUNTED.has(info.reason))) return false;
  // Атомарно: параллельные отчёты не потеряют ни одной ошибки
  const [row] = await prisma.$queryRaw<Array<{ fail_streak: number; fail_streak_limit: number | null; name: string | null }>>`
    UPDATE supplies SET fail_streak = fail_streak + 1 WHERE id = ${supplierId}
    RETURNING fail_streak, fail_streak_limit, name`;
  if (!row?.fail_streak_limit || row.fail_streak < row.fail_streak_limit) return false;

  const reason = `${row.fail_streak} ошибок оформления подряд. Последняя: CRM #${info.crmId}${info.error ? ` - ${info.error.slice(0, 300)}` : ''}`;
  const { count } = await prisma.supplier.updateMany({
    where: { id: supplierId, pausedAt: null },
    data: { pausedAt: new Date(), pauseReason: reason }
  });
  if (!count) return false; // уже на паузе
  const queued = await prisma.order.count({ where: { supplierId, taskStatus: 'NEW' } });
  await tickets.raise({
    title: `Поставщик «${row.name ?? supplierId}» на паузе: ${row.fail_streak} ошибок подряд`,
    message:
      `${reason}\n\nЗадания поставщика в очереди (${queued}) не выдаются исполнителю, пока поставщика не возобновят ` +
      '(Поставщики → карточка → «Возобновить»). Проверьте шаблон и кабинет поставщика.',
    source: 'BACKEND',
    severity: 'HIGH',
    orderId: info.orderId,
    dedupeKey: `supplier:${supplierId}:paused`
  });
  return true;
}

/** Поставить на паузу вручную */
export async function pause(supplierId: number, reason?: string) {
  const s = await prisma.supplier.findUnique({ where: { id: supplierId }, select: { id: true } });
  if (!s) throw HttpError.notFound('Supplier not found');
  await prisma.supplier.updateMany({
    where: { id: supplierId, pausedAt: null },
    data: { pausedAt: new Date(), pauseReason: reason?.trim() || 'Поставлен на паузу вручную' }
  });
}

/** Возобновить выдачу заданий: пауза снимается, счётчик ошибок обнуляется */
export async function resume(supplierId: number) {
  const s = await prisma.supplier.findUnique({ where: { id: supplierId }, select: { id: true } });
  if (!s) throw HttpError.notFound('Supplier not found');
  await prisma.supplier.update({ where: { id: supplierId }, data: { pausedAt: null, pauseReason: null, failStreak: 0 } });
}
