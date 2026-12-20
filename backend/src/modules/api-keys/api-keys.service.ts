import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { randomToken, safeEqual, sha256 } from '@/lib/crypto';
import { hashSecret, isBcryptHash, verifyHash } from '@/lib/hash';
import { HttpError } from '@/shared/errors/http-error';
import type { ApiKeyAuth } from '@/shared/types/express';
import { ipAllowed, normalizeIp } from '@/shared/utils/ip';
import crypto from 'node:crypto';
import { BAS_DEFAULT_SCOPES } from './api-key.scopes';
import type { CreateApiKeyDto, ListApiKeysQuery, UpdateApiKeyDto } from './api-keys.schema';

// Формат ключа: ao_<8 hex>_<43 base64url>  (prefix - первые две части)
const KEY_RE = /^(ao_[0-9a-f]{8})_[A-Za-z0-9_-]{43}$/;

// Поля, которые безопасно отдавать наружу (без хэша)
const publicSelect = {
  id: true,
  name: true,
  description: true,
  prefix: true,
  scopes: true,
  allowedIps: true,
  rateLimitPerMinute: true,
  isActive: true,
  expiresAt: true,
  lastUsedAt: true,
  lastUsedIp: true,
  revokedAt: true,
  createdAt: true,
  updatedAt: true,
  createdBy: { select: { id: true, username: true } }
} as const;

async function generateKey() {
  const prefix = `ao_${crypto.randomBytes(4).toString('hex')}`;
  const key = `${prefix}_${randomToken(32)}`;
  return { key, prefix, keyHash: await hashSecret(key) };
}

function resolveExpiry(dto: { expiresAt?: Date | null; expiresInDays?: number }) {
  if (dto.expiresInDays) return new Date(Date.now() + dto.expiresInDays * 86_400_000);
  if (dto.expiresAt && dto.expiresAt.getTime() <= Date.now()) {
    throw HttpError.badRequest('Дата истечения должна быть в будущем');
  }
  return dto.expiresAt ?? null;
}

export async function list(query: ListApiKeysQuery) {
  return prisma.apiKey.findMany({
    where: {
      isActive: query.isActive,
      ...(!query.includeRevoked && { revokedAt: null })
    },
    select: publicSelect,
    orderBy: { createdAt: 'desc' }
  });
}

export async function getById(id: number) {
  const key = await prisma.apiKey.findUnique({ where: { id }, select: publicSelect });
  if (!key) throw HttpError.notFound('API key not found');
  return key;
}

/** Создаёт ключ. Полное значение ключа возвращается ОДИН раз. */
export async function create(dto: CreateApiKeyDto, createdById?: number, db: Prisma.TransactionClient = prisma) {
  const { key, prefix, keyHash } = await generateKey();
  const record = await db.apiKey.create({
    data: {
      name: dto.name,
      description: dto.description,
      scopes: dto.scopes ?? BAS_DEFAULT_SCOPES,
      allowedIps: dto.allowedIps,
      rateLimitPerMinute: dto.rateLimitPerMinute ?? null,
      expiresAt: resolveExpiry(dto),
      prefix,
      keyHash,
      createdById
    },
    select: publicSelect
  });
  return { ...record, key };
}

// Управляемые исполнители используют обычные ключи. Обе вкладки должны одинаково
// завершать сеансы, даже если администратор отключил ключ через «API-ключи».
async function endRunnerSessions(tx: Prisma.TransactionClient, id: number, revoked = false) {
  const reset = JSON.stringify({
    sessions: [], challenges: [], pending: null,
    ...(revoked && { secret: null, counter: null, passwordHash: '' })
  });
  await tx.$executeRaw`UPDATE app_settings SET value = value || ${reset}::jsonb, updated_at = CURRENT_TIMESTAMP
    WHERE key = ${'runner.auth.v1.' + id}`;
}

export async function update(id: number, dto: UpdateApiKeyDto) {
  const current = await getById(id);
  if (current.revokedAt) throw HttpError.conflict('Ключ отозван, изменить нельзя');
  const updated = await prisma.$transaction(async tx => {
    const result = await tx.apiKey.update({
      where: { id, revokedAt: null },
      data: {
        ...dto,
        ...(dto.expiresAt !== undefined && { expiresAt: resolveExpiry({ expiresAt: dto.expiresAt }) })
      },
      select: publicSelect
    });
    if (dto.isActive === false) await endRunnerSessions(tx, id);
    return result;
  });
  invalidateCache(id);
  return updated;
}

/** Перевыпуск: старое значение сразу перестаёт работать, настройки сохраняются */
export async function regenerate(id: number) {
  const current = await getById(id);
  if (current.revokedAt) throw HttpError.conflict('Ключ отозван, перевыпустить нельзя');
  const { key, prefix, keyHash } = await generateKey();
  const record = await prisma.$transaction(async tx => {
    const result = await tx.apiKey.update({
      where: { id, revokedAt: null },
      data: { prefix, keyHash, lastUsedAt: null, lastUsedIp: null },
      select: publicSelect
    });
    await endRunnerSessions(tx, id);
    return result;
  });
  invalidateCache(id);
  return { ...record, key };
}

