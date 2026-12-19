import { prisma } from '@/lib/prisma';
import { deleteObject, isS3Configured } from '@/lib/s3';
import * as settings from '@/modules/settings/settings.service';
import type { Prisma } from '@/generated/prisma/client';

/**
 * Ротация скриншотов BAS (Настройки → «Ротация скриншотов»).
 * Удаляются скриншоты заданий в выбранных статусах старше N дней (и скриншоты без задания),
 * кроме приложенных к тикетам и (по желанию) снятых при ошибке. Файл удаляется из S3 и из таблицы files.
 */

type Rotation = settings.SettingValue<'screenshotRotation'>;

const DAY = 86_400_000;
const BATCH = 200;
// За один запуск - не больше; остальное удалится в следующий час
const MAX_PER_RUN = 5000;

function whereFor(cfg: Rotation, now = Date.now()): Prisma.StoredFileWhereInput | null {
  const or: Prisma.StoredFileWhereInput[] = cfg.rules.map(r => ({
    order: { taskStatus: { in: [...r.statuses] } },
    createdAt: { lt: new Date(now - r.afterDays * DAY) }
  }));
  if (cfg.orphanDays) or.push({ orderId: null, createdAt: { lt: new Date(now - cfg.orphanDays * DAY) } });
  if (!or.length) return null;
  return {
    kind: 'SCREENSHOT',
    AND: [
      { OR: or },
      // «не ERROR» вместе с пустой отметкой (NOT phase = 'ERROR' в SQL отбросил бы и NULL)
      ...(cfg.keepErrorShots ? [{ OR: [{ phase: null }, { phase: { not: 'ERROR' } }] }] : [])
    ]
  };
}

/** Ключи из пачки, приложенные к тикетам (их не удаляем) */
async function ticketKeys(keys: string[]) {
  if (!keys.length) return new Set<string>();
  const rows = await prisma.ticketScreenshot.findMany({ where: { storageKey: { in: keys } }, select: { storageKey: true } });
  return new Set(rows.map(r => r.storageKey).filter((k): k is string => Boolean(k)));
}

/** Сколько сейчас скриншотов и сколько удалит ротация с этими настройками (без удаления) */
export async function preview(cfg?: Rotation) {
  const rotation = cfg ?? (await settings.get('screenshotRotation'));
  const total = await prisma.storedFile.aggregate({ where: { kind: 'SCREENSHOT' }, _count: true, _sum: { size: true } });
  const where = whereFor(rotation);
  let count = 0;
  let bytes = 0;
  let keptForTickets = 0;
  if (where) {
    const rows = await prisma.storedFile.findMany({ where, select: { key: true, size: true }, take: 50_000 });
    const keep = rotation.keepTicketShots ? await ticketKeys(rows.map(r => r.key)) : new Set<string>();
    for (const r of rows) {
      if (keep.has(r.key)) keptForTickets++;
      else {
        count++;
        bytes += r.size;
      }
    }
  }
  return {
    total: { count: total._count, bytes: total._sum.size ?? 0 },
    toDelete: { count, bytes },
    keptForTickets
  };
}

/** Удалить подходящие скриншоты. force - запустить, даже если ротация выключена (кнопка в панели) */
export async function run(opts: { force?: boolean } = {}) {
  const cfg = await settings.get('screenshotRotation');
  if (!cfg.enabled && !opts.force) return { deleted: 0, bytes: 0, failed: 0, skipped: 'disabled' as const };
  if (!isS3Configured()) return { deleted: 0, bytes: 0, failed: 0, skipped: 's3' as const };
  const where = whereFor(cfg);
  if (!where) return { deleted: 0, bytes: 0, failed: 0 };

  let deleted = 0;
  let bytes = 0;
  let failed = 0;
  // Файлы, которые не удалось удалить из S3 или нужны тикетам - не выбираем повторно в этом запуске
  const skipIds: number[] = [];
  while (deleted + failed < MAX_PER_RUN) {
    const rows = await prisma.storedFile.findMany({
      where: { ...where, ...(skipIds.length && { id: { notIn: skipIds } }) },
      select: { id: true, key: true, size: true },
      orderBy: { id: 'asc' },
      take: BATCH
    });
    if (!rows.length) break;
    const keep = cfg.keepTicketShots ? await ticketKeys(rows.map(r => r.key)) : new Set<string>();
    const done: number[] = [];
    for (const r of rows) {
      if (keep.has(r.key)) {
        skipIds.push(r.id);
        continue;
      }
      try {
        await deleteObject(r.key);
        done.push(r.id);
        bytes += r.size;
      } catch (err) {
        failed++;
        skipIds.push(r.id);
        console.error(`[screenshots] не удалось удалить ${r.key}:`, err instanceof Error ? err.message : err);
      }
    }
    if (done.length) await prisma.storedFile.deleteMany({ where: { id: { in: done } } });
    deleted += done.length;
  }
  if (deleted) console.log(`[screenshots] ротация: удалено ${deleted} (${Math.round(bytes / 1024)} КБ), ошибок ${failed}`);
  return { deleted, bytes, failed };
}
