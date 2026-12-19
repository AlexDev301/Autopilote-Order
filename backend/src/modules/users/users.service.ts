import { prisma } from '@/lib/prisma';
import { publicUserSelect, logoutAll } from '@/modules/auth/auth.service';
import { invalidateUserCache } from '@/shared/middlewares/authenticate';
import { HttpError } from '@/shared/errors/http-error';
import type { ListUsersQuery, UpdateUserDto } from './users.schema';

export async function list(query: ListUsersQuery) {
  return prisma.user.findMany({
    where: query.search
      ? {
          OR: [
            { email: { contains: query.search, mode: 'insensitive' } },
            { username: { contains: query.search, mode: 'insensitive' } }
          ]
        }
      : undefined,
    select: publicUserSelect,
    orderBy: { createdAt: 'desc' }
  });
}

export async function update(actorId: number, id: number, dto: UpdateUserDto) {
  const user = await prisma.user.findUnique({ where: { id } });
  if (!user) throw HttpError.notFound('User not found');
  if (id === actorId && (dto.isBanned || dto.role === 'OPERATOR')) {
    throw HttpError.badRequest('Нельзя заблокировать себя или снять с себя права администратора');
  }
  const updated = await prisma.user.update({ where: { id }, data: dto, select: publicUserSelect });
  // Бан или смена роли - завершаем все сессии (новый access-токен получит уже актуальную роль)
  if (dto.isBanned || (dto.role && dto.role !== user.role)) await logoutAll(id);
  invalidateUserCache(id);
  return updated;
}
