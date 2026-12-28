import { notificationKinds } from './notification-kinds';
import { env } from '@/config/env';
import { randomToken, sha256 } from '@/lib/crypto';
import { hashPassword } from '@/lib/hash';
import { prisma } from '@/lib/prisma';
import type { TicketSeverity } from '@/generated/prisma/enums';
import { HttpError } from '@/shared/errors/http-error';

const CODE_TTL_MS = 10 * 60_000;

/** Одноразовый код привязки (показывается пользователю панели, вводится в бот /start <код>) */
export async function createLinkCode(userId: number) {
  // Старые неиспользованные коды пользователя гасим
  await prisma.telegramLinkCode.deleteMany({ where: { userId, usedAt: null } });
  const code = randomToken(12).replace(/[-_]/g, 'x');
  const expiresAt = new Date(Date.now() + CODE_TTL_MS);
  await prisma.telegramLinkCode.create({ data: { codeHash: sha256(code), userId, expiresAt } });
  return { code, expiresAt };
}

export class LinkError extends Error {}

/** Привязывает Telegram-аккаунт по коду. Возвращает пользователя. */
export async function consumeCode(code: string, from: { id: number; username?: string }, chatId: number) {
  const record = await prisma.telegramLinkCode.findUnique({
    where: { codeHash: sha256(code.trim()) },
    include: { user: { select: { id: true, username: true, role: true, isBanned: true } } }
  });
  if (!record || record.usedAt || record.expiresAt.getTime() < Date.now()) {
    throw new LinkError('Код недействителен или истёк. Получите новый в панели.');
  }
  if (record.user.isBanned) throw new LinkError('Пользователь заблокирован.');

  const telegramUserId = BigInt(from.id);
  const taken = await prisma.telegramLink.findUnique({ where: { telegramUserId } });
  if (taken && taken.userId !== record.userId) {
    throw new LinkError('Этот Telegram уже привязан к другому пользователю. Сначала отвяжите его.');
  }

  await prisma.$transaction(async tx => {
    // Код одноразовый: помечаем атомарно - два одновременных /start с одним кодом не пройдут оба
    const { count } = await tx.telegramLinkCode.updateMany({ where: { id: record.id, usedAt: null }, data: { usedAt: new Date() } });
    if (!count) throw new LinkError('Код недействителен или истёк. Получите новый в панели.');
    await tx.telegramLink.upsert({
      where: { userId: record.userId },
      create: { userId: record.userId, telegramUserId, chatId: BigInt(chatId), username: from.username },
      update: { telegramUserId, chatId: BigInt(chatId), username: from.username }
    });
  });
  return record.user;
}

export async function findByTelegramId(telegramUserId: number) {
  return prisma.telegramLink.findUnique({
    where: { telegramUserId: BigInt(telegramUserId) },
    include: { user: { select: { id: true, username: true, role: true, isBanned: true } } }
  });
}

export async function updateSettings(linkId: number, data: { notify?: boolean; minSeverity?: TicketSeverity; mutedKinds?: string[] }) {
  return prisma.telegramLink.update({ where: { id: linkId }, data });
}

export async function touch(linkId: number) {
  await prisma.telegramLink.update({ where: { id: linkId }, data: { lastSeenAt: new Date() } }).catch(() => undefined);
}

function present(l: Awaited<ReturnType<typeof prisma.telegramLink.findFirstOrThrow>> & { user?: { username: string } }) {
  return { ...l, mutedKinds: l.mutedKinds.filter(k => Object.hasOwn(notificationKinds, k)), telegramUserId: l.telegramUserId.toString(), chatId: l.chatId.toString() };
}

export async function list() {
  const rows = await prisma.telegramLink.findMany({
    include: { user: { select: { username: true } } },
    orderBy: { id: 'asc' }
  });
  return rows.map(present);
}

export async function getForUser(userId: number) {
  const l = await prisma.telegramLink.findUnique({ where: { userId } });
  return l ? { ...present(l), notificationKinds } : null;
}

export async function unlink(id: number) {
  const l = await prisma.telegramLink.findUnique({ where: { id } });
  if (!l) throw HttpError.notFound('Link not found');
  await prisma.telegramLink.delete({ where: { id } });
}

export async function unlinkUser(userId: number) {
  await prisma.telegramLink.deleteMany({ where: { userId } });
}

export function isBootstrapAdmin(telegramUserId: number) {
  return env.TELEGRAM_ADMIN_IDS.includes(telegramUserId);
}

/**
 * Стартовый админ: Telegram ID из TELEGRAM_ADMIN_IDS пишет /start -
 * создаём (или находим) пользователя tg_<id> с ролью ADMIN и привязываем Telegram.
 * Пароль случайный: в панель такой пользователь не входит, пока админ не задаст пароль.
 */
export async function bootstrapAdmin(from: { id: number; username?: string; first_name?: string }, chatId: number) {
  const username = `tg_${from.id}`;
  let user = await prisma.user.findUnique({ where: { username } });
  if (!user) {
    user = await prisma.user.create({
      data: {
        username,
        email: `${username}@telegram.local`,
        password: await hashPassword(randomToken(24)),
        role: 'ADMIN'
      }
    });
  } else if (user.role !== 'ADMIN' || user.isBanned) {
    // Решение администратора (бан/понижение) из .env не отменяем
    throw new LinkError('Пользователь заблокирован или понижен администратором');
  }
  await prisma.telegramLink.upsert({
    where: { userId: user.id },
    create: { userId: user.id, telegramUserId: BigInt(from.id), chatId: BigInt(chatId), username: from.username },
    update: { telegramUserId: BigInt(from.id), chatId: BigInt(chatId), username: from.username }
  });
  return user;
}
