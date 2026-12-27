import { env } from '@/config/env';
import { decrypt, encrypt, randomToken, safeEqual } from '@/lib/crypto';
import { hashPassword, hashSecret, verifyHash } from '@/lib/hash';
import { prisma } from '@/lib/prisma';
import { generateSecret, otpauthUrl, verifyTotp } from '@/lib/totp';
import { HttpError } from '@/shared/errors/http-error';
import { normalizeIp } from '@/shared/utils/ip';
import type { UserAuth } from '@/shared/types/express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import type { ChangePasswordDto, LoginDto, RegisterDto } from './auth.schema';
import { signAccessToken, signChallengeToken, verifyChallengeToken } from './tokens';

// Хэш-заглушка, чтобы время ответа не выдавало, существует ли пользователь
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', env.BCRYPT_ROUNDS);

type ClientInfo = { ip: string; userAgent?: string };

export const publicUserSelect = {
  id: true,
  email: true,
  username: true,
  role: true,
  isBanned: true,
  twoFactorEnabled: true,
  lastLoginAt: true,
  createdAt: true,
  updatedAt: true
} as const;

// ---------------------------------------------------------------------------
// Регистрация
// ---------------------------------------------------------------------------

// Любое фиксированное число: сериализует создание пользователей (два запроса не создадут двух «первых» админов)
const USERS_LOCK = 7_231_001;

/**
 * Регистрация. Пользователей создаёт только ADMIN.
 * Первого администратора (пустая таблица users) через HTTP можно создать только
 * с заголовком X-Bootstrap-Token = BOOTSTRAP_TOKEN; иначе - консолью: npm run user:create-admin.
 */
export async function register(dto: RegisterDto, actor?: UserAuth, bootstrapToken?: string) {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${USERS_LOCK})`;
    const isBootstrap = (await tx.user.count()) === 0;

    if (isBootstrap) {
      if (!env.BOOTSTRAP_TOKEN || !bootstrapToken || !safeEqual(bootstrapToken, env.BOOTSTRAP_TOKEN)) {
        throw HttpError.forbidden(
          'Первый администратор создаётся консолью (npm run user:create-admin) или с заголовком X-Bootstrap-Token'
        );
      }
    } else if (actor?.role !== 'ADMIN') {
      throw HttpError.forbidden('Только администратор может создавать пользователей');
    }

    return createUserTx(tx, { ...dto, role: isBootstrap ? 'ADMIN' : (dto.role ?? 'OPERATOR') });
  });
}

/** Создание пользователя (под блокировкой USERS_LOCK) - для HTTP и консоли */
async function createUserTx(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  data: { email: string; username: string; password: string; role: 'ADMIN' | 'OPERATOR' }
) {
  const exists = await tx.user.findFirst({
    where: { OR: [{ email: data.email }, { username: data.username }] },
    select: { id: true }
  });
  if (exists) throw HttpError.conflict('Пользователь с таким email или логином уже существует');
  return tx.user.create({
    data: { email: data.email, username: data.username, password: await hashPassword(data.password), role: data.role },
    select: publicUserSelect
  });
}

/** Консоль: создать администратора (npm run user:create-admin) */
export async function createAdmin(data: { email: string; username: string; password: string }) {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${USERS_LOCK})`;
    return createUserTx(tx, { ...data, role: 'ADMIN' });
  });
}

/**
 * Проверка TOTP с защитой от повтора: код принимается, только если его шаг больше последнего принятого.
 * Счётчик записываем атомарно - два параллельных запроса с одним кодом не пройдут оба.
 */
async function consumeTotp(user: { id: number; twoFactorLastCounter: number | null }, secret: string, code: string) {
  const counter = verifyTotp(secret, code);
  if (counter === null) return false;
  if (user.twoFactorLastCounter !== null && counter <= user.twoFactorLastCounter) return false;
  const { count } = await prisma.user.updateMany({
    where: { id: user.id, OR: [{ twoFactorLastCounter: null }, { twoFactorLastCounter: { lt: counter } }] },
    data: { twoFactorLastCounter: counter }
  });
  return count === 1;
}

