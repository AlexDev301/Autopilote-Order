import { env } from '@/config/env';
import { prisma } from '@/lib/prisma';

const PROVIDER = 'salesdrive';
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export class CrmRateLimitError extends Error {
  constructor(
    public readonly window: 'minute' | 'hour' | 'day',
    public readonly retryAt: Date
  ) {
    super(`SalesDrive rate limit (${window}) reached, retry after ${retryAt.toISOString()}`);
    this.name = 'CrmRateLimitError';
  }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/**
 * Лимитер на основе журнала запросов в БД (переживает перезапуск сервиса).
 * Минутный лимит - ждём слот (не дольше минуты), часовой/суточный - бросаем ошибку.
 */
export async function acquireSlot(endpoint: string, opts: { manual?: boolean; noWait?: boolean } = {}): Promise<number> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const now = Date.now();
    const [perMin, perHour, perDay] = await Promise.all([
      count(now - MIN),
      count(now - HOUR),
      count(now - DAY)
    ]);

    if (perDay >= env.SALESDRIVE_LIMIT_PER_DAY) {
      throw new CrmRateLimitError('day', await retryAt(now - DAY, DAY));
    }
    // Ручные запуски не могут занять последние SALESDRIVE_MANUAL_RESERVE запросов суток - они для автоматики
    if (opts.manual && perDay >= env.SALESDRIVE_LIMIT_PER_DAY - env.SALESDRIVE_MANUAL_RESERVE) {
      throw new CrmRateLimitError('day', await retryAt(now - DAY, DAY));
    }
    if (perHour >= env.SALESDRIVE_LIMIT_PER_HOUR) {
      throw new CrmRateLimitError('hour', await retryAt(now - HOUR, HOUR));
    }
    if (perMin >= env.SALESDRIVE_LIMIT_PER_MIN) {
      const at = await retryAt(now - MIN, MIN);
      if (opts.noWait) throw new CrmRateLimitError('minute', at);
      await sleep(Math.min(Math.max(at.getTime() - Date.now(), 250), MIN));
      continue;
    }

    const row = await prisma.crmRequestLog.create({ data: { provider: PROVIDER, endpoint } });
    return row.id;
  }
  throw new CrmRateLimitError('minute', new Date(Date.now() + MIN));
}

export async function completeSlot(id: number, statusCode: number | null, durationMs: number) {
  await prisma.crmRequestLog
    .update({ where: { id }, data: { statusCode, durationMs } })
    .catch(() => undefined);
}

export async function usage() {
  const now = Date.now();
  const [minute, hour, day] = await Promise.all([count(now - MIN), count(now - HOUR), count(now - DAY)]);
  return {
    minute: { used: minute, limit: env.SALESDRIVE_LIMIT_PER_MIN },
    hour: { used: hour, limit: env.SALESDRIVE_LIMIT_PER_HOUR },
    day: { used: day, limit: env.SALESDRIVE_LIMIT_PER_DAY }
  };
}

/** Журнал старше 2 суток не нужен */
export async function purgeOld() {
  const { count } = await prisma.crmRequestLog.deleteMany({
    where: { createdAt: { lt: new Date(Date.now() - 2 * DAY) } }
  });
  return count;
}

function count(sinceMs: number) {
  return prisma.crmRequestLog.count({
    where: { provider: PROVIDER, createdAt: { gte: new Date(sinceMs) } }
  });
}

async function retryAt(sinceMs: number, windowMs: number) {
  const oldest = await prisma.crmRequestLog.findFirst({
    where: { provider: PROVIDER, createdAt: { gte: new Date(sinceMs) } },
    orderBy: { createdAt: 'asc' },
    select: { createdAt: true }
  });
  return new Date((oldest?.createdAt.getTime() ?? Date.now()) + windowMs + 1000);
}
