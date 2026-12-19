import { prisma } from '@/lib/prisma';
import { HttpError } from '@/shared/errors/http-error';
import {
  CreateDeliveryMethodDto,
  ListDeliveryMethodQuery,
  UpdateDeliveryMethodDto
} from './delivery-method.schema';

export async function list(query: ListDeliveryMethodQuery) {
  return prisma.deliveryMethod.findMany({
    where: {
      isActive: query.isActive,
      ...(query.search && {
        name: { contains: query.search, mode: 'insensitive' }
      })
    },
    orderBy: { createdAt: 'desc' }
  });
}
export async function getById(id: number) {
  const delivery = await prisma.deliveryMethod.findUnique({ where: { id } });

  if (!delivery) {
    throw HttpError.notFound('Delivery method not found');
  }

  return delivery;
}
export async function getByCrmId(id: number) {
  const delivery = await prisma.deliveryMethod.findUnique({
    where: { crmId: id }
  });

  if (!delivery) {
    throw HttpError.notFound('Delivery method not found');
  }

  return delivery;
}
export async function create(dto: CreateDeliveryMethodDto) {
  // getByCrmId бросает 404, если не найдено, поэтому проверяем напрямую
  const delivery = await prisma.deliveryMethod.findUnique({
    where: { crmId: dto.crmId }
  });

  if (delivery) {
    throw HttpError.conflict('Delivery method with this CRM id already exist');
  }
  return prisma.deliveryMethod.create({ data: dto });
}
export async function update(id: number, dto: UpdateDeliveryMethodDto) {
  await getById(id);

  return prisma.deliveryMethod.update({
    where: { id },
    data: dto
  });
}
export async function remove(id: number) {
  await getById(id);

  const ordersCount = await prisma.order.count({
    where: { deliveryMethodId: id }
  });
  if (ordersCount > 0) {
    throw HttpError.conflict(
      'Deliver method is used in orders. Deactivate it instead of deleting.'
    );
  }

  await prisma.deliveryMethod.delete({ where: { id } });
}