// ---------------------------------------------------------------------------
// Вход
// ---------------------------------------------------------------------------

async function assertNotThrottled(ip: string, userId?: number) {
  const since = new Date(Date.now() - env.LOGIN_FAIL_WINDOW_MIN * 60_000);
  const [byIp, byUserIp, byUser] = await Promise.all([
    prisma.authLog.count({ where: { ip, success: false, createdAt: { gte: since } } }),
    userId
      ? prisma.authLog.count({ where: { userId, ip, success: false, createdAt: { gte: since } } })
      : Promise.resolve(0),
    userId
      ? prisma.authLog.count({ where: { userId, success: false, createdAt: { gte: since } } })
      : Promise.resolve(0)
  ]);
  // По паре пользователь + IP - LOGIN_MAX_FAILS: перебор с одного IP не блокирует вход владельцу с другого.
  // Общий порог по пользователю выше (×4) - против распределённого перебора.
  // По IP допускаем больше - за одним NAT может сидеть несколько операторов.
  if (byIp >= env.LOGIN_MAX_FAILS * 3 || byUserIp >= env.LOGIN_MAX_FAILS || byUser >= env.LOGIN_MAX_FAILS * 4) {
    throw HttpError.tooManyRequests(
      `Слишком много неудачных попыток. Повторите через ${env.LOGIN_FAIL_WINDOW_MIN} мин.`
    );
  }
}

async function logAttempt(userId: number | null, success: boolean, client: ClientInfo) {
  await prisma.authLog.create({
    data: {
      userId,
      success,
      ip: normalizeIp(client.ip),
      userAgent: client.userAgent?.slice(0, 500)
    }
  });
}

export async function login(dto: LoginDto, client: ClientInfo) {
  const ip = normalizeIp(client.ip);
  const login = dto.login.toLowerCase();
  const user = await prisma.user.findFirst({
    where: {
      OR: [{ email: login }, { username: { equals: dto.login, mode: 'insensitive' } }]
    }
  });

  await assertNotThrottled(ip, user?.id);

  const ok = await verifyHash(dto.password, user?.password ?? DUMMY_HASH);
  if (!user || !ok) {
    await logAttempt(user?.id ?? null, false, client);
    throw HttpError.unauthorized('Неверный логин или пароль');
  }
  if (user.isBanned) {
    await logAttempt(user.id, false, client);
    throw HttpError.forbidden('Пользователь заблокирован');
  }

  if (user.twoFactorEnabled) {
    // Пароль верный, но вход не завершён - успех пишем после 2FA
    return { twoFactorRequired: true as const, challengeToken: signChallengeToken(user.id) };
  }

  await logAttempt(user.id, true, client);
  return { twoFactorRequired: false as const, ...(await issueSession(user, client)) };
}

export async function verifyTwoFactorLogin(challengeToken: string, code: string, client: ClientInfo) {
  const userId = verifyChallengeToken(challengeToken);
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.isBanned || !user.twoFactorEnabled || !user.twoFactorSecret) {
    throw HttpError.unauthorized('2FA недоступна для пользователя');
  }

  await assertNotThrottled(normalizeIp(client.ip), user.id);

  if (!(await consumeTotp(user, decrypt(user.twoFactorSecret), code))) {
    await logAttempt(user.id, false, client);
    throw HttpError.unauthorized('Неверный или уже использованный код 2FA');
  }

  await logAttempt(user.id, true, client);
  return issueSession(user, client);
}

// ---------------------------------------------------------------------------
// Сессии / refresh-токены
// ---------------------------------------------------------------------------

