import { z } from 'zod';
import { env } from '@/config/env';
import { prisma } from '@/lib/prisma';
import * as sd from '@/modules/crm/salesdrive/salesdrive.client';
import * as lookup from '@/modules/product-lookup/product-lookup.client';
import * as tickets from '@/modules/tickets/tickets.service';
import { HttpError } from '@/shared/errors/http-error';
import type { Prisma } from '@/generated/prisma/client';

/**
 * Сервисные заявки: в указанное время создать в SalesDrive заявку с выбранным статусом и товарами по артикулу.
 * Товар ищется по артикулу в нашей базе (products, синхронизирована из CRM), затем в базе товаров (OpenCart);
 * не найден - уходит в CRM по артикулу с ценой из задачи (или 0).
 */

// ── Схемы ──────────────────────────────────────────────────────────────────
const itemSchema = z.object({
  sku: z.string().trim().min(1, 'Укажите артикул').max(100),
  quantity: z.number().int().min(1).max(10_000).default(1),
  // Цена за штуку; не указана - из базы товаров
  price: z.number().min(0).max(10_000_000).nullable().optional()
});
const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;

const baseSchema = z.object({
  name: z.string().trim().min(1).max(120),
  enabled: z.boolean().default(true),
  statusId: z.int().positive(),
  items: z.array(itemSchema).min(1, 'Добавьте хотя бы один товар').max(50),
  scheduleType: z.enum(['ONCE', 'DAILY']),
  runAt: z.coerce.date().nullable().optional(),
  time: z.string().regex(timeRe, 'Время в формате ЧЧ:ММ').nullable().optional(),
  weekdays: z.array(z.int().min(1).max(7)).max(7).default([])
});
const scheduleRefine = <T extends z.ZodType<{ scheduleType?: string; runAt?: Date | null; time?: string | null }>>(s: T) =>
  s
    .refine(v => v.scheduleType !== 'ONCE' || v.runAt, { message: 'Укажите дату и время', path: ['runAt'] })
    .refine(v => v.scheduleType !== 'DAILY' || v.time, { message: 'Укажите время', path: ['time'] });

export const createTaskSchema = scheduleRefine(baseSchema);
export const updateTaskSchema = baseSchema.partial();
export type CreateTaskDto = z.infer<typeof createTaskSchema>;
export type UpdateTaskDto = z.infer<typeof updateTaskSchema>;
export type TaskItem = z.infer<typeof itemSchema>;

// ── Время в часовом поясе CRM ─────────────────────────────────────────────

/** Части даты в часовом поясе tz */
function partsIn(date: Date, tz: string) {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    weekday: 'short'
  });
  const p = Object.fromEntries(f.formatToParts(date).map(x => [x.type, x.value]));
  const wd = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday!) + 1;
  return { y: +p.year!, m: +p.month!, d: +p.day!, h: +p.hour!, mi: +p.minute!, s: +p.second!, wd };
}

/** Местное время (y-m-d h:mi в tz) → момент UTC. Учитывает переход на летнее время */
export function zonedToUtc(y: number, m: number, d: number, h: number, mi: number, tz: string) {
  let guess = Date.UTC(y, m - 1, d, h, mi);
  for (let i = 0; i < 2; i++) {
    const p = partsIn(new Date(guess), tz);
    const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s);
    guess -= asUtc - Date.UTC(y, m - 1, d, h, mi);
  }
  return new Date(guess);
}

/** Ближайший запуск после from. ONCE - runAt, если ещё не прошло; DAILY - следующее «время» в разрешённый день */
export function nextRun(
  t: { scheduleType: string; runAt?: Date | null; time?: string | null; weekdays?: number[] },
  from: Date = new Date(),
  tz = env.SALESDRIVE_TIMEZONE
): Date | null {
  if (t.scheduleType === 'ONCE') return t.runAt && t.runAt.getTime() > from.getTime() ? t.runAt : null;
  if (!t.time) return null;
  const [h, mi] = t.time.split(':').map(Number) as [number, number];
  const today = partsIn(from, tz);
  for (let add = 0; add <= 7; add++) {
    // Дата «сегодня + add» в часовом поясе: берём полдень, чтобы не попасть на границу суток
    const noon = zonedToUtc(today.y, today.m, today.d, 12, 0, tz);
    const day = partsIn(new Date(noon.getTime() + add * 86_400_000), tz);
    if (t.weekdays?.length && !t.weekdays.includes(day.wd)) continue;
    const at = zonedToUtc(day.y, day.m, day.d, h, mi, tz);
    if (at.getTime() > from.getTime()) return at;
  }
  return null;
}

