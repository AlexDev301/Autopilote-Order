import { Prisma } from '@/generated/prisma/client';
import type { TicketSeverity, TicketSource, TicketStatus } from '@/generated/prisma/enums';
import { appEvents, type AppEvents } from '@/lib/events';
import { prisma } from '@/lib/prisma';
import { urlForKey } from '@/modules/files/files.service';
import { HttpError } from '@/shared/errors/http-error';

export type CreateTicketInput = {
  title: string;
  message?: string | null;
  source: TicketSource;
  severity: TicketSeverity;
  /** Пока открыт тикет с этим ключом - новый не создаём (антиспам алармов) */
  dedupeKey?: string;
  productIssue?: AppEvents['ticket.created'][0]['productIssue'];
  orderId?: number | null;
  /** Внешняя ссылка (url) или файл, уже загруженный в S3 через /files (storageKey) */
  screenshots?: ScreenshotInput[];
};

export type ScreenshotInput =
  | { url: string; name?: string; originalName?: string }
  | { storageKey: string };

async function toScreenshotRows(items: ScreenshotInput[]) {
  return Promise.all(
    items.map(async s => {
      if ('storageKey' in s) {
        const file = await prisma.storedFile.findUnique({ where: { key: s.storageKey } });
        if (!file) throw HttpError.badRequest(`Файл ${s.storageKey} не найден`);
        return {
          url: `s3://${file.bucket}/${file.key}`,
          storageKey: file.key,
          name: file.key.split('/').pop()!,
          originalName: file.originalName,
          mimeType: file.mimeType,
          size: file.size
        };
      }
      return {
        url: s.url,
        name: s.name ?? s.url.split('/').pop() ?? 'screenshot',
        originalName: s.originalName ?? s.name ?? 'screenshot'
      };
    })
  );
}

/** Для файлов из S3 подставляем свежую подписанную ссылку */
async function presentTicket<T extends { screenshot: Array<{ url: string; storageKey: string | null; originalName: string }> }>(t: T) {
  return {
    ...t,
    screenshot: await Promise.all(
      t.screenshot.map(async sc => ({
        ...sc,
        url: sc.storageKey ? ((await urlForKey(sc.storageKey, sc.originalName)) ?? sc.url) : sc.url
      }))
    )
  };
}

/** Создаёт тикет. Никогда не бросает - ошибка тикета не должна ломать основной процесс. */
export async function raise(input: CreateTicketInput) {
  try {
    return await create(input);
  } catch (err) {
    console.error('[tickets] failed to create ticket', input.title, err);
    return null;
  }
}

export async function create(input: CreateTicketInput) {
  if (input.dedupeKey) {
    const open = await prisma.ticket.findFirst({
      where: { dedupeKey: input.dedupeKey, status: { in: ['OPEN', 'PROCESSING'] } }
    });
    if (open) return open;
  }
  let ticket;
  try {
    ticket = await prisma.ticket.create({
    data: {
      title: input.title.slice(0, 250),
      massage: input.message?.slice(0, 10_000),
      source: input.source,
      severity: input.severity,
      dedupeKey: input.dedupeKey,
      orderId: input.orderId ?? undefined,
      screenshot: input.screenshots?.length
        ? { create: await toScreenshotRows(input.screenshots) }
        : undefined
    },
    include: { screenshot: true }
  });
  } catch (err) {
    // Параллельный запрос уже создал открытый тикет с этим ключом (уникальный индекс tickets_dedupe_open)
    if (input.dedupeKey && err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const open = await prisma.ticket.findFirst({
        where: { dedupeKey: input.dedupeKey, status: { in: ['OPEN', 'PROCESSING'] } },
        include: { screenshot: true }
      });
      if (open) return presentTicket(open);
    }
    throw err;
  }
  publishTicket({ ...ticket, productIssue: input.productIssue });
  return presentTicket(ticket);
}

// Publish only after a surrounding database transaction has committed.
export function publishTicket(ticket: AppEvents['ticket.created'][0]) {
  console.warn(`[ALARM][${ticket.severity}] ${ticket.title}`);
  // Подписчики (Telegram) не должны ломать создание тикета
  setImmediate(() => {
    try {
      appEvents.emit('ticket.created', ticket);
    } catch (err) {
      console.error('[events] ticket.created handler failed', err);
    }
  });
}

/**
 * Типы тикетов - по ключу дедупликации (dedupeKey), который ставит каждый источник:
 * order:<id>:placement, template:<поставщик>:..., crm:sync:... и т.д.
 */
export const TICKET_KINDS = {
  marketBalance: { label: 'Балансы маркетплейсов', where: [{ dedupeKey: { startsWith: 'market-balance:' } }] },
  placement: { label: 'Ошибка оформления у поставщика', where: [{ dedupeKey: { endsWith: ':placement' } }] },
  unavailable: { label: 'Нет товара / другая цена', where: [{ dedupeKey: { endsWith: ':unavailable' } }] },
  site: { label: 'Изменился сайт поставщика', where: [{ dedupeKey: { startsWith: 'template:' } }] },
  ttn: {
    label: 'ТТН (замена, таймаут, PDF, нет в CRM)',
    where: [
      { dedupeKey: { endsWith: ':supplier-ttn-change' } },
      { dedupeKey: { endsWith: ':ttn-timeout' } },
      { dedupeKey: { endsWith: ':ttn-pdf' } },
      { dedupeKey: { endsWith: ':no-crm-ttn' } }
    ]
  },
  stale: { label: 'Исполнитель не отвечает', where: [{ dedupeKey: { endsWith: ':stale' } }] },
  refusal: { label: 'Отказ покупателя', where: [{ dedupeKey: { endsWith: ':refusal' } }] },
  payment: { label: 'Оплатить поставщику', where: [{ dedupeKey: { endsWith: ':supplier-payment' } }] },
  data: {
    label: 'Данные заявки / поставщик не определён',
    where: [
      { dedupeKey: { endsWith: ':data' } },
      { dedupeKey: { endsWith: ':supplier' } },
      { dedupeKey: { startsWith: 'crm:supplier-unknown:' } }
    ]
  },
  crm: { label: 'CRM SalesDrive', where: [{ dedupeKey: { startsWith: 'crm:' } }] },
  blackbox: { label: 'BlackBox', where: [{ title: { contains: 'BlackBox', mode: 'insensitive' } }] },
  stock: { label: 'База товаров / склад', where: [{ title: { contains: 'товар', mode: 'insensitive' } }, { dedupeKey: { startsWith: 'product' } }] }
} satisfies Record<string, { label: string; where: Prisma.TicketWhereInput[] }>;
export type TicketKind = keyof typeof TICKET_KINDS;
export const TICKET_KIND_KEYS = Object.keys(TICKET_KINDS) as [TicketKind, ...TicketKind[]];