async function issueSession(
  user: { id: number; username: string; role: 'ADMIN' | 'OPERATOR' },
  client: ClientInfo,
  familyId: string = crypto.randomUUID()
) {
  // Токен = <selector>.<secret>: selector для поиска, secret хранится как bcrypt-хэш
  const selector = randomToken(12);
  const secret = randomToken(32);
  const refreshToken = `${selector}.${secret}`;
  const refreshExpiresAt = new Date(Date.now() + env.JWT_REFRESH_TTL_DAYS * 86_400_000);

  const record = await prisma.refreshToken.create({
    data: {
      userId: user.id,
      selector,
      tokenHash: await hashSecret(secret),
      familyId,
      expiresAt: refreshExpiresAt,
      ip: normalizeIp(client.ip),
      userAgent: client.userAgent?.slice(0, 500)
    }
  });

  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });

  return {
    accessToken: signAccessToken(user),
    refreshToken,
    refreshExpiresAt,
    refreshTokenId: record.id,
    user: await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: publicUserSelect })
  };
}

/** Ответ на одновременный refresh одной и той же cookie (cookie при этом не стираем) */
export const REFRESH_RACE_MESSAGE = 'Refresh token already used';

/** Находит refresh-токен по selector и проверяет secret через bcrypt */
async function findRefreshToken(rawToken: string) {
  const [selector, secret, extra] = rawToken.split('.');
  if (!selector || !secret || extra !== undefined) return null;
  const stored = await prisma.refreshToken.findUnique({
    where: { selector },
    include: { user: true }
  });
  if (!stored || !(await verifyHash(secret, stored.tokenHash))) return null;
  return stored;
}

/** Преемник не использован → отозвать его и выдать новую сессию той же цепочки; иначе null */
async function recoverLostRotation(
  nextId: number,
  user: Parameters<typeof issueSession>[0],
  familyId: string,
  client: ClientInfo
) {
  const next = await prisma.refreshToken.findUnique({ where: { id: nextId } });
  if (!next || next.revokedAt || next.expiresAt.getTime() <= Date.now()) return null;
  // Атомарно: из двух одновременных повторов выиграет один, второй получит повтор по цепочке ниже
  const { count } = await prisma.refreshToken.updateMany({
    where: { id: next.id, revokedAt: null },
    data: { revokedAt: new Date() }
  });
  if (count === 0) return null;
  const session = await issueSession(user, client, familyId);
  await prisma.refreshToken.update({ where: { id: next.id }, data: { replacedBy: session.refreshTokenId } });
  return session;
}

/**
 * Ротация refresh-токена. Пришёл уже заменённый токен, преемник которого не использован -
 * восстанавливаем (ответ потерялся). Преемник уже использован - считаем токен украденным и гасим цепочку.
 */
export async function refresh(rawToken: string, client: ClientInfo) {
  const stored = await findRefreshToken(rawToken);

  if (!stored) throw HttpError.unauthorized('Invalid refresh token');

  if (stored.revokedAt) {
    // Токен уже заменён, а его преемник ни разу не предъявлялся: клиент не получил ответ
    // (две вкладки одновременно, обрыв сети, сон ноутбука во время запроса) и остался со старой cookie.
    // Это не кража: гасить всю цепочку (и выкидывать все вкладки) нельзя. Выдаём новую пару,
    // а неиспользованного преемника отзываем. Если преемник уже использован - это повтор, гасим цепочку.
    if (stored.replacedBy && stored.expiresAt.getTime() > Date.now() && !stored.user.isBanned) {
      const recovered = await recoverLostRotation(stored.replacedBy, stored.user, stored.familyId, client);
      if (recovered) return recovered;
    }
    await prisma.refreshToken.updateMany({
      where: { familyId: stored.familyId, revokedAt: null },
      data: { revokedAt: new Date() }
    });
    throw HttpError.unauthorized('Refresh token reuse detected, session revoked');
  }

  if (stored.expiresAt.getTime() <= Date.now()) {
    throw HttpError.unauthorized('Refresh token expired');
  }
  if (stored.user.isBanned) {
    throw HttpError.forbidden('Пользователь заблокирован');
  }

  // Атомарно помечаем текущий токен как использованный (защита от гонки двух refresh)
  const { count } = await prisma.refreshToken.updateMany({
    where: { id: stored.id, revokedAt: null },
    data: { revokedAt: new Date() }
  });
  if (count === 0) throw HttpError.unauthorized(REFRESH_RACE_MESSAGE);

  const session = await issueSession(stored.user, client, stored.familyId);
  await prisma.refreshToken.update({
    where: { id: stored.id },
    data: { replacedBy: session.refreshTokenId }
  });
  return session;
}

