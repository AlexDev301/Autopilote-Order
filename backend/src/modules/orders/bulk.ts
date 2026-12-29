import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { HttpError } from '@/shared/errors/http-error';
import type { UserAuth } from '@/shared/types/express';
import { refusalStatusIds } from '@/modules/settings/settings.service';
import { resyncOne } from '@/modules/crm/crm-sync.service';
import { recheck } from '@/modules/product-lookup/stock-check.service';
import { runSupplier } from '@/modules/suppliers/api/api-monitor.service';
import { manualChange } from './manual-actions';
import { update } from './orders.service';
import { canRead, confirmInput, confirmTtn, requestSupplierCheck } from './supplier-review';

export const bulkSchema = z
  .strictObject({
    action: z.enum(['CHECK', 'CRM', 'STOCK', 'RETRY', 'CANCEL', 'COMPLETED', 'FAILED', 'CONFIRM']),
    rows: z
      .array(
        z.strictObject({
          id: z.int().positive().max(2147483647),
          updatedAt: z.iso.datetime(),
          review: confirmInput.optional()
        })
      )
      .min(1)
      .max(25)
  })
  .refine((v) => new Set(v.rows.map((r) => r.id)).size === v.rows.length, 'Повтор задания в одной группе');

type Result = { id: number; state: 'ok' | 'queued' | 'skip' | 'error'; message: string };
const failure = (id: number, e: unknown): Result => ({
  id,
  state: e instanceof HttpError && [400, 404, 409].includes(e.status) ? 'skip' : 'error',
  message: e instanceof HttpError ? e.message : 'Не удалось завершить действие. Проверьте карточку задания.'
});