export async function list(query: {
  status?: TicketStatus[];
  severity?: TicketSeverity[];
  source?: TicketSource;
  orderId?: number;
  crmId?: string;
  hasOrder?: 'yes' | 'no';
  supplierId?: number;
  kind?: TicketKind[];
  search?: string;
  createdFrom?: Date;
  createdTo?: Date;
  page: number;
  limit: number;
}) {
  const and: Prisma.TicketWhereInput[] = [];
  if (query.status) and.push({ status: { in: query.status } });
  if (query.severity) and.push({ severity: { in: query.severity } });
  if (query.source) and.push({ source: query.source });
  if (query.orderId) and.push({ orderId: query.orderId });
  if (query.crmId) and.push({ order: { originalId: query.crmId } });
  if (query.hasOrder) and.push({ orderId: query.hasOrder === 'yes' ? { not: null } : null });
  if (query.supplierId) and.push({ order: { supplierId: query.supplierId } });
  if (query.kind) and.push({ OR: query.kind.flatMap(k => TICKET_KINDS[k].where as Prisma.TicketWhereInput[]) });
  if (query.createdFrom || query.createdTo) and.push({ createdAt: { gte: query.createdFrom, lte: query.createdTo } });
  if (query.search) {
    const num = query.search.replace(/^#/, '');
    and.push({
      OR: [
        { title: { contains: query.search, mode: 'insensitive' } },
        { massage: { contains: query.search, mode: 'insensitive' } },
        ...(/^\d{1,20}$/.test(num) ? [{ order: { originalId: num } }, { id: Number(num) <= 2_147_483_647 ? Number(num) : -1 }] : [])
      ]
    });
  }
  const where: Prisma.TicketWhereInput = { AND: and };
  const [items, total] = await Promise.all([
    prisma.ticket.findMany({
      where,
      include: {
        screenshot: true,
        order: { select: { id: true, originalId: true, taskStatus: true, supplier: { select: { id: true, name: true } } } }
      },
      orderBy: { createdAt: 'desc' },
      skip: (query.page - 1) * query.limit,
      take: query.limit
    }),
    prisma.ticket.count({ where })
  ]);
  return { items: await Promise.all(items.map(presentTicket)), total, page: query.page, limit: query.limit };
}

export async function getById(id: number) {
  const t = await prisma.ticket.findUnique({ where: { id }, include: { screenshot: true, order: true } });
  if (!t) throw HttpError.notFound('Ticket not found');
  const { order, ...rest } = t;
  return presentTicket({ ...rest, order: order && { id: order.id, originalId: order.originalId, taskStatus: order.taskStatus } });
}

export async function addScreenshots(ticketId: number, items: ScreenshotInput[]) {
  await getById(ticketId);
  await prisma.ticketScreenshot.createMany({
    data: (await toScreenshotRows(items)).map(r => ({ ...r, ticketId }))
  });
  return getById(ticketId);
}

/**
 * Закрыть открытые тикеты по ключу дедупликации - когда причина ушла сама
 * (оператор принял решение по заданию, база товаров снова доступна). Никогда не бросает.
 */
export async function resolveByKey(dedupeKey: string) {
  try {
    const { count } = await prisma.ticket.updateMany({
      where: { dedupeKey, status: { in: ['OPEN', 'PROCESSING'] } },
      data: { status: 'CLOSE', resolvedAt: new Date() }
    });
    return count;
  } catch (err) {
    console.error('[tickets] failed to resolve', dedupeKey, err);
    return 0;
  }
}

/** Каскад удаляет только строки TicketScreenshot. Файлы могут использоваться другими тикетами и заданием. */
export async function remove(id: number) {
  const { count } = await prisma.ticket.deleteMany({ where: { id } });
  if (!count) throw HttpError.notFound('Тикет уже удалён или не найден');
}

export async function setStatus(id: number, status: TicketStatus) {
  await getById(id);
  return prisma.ticket.update({
    where: { id },
    data: { status, resolvedAt: status === 'CLOSE' ? new Date() : null }
  });
}

/** Одна операция на выбранные ID. Удаление затрагивает только тикеты и ссылки на скриншоты. */
export async function bulk(ids: number[], status: TicketStatus | null) {
  const where = { id: { in: ids } };
  try {
    if (status === null) return await prisma.ticket.deleteMany({ where });
    return await prisma.ticket.updateMany({
      where: { ...where, status: { not: status } },
      data: { status, resolvedAt: status === 'CLOSE' ? new Date() : null }
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')
      throw HttpError.conflict('Уже есть открытый тикет с такой причиной. Выберите по одному тикету на каждую причину.');
    throw err;
  }
}
