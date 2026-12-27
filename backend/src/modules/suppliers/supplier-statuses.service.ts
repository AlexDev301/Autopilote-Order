import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { HttpError } from '@/shared/errors/http-error';
import type { KnownStatus } from './api/types';

// Статусы заказа на сайте поставщика. Список пополняется сам: мониторинг (шаблон «Статус заказа» или API поставщика)
// присылает значение статуса, новый статус добавляется без сопоставления.
//  - code - значение, как его отдаёт API или сайт («canceled», «Скасовано»): по нему статус узнаётся (key = statusKey(code));
//  - name - название для людей: по умолчанию подпись из API или текст с сайта, можно переименовать (сопоставление не меняется).
// Оператор сопоставляет:
//  - crmStatusId - статус SalesDrive, который выставить в заявке;
//  - isCancel    - поставщик отменил заказ: тикет, Telegram, пометка в панели, проверки прекращаются;
//  - isFinal     - конечный статус (получен, доставлен): дальше не проверять.

export type StatusDto = {
  name?: string;
  code?: string;
  crmStatusId?: number | null;
  canCancel?: boolean;
  isCancel?: boolean;
  isFinal?: boolean;
  color?: StatusColor | null;
};

/** Цвета статуса в панели */
export const STATUS_COLORS = ['red', 'orange', 'yellow', 'teal', 'blue', 'violet', 'gray'] as const;
export type StatusColor = (typeof STATUS_COLORS)[number];

/** Цвет статуса: выбранный или авто - отмена красный, конечный зелёный, остальные синий */
export function statusColor(s: { color?: string | null; isCancel?: boolean; isFinal?: boolean } | null | undefined): string {
  if (s?.color) return s.color;
  if (s?.isCancel) return 'red';
  if (s?.isFinal) return 'teal';
  return 'blue';
}

/**
 * Цвета статусов для списка заданий: одним запросом по парам (поставщик, ключ статуса).
 * Задание, отменённое поставщиком, всегда красное.
 */
export async function colorsFor(orders: Array<{ id: number; supplierId: number | null; supplierStatusCode: string | null; supplierCanceledAt: Date | null }>) {
  const pairs = orders.filter(o => o.supplierId && o.supplierStatusCode);
  const rows = pairs.length
    ? await prisma.supplierStatus.findMany({
        where: { OR: pairs.map(o => ({ supplierId: o.supplierId!, key: o.supplierStatusCode! })) },
        select: { supplierId: true, key: true, color: true, isCancel: true, isFinal: true }
      })
    : [];
  const byKey = new Map(rows.map(r => [`${r.supplierId}:${r.key}`, r]));
  return new Map(
    orders.map(o => [
      o.id,
      o.supplierCanceledAt ? 'red' : o.supplierStatusCode ? statusColor(byKey.get(`${o.supplierId}:${o.supplierStatusCode}`)) : null
    ])
  );
}

/** Ключ для сравнения: без регистра, лишних пробелов и точки в конце («Скасовано.» = «скасовано») */
export function statusKey(name: string) {
  return name.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.!:;,]+$/, '');
}

export function blockedStatus(raw: string) {
  return /^(sent|shipped|delivered|completed|returned|cancelled|canceled|accepted:data_gave|відправлен\p{L}*|отправлен\p{L}*|доставлен\p{L}*|передано на пошту|передано на почту|получен\p{L}*|отриман\p{L}*|скасован\p{L}*|отмен[её]н\p{L}*|завершен\p{L}*|повернен\p{L}*)(?:$|[\s:·-])/u.test(statusKey(raw))
    || /(?:передано на (пошту|почту)|data_gave)/u.test(statusKey(raw));
}

async function supplierOrThrow(supplierId: number) {
  const s = await prisma.supplier.findUnique({ where: { id: supplierId }, select: { id: true } });
  if (!s) throw HttpError.notFound('Supplier not found');
}

async function statusOrThrow(supplierId: number, statusId: number) {
  const s = await prisma.supplierStatus.findFirst({ where: { id: statusId, supplierId } });
  if (!s) throw HttpError.notFound('Status not found');
  return s;
}

export function filterOptions(supplierId?: number) {
  return prisma.supplierStatus.findMany({
    where: { supplierId },
    select: { id: true, name: true, supplierId: true, supplier: { select: { name: true } } },
    orderBy: [{ supplier: { name: 'asc' } }, { name: 'asc' }, { id: 'asc' }]
  });
}

