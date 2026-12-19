import { prisma } from '@/lib/prisma';
import { HttpError } from '@/shared/errors/http-error';
import type {
  CreateProductDto,
  ListProductsQuery,
  UpdateProductDto
} from './products.schema';

export async function list(query: ListProductsQuery) {
  return prisma.product.findMany({
    where: {
      isActive: query.isActive,
      ...(query.search && {
        OR: [
          { name: { contains: query.search, mode: 'insensitive' } },
          { article: { contains: query.search, mode: 'insensitive' } },
          { model: { contains: query.search, mode: 'insensitive' } }
        ]
      })
    },
    orderBy: { createdAt: 'desc' }
  });
}
export async function getById(id: number) {
  const product = await prisma.product.findUnique({
    where: { id }
  });
  if (!product) {
    throw HttpError.notFound('Product not found');
  }
  return product;
}
export async function create(dto: CreateProductDto) {
  return prisma.product.create({ data: dto });
}
export async function update(id: number, dto: UpdateProductDto) {
  await getById(id);
  return prisma.product.update({ where: { id }, data: dto });
}
export async function remove(id: number) {
  await getById(id);
  return prisma.product.delete({ where: { id } });
}