// ── Товары по артикулу ────────────────────────────────────────────────────

export interface ResolvedItem {
  sku: string;
  quantity: number;
  price: number;
  name: string;
  /** ID товара в CRM, если нашли в нашей базе */
  crmProductId: string | null;
  /** Откуда данные товара */
  source: 'crm' | 'base' | 'none';
}

/** Найти товары по артикулам: наша база (из CRM) → база товаров OpenCart → как есть */
export async function resolveItems(items: TaskItem[]): Promise<ResolvedItem[]> {
  const skus = [...new Set(items.map(i => i.sku))];
  const local = await prisma.product.findMany({
    where: { OR: skus.map(s => ({ article: { equals: s, mode: 'insensitive' as const } })) },
    select: { name: true, article: true, crmId: true, price: true },
    orderBy: { id: 'desc' }
  });
  const missing = skus.filter(s => !local.some(p => p.article?.toLowerCase() === s.toLowerCase()));
  let base = new Map<string, lookup.BaseProduct[]>();
  if (missing.length && lookup.isConfigured()) {
    try {
      base = await lookup.lookup(missing);
    } catch {
      /* база товаров недоступна - уйдёт по артикулу */
    }
  }
  return items.map(i => {
    const l = local.find(p => p.article?.toLowerCase() === i.sku.toLowerCase());
    if (l) {
      return { sku: i.sku, quantity: i.quantity, price: i.price ?? Number(l.price), name: l.name, crmProductId: l.crmId, source: 'crm' as const };
    }
    const b = (base.get(i.sku) ?? []).find(p => p.sku?.toLowerCase() === i.sku.toLowerCase() || p.model?.toLowerCase() === i.sku.toLowerCase()) ?? base.get(i.sku)?.[0];
    if (b) {
      return { sku: i.sku, quantity: i.quantity, price: i.price ?? b.price ?? 0, name: b.name ?? i.sku, crmProductId: null, source: 'base' as const };
    }
    return { sku: i.sku, quantity: i.quantity, price: i.price ?? 0, name: i.sku, crmProductId: null, source: 'none' as const };
  });
}

// ── CRUD ──────────────────────────────────────────────────────────────────

async function findOrThrow(id: number) {
  const t = await prisma.serviceOrderTask.findUnique({ where: { id } });
  if (!t) throw HttpError.notFound('Сервисная заявка не найдена');
  return t;
}

export function status() {
  return { apiKeyConfigured: sd.isConfigured(), timezone: env.SALESDRIVE_TIMEZONE };
}

export async function list() {
  return prisma.serviceOrderTask.findMany({ orderBy: [{ enabled: 'desc' }, { nextRunAt: 'asc' }, { id: 'desc' }] });
}

export async function runs(taskId: number, limit = 50) {
  await findOrThrow(taskId);
  return prisma.serviceOrderRun.findMany({ where: { taskId }, orderBy: { createdAt: 'desc' }, take: limit });
}

export async function create(dto: CreateTaskDto, userId?: number) {
  const next = dto.enabled ? nextRun(dto) : null;
  if (dto.enabled && dto.scheduleType === 'ONCE' && !next) throw HttpError.badRequest('Время запуска уже прошло');
  return prisma.serviceOrderTask.create({
    data: {
      ...dto,
      runAt: dto.scheduleType === 'ONCE' ? dto.runAt : null,
      time: dto.scheduleType === 'DAILY' ? dto.time : null,
      weekdays: dto.scheduleType === 'DAILY' ? dto.weekdays : [],
      items: dto.items as Prisma.InputJsonValue,
      nextRunAt: next,
      createdById: userId ?? null
    }
  });
}