export async function logout(rawToken: string | undefined) {
  if (!rawToken) return;
  const stored = await findRefreshToken(rawToken);
  if (!stored) return;
  await prisma.refreshToken.updateMany({
    where: { familyId: stored.familyId, revokedAt: null },
    data: { revokedAt: new Date() }
  });
}

export async function logoutAll(userId: number) {
  await prisma.refreshToken.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() }
  });
}

export async function listSessions(userId: number) {
  return prisma.refreshToken.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true, familyId: true, ip: true, userAgent: true, createdAt: true, expiresAt: true },
    orderBy: { createdAt: 'desc' }
  });
}

export async function me(userId: number) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: publicUserSelect });
  if (!user) throw HttpError.unauthorized('User not found');
  return user;
}

export async function changePassword(userId: number, dto: ChangePasswordDto) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (!(await verifyHash(dto.currentPassword, user.password))) {
    throw HttpError.badRequest('Текущий пароль неверный');
  }
  await prisma.user.update({
    where: { id: userId },
    data: { password: await hashPassword(dto.newPassword) }
  });
  await logoutAll(userId);
}

// ---------------------------------------------------------------------------
// 2FA
// ---------------------------------------------------------------------------

/** Шаг 1: генерируем секрет (пока не включён - ждём подтверждения кодом) */
export async function setupTwoFactor(userId: number) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.twoFactorEnabled) throw HttpError.conflict('2FA уже включена');

  const secret = generateSecret();
  await prisma.user.update({
    where: { id: userId },
    data: { twoFactorSecret: encrypt(secret), twoFactorLastCounter: null }
  });
  return { secret, otpauthUrl: otpauthUrl(secret, user.email, env.JWT_ISSUER === 'auto-order' ? 'Autopilote Order' : env.JWT_ISSUER) };
}

/** Шаг 2: пользователь вводит код из приложения - включаем 2FA */
export async function enableTwoFactor(userId: number, code: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.twoFactorEnabled) throw HttpError.conflict('2FA уже включена');
  if (!user.twoFactorSecret) throw HttpError.badRequest('Сначала вызовите /auth/2fa/setup');
  if (!(await consumeTotp(user, decrypt(user.twoFactorSecret), code))) {
    throw HttpError.badRequest('Неверный код');
  }
  await prisma.user.update({ where: { id: userId }, data: { twoFactorEnabled: true } });
  // Остальные сессии завершаем - теперь вход только с 2FA
  await logoutAll(userId);
}

export async function disableTwoFactor(userId: number, password: string, code: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (!user.twoFactorEnabled || !user.twoFactorSecret) throw HttpError.badRequest('2FA не включена');
  if (!(await verifyHash(password, user.password))) throw HttpError.badRequest('Неверный пароль');
  if (!(await consumeTotp(user, decrypt(user.twoFactorSecret), code))) throw HttpError.badRequest('Неверный код');
  await prisma.user.update({
    where: { id: userId },
    data: { twoFactorEnabled: false, twoFactorSecret: null, twoFactorLastCounter: null }
  });
  // Н11: снятие 2FA - завершаем все сессии
  await logoutAll(userId);
}

/** Чистка просроченных refresh-токенов (вызывается из watchdog) */
export async function purgeExpiredTokens() {
  const { count } = await prisma.refreshToken.deleteMany({
    where: { expiresAt: { lt: new Date(Date.now() - 7 * 86_400_000) } }
  });
  return count;
}