// Читаем только явно подтверждённые ID. Повторно применять фильтр во время выполнения нельзя:
// при смене статуса меняются и количество строк, и границы страниц.
export async function runBulk({ action, rows }: z.infer<typeof bulkSchema>, actor: UserAuth) {
  if (['CONFIRM', 'COMPLETED', 'FAILED'].includes(action) && actor.role !== 'ADMIN')
    throw HttpError.forbidden('Доступно администратору');
  const orders = await prisma.order.findMany({
    where: { id: { in: rows.map((r) => r.id) } },
    include: {
      supplier: { select: { apiToken: true, apiProvider: true, apiMonitor: true } },
      cancellation: { select: { state: true } }
    }
  });
  const groups = new Map<number, number[]>();
  const results = new Map<number, Result>();
  const refused = action === 'RETRY' ? await refusalStatusIds() : [];
  for (const row of rows) {
    const { id } = row;
    const o = orders.find((v) => v.id === id);
    const report = (message: string, state: Result['state'] = 'ok') => results.set(id, { id, state, message });
    try {
      if (!o) throw HttpError.notFound('Задание не найдено.');
      if (o.updatedAt.toISOString() !== row.updatedAt)
        throw HttpError.conflict('Задание изменилось после выбора. Выберите его заново.');
      if (action === 'CRM') {
        const data = await resyncOne(o.originalId, 'bulk');
        report(
          data.outcome !== 'updated'
            ? 'В CRM нет изменений.'
            : data.itemsUpdated
              ? 'Данные и товары обновлены.'
              : 'Поля CRM обновлены. Состав заказа сохранён.'
        );
        continue;
      }
      if (action === 'STOCK') {
        await recheck(id);
        const checked = await prisma.order.findUniqueOrThrow({
          where: { id },
          select: { stockCheckError: true, stockCheckedAt: true }
        });
        if (checked.stockCheckError) report(checked.stockCheckError, 'error');
        else if (!checked.stockCheckedAt) report('Проверка товаров ожидает выполнения.', 'queued');
        else report('Товары проверены. Подробности в карточке.');
        continue;
      }
      if (o.checkToken || o.manualStatusCheck || o.manualTtnCheck)
        throw HttpError.conflict('Уже запрошена проверка у поставщика.');
      if (o.cancellation && ['PENDING', 'CLAIMED', 'AUTHORIZED'].includes(o.cancellation.state))
        throw HttpError.conflict('Выполняется отмена у поставщика.');
      switch (action) {
        case 'CHECK': {
          if (!canRead(o)) throw HttpError.conflict('Нужен размещённый заказ с номером у поставщика и без отмены.');
          if (o.supplier?.apiMonitor && o.supplier.apiToken && o.supplier.apiProvider) {
            groups.set(o.supplierId!, [...(groups.get(o.supplierId!) ?? []), id]);
          } else {
            const r = await requestSupplierCheck(id);
            const label = r.ttn && r.status ? 'ТТН и статус' : r.ttn ? 'ТТН' : 'Статус';
            report(label + (r.queued ? ' · в очереди исполнителя' : ' · получен ответ'), r.queued ? 'queued' : 'ok');
          }
          break;
        }
        case 'CONFIRM':
          if (!row.review) throw HttpError.conflict('Нет выбранной замены ТТН.');
          await confirmTtn(id, row.review, actor.userId);
          report('ТТН принята. Отправка в SalesDrive в очереди.', 'queued');
          break;
        case 'RETRY':
          if (o.placedAt || o.supplierOrderId || o.placementUncertain || o.supplierCanceledAt)
            throw HttpError.conflict('Возможен повторный заказ у поставщика. Проверьте карточку вручную.');
          if (o.refusedAt || (o.crmStatusId && refused.includes(o.crmStatusId)))
            throw HttpError.conflict('Зафиксирован отказ покупателя.');
          if (!['FAILED', 'CANCELED'].includes(o.taskStatus) && !(o.taskStatus === 'NEW' && o.retryAt))
            throw HttpError.conflict('Повтор доступен после ошибки, отмены или во время паузы.');
          await update(id, { taskStatus: 'NEW' }, actor, o.updatedAt);
          report('Задание возвращено в очередь.', 'queued');
          break;
        case 'CANCEL':
          if (!['NEW', 'FAILED', 'WAITING_TTN', 'AWAITING_DECISION', 'OWN_STOCK'].includes(o.taskStatus))
            throw HttpError.conflict('В текущем статусе задание снять нельзя.');
          await update(id, { taskStatus: 'CANCELED' }, actor, o.updatedAt);
          report(
            o.placedAt || o.supplierOrderId || o.placementUncertain
              ? 'Задание снято. Проверьте заказ у поставщика.'
              : 'Задание снято.'
          );
          break;
        case 'COMPLETED':
        case 'FAILED':
          await manualChange(id, { action: 'TASK', taskStatus: action, updatedAt: row.updatedAt }, actor);
          report(action === 'COMPLETED' ? 'Установлено «Выполнено».' : 'Установлено «Ошибка».');
          break;
      }
    } catch (e) {
      results.set(id, failure(id, e));
    }
  }
  for (const [supplierId, ids] of groups) {
    const verifiedIds = new Set<number>();
    try {
      const run = await runSupplier(supplierId, { force: true, orderIds: ids, verifiedIds });
      const states = await prisma.order.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          supplierTtnSeen: true,
          supplierStatus: true,
          supplierStatusCheckError: true,
          supplierTtnReview: true,
          supplierCanceledAt: true
        }
      });
      for (const id of ids) {
        const state = states.find((s) => s.id === id);
        if (!verifiedIds.has(id) || !state) {
          results.set(id, {
            id,
            state: 'error',
            message: run.error || 'Заказ не удалось однозначно проверить. Сверьте номер и доступ к API.'
          });
          continue;
        }
        const status = state.supplierStatusCheckError || state.supplierStatus || 'Статус не получен';
        const number = state.supplierCanceledAt
          ? 'Отменён поставщиком'
          : state.supplierTtnSeen
            ? 'ТТН ' + state.supplierTtnSeen
            : 'ТТН не получена';
        results.set(id, {
          id,
          state: state.supplierStatusCheckError ? 'error' : 'ok',
          message: [status, number, ...(state.supplierTtnReview ? ['Проверьте замену ТТН'] : [])].join(' · ')
        });
      }
    } catch (e) {
      for (const id of ids) results.set(id, failure(id, e));
    }
  }
  return rows.map((r) => results.get(r.id)!);
}