export async function list(supplierId: number) {
  await supplierOrThrow(supplierId);
  const rows = await prisma.supplierStatus.findMany({ where: { supplierId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  // Сколько заказов сейчас в каждом статусе (по последней проверке)
  const counts = await prisma.order.groupBy({
    by: ['supplierStatusCode'],
    where: { supplierId, supplierStatusCode: { not: null } },
    _count: { _all: true }
  });
  const byKey = new Map<string, number>();
  for (const c of counts) byKey.set(c.supplierStatusCode!, c._count._all);
  return rows.map(r => ({ ...r, cancellationBlocked: blockedStatus(r.code), ordersNow: byKey.get(r.key) ?? 0 }));
}

const conflict = (code: string) => HttpError.conflict(`Статус со значением «${code}» уже есть`);

export async function create(supplierId: number, dto: StatusDto & { name: string }) {
  await supplierOrThrow(supplierId);
  const name = dto.name.trim();
  // Значение в API / на сайте не указано - то же, что название
  const code = dto.code?.trim() || name;
  try {
    return await prisma.supplierStatus.create({
      data: {
        supplierId,
        name,
        code,
        key: statusKey(code),
        crmStatusId: dto.crmStatusId ?? null,
        canCancel: !!dto.canCancel && !dto.isCancel && !dto.isFinal && !blockedStatus(code),
        isCancel: dto.isCancel ?? false,
        isFinal: dto.isFinal ?? false,
        color: dto.color ?? null
      }
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw conflict(code);
    throw err;
  }
}

export async function update(supplierId: number, statusId: number, dto: StatusDto) {
  const before = await statusOrThrow(supplierId, statusId);
  const name = dto.name?.trim();
  const code = dto.code?.trim();
  try {
    const row = await prisma.supplierStatus.update({
      where: { id: statusId },
      data: {
        // Переименование не меняет сопоставление; смена значения в API - меняет (key)
        ...(name && { name }),
        ...(code && { code, key: statusKey(code) }),
        crmStatusId: dto.crmStatusId,
        canCancel: blockedStatus(code || before.code) || (dto.isCancel ?? before.isCancel) || (dto.isFinal ?? before.isFinal)
          ? false : dto.canCancel ?? (code && statusKey(code) !== before.key ? false : undefined),
        isCancel: dto.isCancel,
        isFinal: dto.isFinal,
        color: dto.color
      }
    });
    // Заказы в этом статусе показывают новое название
    if (name && name !== before.name) {
      await prisma.order.updateMany({ where: { supplierId, supplierStatusCode: row.key }, data: { supplierStatus: name } });
    }
    return row;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw conflict(code ?? before.code);
    throw err;
  }
}

/** Добавить известные статусы API поставщика, которых ещё нет (с подсказками отмена / конечный) */
export async function importKnown(supplierId: number, known: KnownStatus[]) {
  await supplierOrThrow(supplierId);
  const { count } = await prisma.supplierStatus.createMany({
    data: known.map(k => ({
      supplierId,
      name: k.label,
      code: k.code,
      key: statusKey(k.code),
      isCancel: k.isCancel ?? false,
      isFinal: k.isFinal ?? false
    })),
    skipDuplicates: true
  });
  return { added: count };
}

export async function remove(supplierId: number, statusId: number) {
  await statusOrThrow(supplierId, statusId);
  await prisma.supplierStatus.delete({ where: { id: statusId } });
}

/** Подсказки API поставщика для нового статуса: отмена / конечный (оператор может поменять) */
export type StatusHints = { isCancel?: boolean; isFinal?: boolean };

/**
 * Мониторинг получил статус: найти по значению (или добавить без сопоставления) и отметить, что он встречался.
 * rawCode - значение из API или текст с сайта; defaultName - название для нового статуса (подпись API), иначе само значение.
 */
export async function observe(supplierId: number, rawCode: string, hints?: StatusHints, defaultName?: string) {
  const code = rawCode.trim().replace(/\s+/g, ' ').slice(0, 200);
  const key = statusKey(code);
  const name = defaultName?.trim().replace(/\s+/g, ' ').slice(0, 200) || code;
  return prisma.supplierStatus.upsert({
    where: { supplierId_key: { supplierId, key } },
    // Название и подсказки - только при первом появлении статуса: дальше решает оператор
    create: { supplierId, name, code, key, seenCount: 1, lastSeenAt: new Date(), isCancel: hints?.isCancel ?? false, isFinal: hints?.isFinal ?? false },
    update: { seenCount: { increment: 1 }, lastSeenAt: new Date() }
  });
}
