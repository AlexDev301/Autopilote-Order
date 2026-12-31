import { z } from 'zod';
import type { Order, Prisma } from '@/generated/prisma/client';
import { HttpError } from '@/shared/errors/http-error';
import { getAdapter } from '@/modules/suppliers/api/registry';
import { clearObservation } from './supplier-review';

// The number can appear in a URL and selectors in an existing monitoring template.
export const linkAction = z.strictObject({
  action: z.literal('LINK'),
  updatedAt: z.iso.datetime(),
  supplierId: z.int().positive(),
  supplierOrderId: z
    .string()
    .trim()
    .max(140)
    .transform((s) => s.replace(/^[№#]\s*/, ''))
    .pipe(
      z
        .string()
        .max(128)
        .regex(/^[\p{L}\p{N}][\p{L}\p{N}_.-]*$/u, 'Введите номер заказа без ссылки и пробелов')
    )
});

// manualChange locks the order and checks the version before calling this function.
export async function linkSupplierOrder(
  tx: Prisma.TransactionClient,
  order: Order,
  change: z.infer<typeof linkAction>,
  userId: number
) {
  const { supplierId, supplierOrderId } = change;
  if (supplierId !== order.supplierId) throw HttpError.conflict('Проверьте поставщика в карточке задания.');
  if (order.supplierOrderId?.trim()) throw HttpError.conflict('К заданию уже привязан заказ поставщика.');
  if (
    !['NEW', 'FAILED', 'AWAITING_DECISION', 'WAITING_TTN', 'TTN_RECEIVED', 'COMPLETED'].includes(order.taskStatus) ||
    order.fulfillment === 'OWN_STOCK' ||
    order.checkToken ||
    order.lockedAt
  )
    throw HttpError.conflict('Привязка недоступна в текущем состоянии задания.');
  if (order.refusedAt || order.supplierCanceledAt || order.canceledBy || order.outcome)
    throw HttpError.conflict('Есть отказ, отмена или итог доставки. Проверьте заявку.');
  if (await tx.crmOutbox.count({ where: { orderId: order.id, kind: 'STATUS:manual', status: 'PENDING' } }))
    throw HttpError.conflict('Дождитесь отправки статуса в SalesDrive.');

  // Serialize simultaneous manual links for this supplier, including different CRM orders.
  await tx.$queryRaw`SELECT id FROM supplies WHERE id = ${supplierId} FOR NO KEY UPDATE`;
  const supplier = await tx.supplier.findUniqueOrThrow({
    where: { id: supplierId },
    select: { apiMonitor: true, apiToken: true, apiProvider: true, ttnWaitHours: true }
  });
  const adapter = getAdapter(supplier.apiProvider);
  const api = supplier.apiMonitor && !!supplier.apiProvider && !!supplier.apiToken;
  if (api && !adapter) throw HttpError.conflict('Проверьте настройки API поставщика.');
  if (adapter && adapter.normalizeId(supplierOrderId) !== supplierOrderId)
    throw HttpError.badRequest('Номер не подходит для API поставщика. Введите только номер заказа.');
  const templates = api
    ? []
    : await tx.supplierTemplate.findMany({
        where: { supplierId, isActive: true, kind: { in: ['TTN', 'STATUS'] } },
        select: { kind: true }
      });
  if (!api && !templates.length)
    throw HttpError.conflict('Сначала настройте API или активируйте шаблон проверки статуса либо ТТН у поставщика.');

  // Narrow candidates in PostgreSQL, then use the same matching rule as the API monitor.
  const candidates = await tx.$queryRaw<Array<{ original_id: string; supplier_order_id: string }>>`
    SELECT original_id, supplier_order_id FROM orders
    WHERE supplier_id = ${supplierId} AND id <> ${order.id} AND supplier_order_id IS NOT NULL
    AND strpos(lower(regexp_replace(supplier_order_id, '[[:space:] ]+', '', 'g')), lower(${supplierOrderId})) > 0
  `;
  const duplicate = candidates.find((o) =>
    adapter
      ? adapter.normalizeId(o.supplier_order_id) === supplierOrderId
      : o.supplier_order_id.replace(/\s+/g, '').replace(/^[№#]/, '').toLowerCase() === supplierOrderId.toLowerCase()
  );
  if (duplicate) throw HttpError.conflict('Номер уже привязан к заявке CRM #' + duplicate.original_id);

  const now = new Date();
  const known = !!order.deliveryNumber?.trim();
  const next = known ? 'COMPLETED' : 'WAITING_TTN';
  // No placement, balance debit, or placement status writeback. The normal monitoring queues take over.
  await tx.order.update({
    where: { id: order.id },
    data: {
      ...clearObservation,
      supplierOrderId,
      placedAt: order.placedAt ?? now,
      taskStatus: next,
      fulfillment: 'SUPPLIER',
      decisionReasons: [],
      status: known ? 'DELIVERING' : 'CONFIRMED',
      placementUncertain: false,
      retryAt: null,
      failReason: null,
      errorMessage: null,
      lockedAt: null,
      lockedBy: null,
      claimToken: null,
      basStep: null,
      basStepAt: null,
      statusMonitorDone: false,
      nextStatusCheckAt: now,
      nextTtnCheckAt: now,
      ttnWaitFrom: known ? null : now,
      ttnDeadline: known ? null : new Date(now.getTime() + supplier.ttnWaitHours * 3600000),
      manualTaskChange: {
        action: 'LINK',
        supplierOrderId,
        supplierId,
        userId,
        at: now.toISOString(),
        from: order.taskStatus,
        to: next
      }
    }
  });
}