/** Отзыв (мягкое удаление - запись остаётся для аудита) */
export async function revoke(id: number) {
  await getById(id);
  await prisma.$transaction(async tx => {
    await tx.apiKey.update({
      where: { id },
      data: { isActive: false, revokedAt: new Date() }
    });
    await endRunnerSessions(tx, id, true);
  });
  invalidateCache(id);
}

// ---------------------------------------------------------------------------
// Проверка ключа на входящем запросе
// ---------------------------------------------------------------------------

type CachedKey = {
  keyHash: string;
  id: number;
  name: string;
  prefix: string;
  scopes: string[];
  allowedIps: string[];
  rateLimitPerMinute: number | null;
  isActive: boolean;
  revokedAt: Date | null;
  expiresAt: Date | null;
  cachedAt: number;
};

// TODO(review): при нескольких инстансах сервиса вынести кэш ключей и счётчики лимитов в Redis
const CACHE_TTL_MS = 30_000;
// Кэш успешно проверенных ключей, чтобы не гонять bcrypt (~50-100 мс) на каждый запрос.
// Ключ кэша - SHA-256 от сырого ключа, живёт только в памяти процесса.
const cache = new Map<string, CachedKey>();
const usage = new Map<number, number[]>(); // id -> timestamps за последнюю минуту
const lastTouch = new Map<number, number>(); // id -> когда обновляли lastUsedAt

function invalidateCache(id: number) {
  for (const [hash, k] of cache) if (k.id === id) cache.delete(hash);
}

async function loadKey(rawKey: string, prefix: string): Promise<CachedKey | null> {
  const cacheKey = sha256(rawKey);
  const hit = cache.get(cacheKey);
  // Кэшируем дорогую сверку bcrypt. Права, блокировку и отзыв читаем при каждом запросе,
  // в том числе когда отзыв пришёл на другой экземпляр API.
  const rec = await prisma.apiKey.findUnique({
    where: { prefix },
    select: {
      keyHash: true,
      id: true,
      name: true,
      prefix: true,
      scopes: true,
      allowedIps: true,
      rateLimitPerMinute: true,
      isActive: true,
      revokedAt: true,
      expiresAt: true
    }
  });
  cache.delete(cacheKey);
  if (!rec) return null;

  const { keyHash, ...data } = rec;
  // Ключи, созданные до перехода на bcrypt, хранились как SHA-256
  if (hit && hit.keyHash === keyHash && Date.now() - hit.cachedAt < CACHE_TTL_MS) {
    const fresh = { ...rec, cachedAt: hit.cachedAt };
    cache.set(cacheKey, fresh);
    return fresh;
  }
  const valid = isBcryptHash(keyHash) ? await verifyHash(rawKey, keyHash) : safeEqual(sha256(rawKey), keyHash);
  if (!valid) return null;

  const entry = { ...data, keyHash, cachedAt: Date.now() };
  cache.set(cacheKey, entry);
  return entry;
}

export async function verifyApiKey(rawKey: string, ip: string): Promise<ApiKeyAuth> {
  const match = KEY_RE.exec(rawKey);
  if (!match) throw HttpError.unauthorized('Invalid API key');

  const key = await loadKey(rawKey, match[1]!);
  if (!key || key.revokedAt) throw HttpError.unauthorized('Invalid API key');
  if (!key.isActive) throw HttpError.unauthorized('API key is disabled');
  if (key.expiresAt && key.expiresAt.getTime() <= Date.now()) {
    throw HttpError.unauthorized('API key expired');
  }
  if (!ipAllowed(ip, key.allowedIps)) {
    throw HttpError.forbidden('IP address is not allowed for this API key');
  }

  if (key.rateLimitPerMinute) {
    const now = Date.now();
    const hits = (usage.get(key.id) ?? []).filter(t => now - t < 60_000);
    if (hits.length >= key.rateLimitPerMinute) {
      throw HttpError.tooManyRequests('API key rate limit exceeded');
    }
    hits.push(now);
    usage.set(key.id, hits);
  }

  // lastUsedAt пишем не чаще раза в минуту, чтобы не нагружать БД
  const touched = lastTouch.get(key.id) ?? 0;
  if (Date.now() - touched > 60_000) {
    lastTouch.set(key.id, Date.now());
    prisma.apiKey
      .update({
        where: { id: key.id },
        data: { lastUsedAt: new Date(), lastUsedIp: normalizeIp(ip) }
      })
      .catch(err => console.error('[api-keys] lastUsedAt update failed', err));
  }

  return {
    type: 'apiKey',
    apiKeyId: key.id,
    prefix: key.prefix,
    name: key.name,
    scopes: key.scopes
  };
}
