import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import type { Order, Supplier, Prisma } from '@/generated/prisma/client';
import { HttpError } from '@/shared/errors/http-error';
import { statusIndex } from '@/modules/crm/order-status';

export const replacementFields = {
  ttnReplacementMode: z.enum(['MANUAL', 'AUTO', 'UNTIL_STATUS']).optional(),
  ttnStopKeys: z
    .array(z.string().trim().min(1).max(200))
    .max(200)
    .transform((v) => [...new Set(v)])
    .optional(),
  ttnStopCrmIds: z
    .array(z.int().positive().max(2147483647))
    .max(200)
    .transform((v) => [...new Set(v)])
    .optional()
};

type Policy = Pick<Supplier, 'ttnReplacementMode' | 'ttnStopKeys' | 'ttnStopCrmIds'>;
export const policySelect = { ttnReplacementMode: true, ttnStopKeys: true, ttnStopCrmIds: true } as const;
async function validKeys(db: Prisma.TransactionClient, supplierId: number, keys: string[]) {
  return !keys.length || (await db.supplierStatus.count({ where: { supplierId, key: { in: keys } } })) === keys.length;
}
export async function validateReplacement(id: number, dto: Partial<Policy>) {
  if (dto.ttnReplacementMode === undefined && dto.ttnStopKeys === undefined && dto.ttnStopCrmIds === undefined) return;
  if (!dto.ttnReplacementMode) throw HttpError.badRequest('Укажите режим замены ТТН.');
  const keys = dto.ttnStopKeys ?? [],
    ids = dto.ttnStopCrmIds ?? [];
  if (dto.ttnReplacementMode === 'UNTIL_STATUS' && !keys.length && !ids.length)
    throw HttpError.badRequest('Выберите хотя бы один статус для остановки автозамены.');
  if (!(await validKeys(prisma, id, keys))) throw HttpError.badRequest('Выберите статусы этого поставщика.');
  if (ids.length) {
    const { names } = await statusIndex();
    if (ids.some((v) => !names.has(v))) throw HttpError.badRequest('Проверьте статусы в справочнике SalesDrive.');
  }
  dto.ttnStopKeys = keys;
  dto.ttnStopCrmIds = ids;
}

export async function stopReason(
  db: Prisma.TransactionClient,
  o: Order & { supplier: Policy | null },
  freshStatus: boolean | 'scheduled',
  crm?: { statusId: number | null }
) {
  const s = o.supplier;
  if (!s || s.ttnReplacementMode === 'MANUAL') return 'У поставщика включено ручное подтверждение.';
  if (!o.deliveryNumber) return 'Для задания без исходного номера требуется подтверждение.';
  if (s.ttnReplacementMode === 'AUTO') return null;
  const keys = s.ttnStopKeys,
    ids = s.ttnStopCrmIds;
  if (
    s.ttnReplacementMode !== 'UNTIL_STATUS' ||
    (!keys.length && !ids.length) ||
    !(await validKeys(db, o.supplierId!, keys))
  )
    return 'Проверьте настройки статусов для замены ТТН.';
  for (const key of keys) {
    if (o.supplierStatusCode === key || o.ttnSeenStatuses.includes('s:' + key))
      return 'Заказ достиг статуса поставщика «' + (o.supplierStatusCode === key ? o.supplierStatus || key : key) + '».';
  }
  for (const id of ids) {
    if (o.crmStatusId === id || o.ttnSeenStatuses.includes('c:' + id) || crm?.statusId === id)
      return 'Заявка достигла выбранного статуса SalesDrive (ID ' + id + ').';
  }
  if (keys.length && freshStatus !== 'scheduled' && (!freshStatus || !o.supplierStatusCode || o.supplierStatusCheckError))
    return 'Нет актуального статуса поставщика.';
  if (ids.length && crm && !crm.statusId) return 'SalesDrive не вернул текущий статус.';
  return null;
}
