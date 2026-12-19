import { prisma } from '@/lib/prisma';
import { HttpError } from '@/shared/errors/http-error';
import {
  CreatePaymentMethodDto,
  ListPaymentMethodsQuery,
  UpdatePaymentMethodDto
} from './payment-methods.schema';

export async function list(query: ListPaymentMethodsQuery) {
  return prisma.paymentMethod.findMany({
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
  const payment = await prisma.paymentMethod.findUnique({ where: { id } });
  if (!payment) {
    throw HttpError.notFound('Payment method not found');
  }
  return payment;
}
export async function getByCrmId(id: number) {
  const payment = await prisma.paymentMethod.findUnique({
    where: { crmId: id }
  });

  if (!payment) {
    throw HttpError.notFound('Payment method not found');
  }

  return payment;
}
export async function create(dto: CreatePaymentMethodDto) {
  const exists = await prisma.paymentMethod.findUnique({
    where: { crmId: dto.crmId }
  });

  if (exists) {
    throw HttpError.conflict('Payment method with this CRM id already exists');
  }

  return prisma.paymentMethod.create({ data: dto });
}
export async function update(id: number, dto: UpdatePaymentMethodDto) {
  await getById(id);
  return prisma.paymentMethod.update({ where: { id }, data: dto });
}
export async function remove(id: number) {
  await getById(id);

  const ordersCount = await prisma.order.count({
    where: { paymentMethodId: id }
  });
  if (ordersCount > 0) {
    throw HttpError.conflict(
      'Payment method is used in orders. Deactivate it instead of deleting.'
    );
  }

  await prisma.paymentMethod.delete({ where: { id } });
}