export async function update(id: number, dto: UpdateTaskDto) {
  const cur = await findOrThrow(id);
  const merged = { ...cur, ...dto };
  const parsed = createTaskSchema.safeParse({ ...merged, items: merged.items });
  if (!parsed.success) throw HttpError.badRequest('Неверные данные', z.flattenError(parsed.error).fieldErrors);
  const v = parsed.data;
  const next = v.enabled ? nextRun(v) : null;
  if (v.enabled && v.scheduleType === 'ONCE' && !next && (dto.runAt !== undefined || dto.enabled === true)) {
    throw HttpError.badRequest('Время запуска уже прошло');
  }
  return prisma.serviceOrderTask.update({
    where: { id },
    data: {
      name: v.name,
      enabled: v.enabled && Boolean(next),
      statusId: v.statusId,
      items: v.items as Prisma.InputJsonValue,
      scheduleType: v.scheduleType,
      runAt: v.scheduleType === 'ONCE' ? v.runAt : null,
      time: v.scheduleType === 'DAILY' ? v.time : null,
      weekdays: v.scheduleType === 'DAILY' ? v.weekdays : [],
      nextRunAt: next
    }
  });
}

export async function remove(id: number) {
  await findOrThrow(id);
  await prisma.serviceOrderTask.delete({ where: { id } });
}

// ── Запуск ────────────────────────────────────────────────────────────────

/** Создать заявку по задаче: товары → CRM, затем статус. Пишет журнал и итог в задачу */
async function execute(task: { id: number; name: string; statusId: number; items: unknown }, manual: boolean) {
  const items = z.array(itemSchema).parse(task.items);
  let resolved: ResolvedItem[] = [];
  let crmId: string | null = null;
  let error: string | null = null;
  try {
    resolved = await resolveItems(items);
    const created = await sd.createOrder(
      resolved.map(r => ({ id: r.crmProductId ?? r.sku, name: r.name, sku: r.sku, costPerItem: r.price, amount: r.quantity })),
      {},
      { manual }
    );
    crmId = created.crmId;
    if (!crmId) {
      error = 'Заявка отправлена, но SalesDrive не вернул её номер - статус не установлен. Проверьте заявку в CRM';
    } else {
      try {
        await sd.updateOrder(crmId, { statusId: task.statusId }, { manual, operation: 'serviceStatus' });
      } catch (e) {
        error = `Заявка ${crmId} создана, но статус не установлен: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  const ok = Boolean(crmId) && !error;
  await prisma.$transaction([
    prisma.serviceOrderRun.create({
      data: { taskId: task.id, manual, ok, crmOrderId: crmId, error, items: resolved as unknown as Prisma.InputJsonValue }
    }),
    prisma.serviceOrderTask.update({
      where: { id: task.id },
      data: { lastRunAt: new Date(), lastOk: ok, lastError: error, lastCrmId: crmId, runsCount: { increment: 1 } }
    })
  ]);
  if (!ok && !manual) {
    await tickets.raise({
      title: `Сервисная заявка «${task.name}» не создана`,
      message: error ?? 'Неизвестная ошибка',
      source: 'BACKEND',
      severity: crmId ? 'MEDIUM' : 'HIGH',
      dedupeKey: `service-order:${task.id}`
    });
  }
  return { ok, crmOrderId: crmId, error, items: resolved };
}

/** Запустить сейчас (кнопка в панели): расписание не сдвигается */
export async function runNow(id: number) {
  return execute(await findOrThrow(id), true);
}

/**
 * Задачи, у которых подошло время. Задача «забирается» атомарно (сдвиг nextRunAt по старому значению):
 * два процесса сервиса не создадут одну заявку дважды. Пропущенные запуски (сервис был выключен) - один раз, не все.
 */
export async function processDue(now = new Date()) {
  const due = await prisma.serviceOrderTask.findMany({
    where: { enabled: true, nextRunAt: { lte: now } },
    orderBy: { nextRunAt: 'asc' },
    take: 20
  });
  let done = 0;
  for (const t of due) {
    const next = nextRun(t, now);
    const { count } = await prisma.serviceOrderTask.updateMany({
      where: { id: t.id, enabled: true, nextRunAt: t.nextRunAt },
      data: { nextRunAt: next, ...(t.scheduleType === 'ONCE' && { enabled: false }) }
    });
    if (!count) continue;
    await execute(t, false);
    done++;
  }
  return done;
}
