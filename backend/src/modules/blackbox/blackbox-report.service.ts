import { prisma } from '@/lib/prisma';
import { blindIndex, decryptJson, decryptOpt, encryptJson } from '@/lib/crypto';
import { HttpError } from '@/shared/errors/http-error';

import { type AddRecordInput, BlackboxError, type TrackType, addRecord, isConfigured, toBlackboxPhone } from './blackbox.client';
import { forgetPhone, noteQueriesLeft } from './buyer-check.service';

/**
 * Отзыв о покупателе в BlackBox (API v2, method=add) из панели.
 *
 * Оператор открывает «Отзыв в BlackBox» в задании: форма заполняется из заказа (телефон, ТТН, ФИО, город, дата),
 * он дописывает комментарий и убытки и отправляет. Отправленное сохраняется в blackbox_reports
 * (ПДн зашифрованы): видно в задании, одну накладную второй раз не отправляем.
 * Можно отправить и без заказа - из вкладки «BlackBox» в разделе CRM.
 */

const TRACK = { DELIVERY: 4, NOVA_POSHTA: 1 } as const;

/** Служба доставки заказа -> тип трека BlackBox. null - BlackBox такую службу не принимает */
export function trackTypeOf(provider: string | null | undefined): TrackType | null {
  const p = (provider ?? '').toLowerCase();
  if (!p || p.includes('nova') || p.includes('нова') || p.includes('np')) return TRACK.NOVA_POSHTA;
  if (p.includes('delivery') || p.includes('делівері') || p.includes('деливери')) return TRACK.DELIVERY;
  if (p.includes('ukr') || p.includes('укр') || p.includes('meest') || p.includes('rozetka')) return null;
  // TODO(review): неизвестная служба - предполагаем Нову пошту, оператор видит и может сменить
  return TRACK.NOVA_POSHTA;
}

/** «Петренко Іван Іванович» -> фамилия «Петренко», имя «Іван Іванович» (в SalesDrive ФИО обычно с фамилии) */
export function splitName(full: string | null | undefined): { lastName: string | null; firstName: string | null } {
  const parts = (full ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { lastName: null, firstName: null };
  return { lastName: parts[0]!, firstName: parts.slice(1).join(' ') || null };
}

const kyivDate = (d: Date) =>
  new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);

export interface ReportDraft extends Omit<AddRecordInput, 'typeTrack'> {
  orderId: number;
  originalId: string;
  typeTrack: TrackType | null;
  /** Служба доставки заказа, если BlackBox её не принимает */
  providerWarning: string | null;
  deliveryProvider: string | null;
  /** Уже отправляли по этому заказу */
  reports: ReportRow[];
}

/** Черновик отзыва из заказа - для формы в панели */
export async function draft(orderId: number): Promise<ReportDraft> {
  const o = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      originalId: true,
      recipientName: true,
      recipientPhone: true,
      deliveryNumber: true,
      deliveryCity: true,
      deliveryProvider: true,
      placedAt: true,
      createdAt: true,
      outcome: true,
      refusedAt: true,
      customer: { select: { first_name: true, last_name: true, phone: true } }
    }
  });
  if (!o) throw HttpError.notFound('Задание не найдено');
  const fromRecipient = splitName(decryptOpt(o.recipientName));
  const typeTrack = trackTypeOf(o.deliveryProvider);
  const rawPhone = decryptOpt(o.recipientPhone) ?? decryptOpt(o.customer.phone);
  return {
    orderId: o.id,
    originalId: o.originalId,
    phone: toBlackboxPhone(rawPhone) ?? rawPhone ?? '',
    ttn: o.deliveryNumber ?? '',
    lastName: fromRecipient.lastName ?? decryptOpt(o.customer.last_name) ?? '',
    firstName: fromRecipient.firstName ?? decryptOpt(o.customer.first_name),
    typeTrack,
    providerWarning: typeTrack ? null : `BlackBox принимает только Нову пошту и Delivery, а в заказе - «${o.deliveryProvider}»`,
    deliveryProvider: o.deliveryProvider,
    city: o.deliveryCity,
    date: kyivDate(o.placedAt ?? o.createdAt),
    cost: null,
    comment: o.outcome === 'RETURNED' || o.refusedAt ? 'Не забрав посилку з накладеним платежем' : null,
    reports: await list({ orderId })
  };
}

export interface SendReportDto extends AddRecordInput {
  orderId?: number | null;
}

/** Отправить отзыв в BlackBox и сохранить у себя */
export async function send(dto: SendReportDto, actor: { username?: string } | undefined) {
  if (!isConfigured()) throw HttpError.badRequest('BlackBox не настроен (BLACKBOX_API_KEY)');
  const phone = toBlackboxPhone(dto.phone);
  if (!phone) throw HttpError.badRequest('Нужен украинский номер: 0XXXXXXXXX или 380XXXXXXXXX');
  const ttn = dto.ttn.replace(/\s/g, '');
  if (dto.orderId && !(await prisma.order.findUnique({ where: { id: dto.orderId }, select: { id: true } }))) {
    throw HttpError.notFound('Задание не найдено');
  }
  const existing = await prisma.blackboxReport.findUnique({ where: { ttn } });
  if (existing) {
    throw HttpError.conflict(`По накладной ${ttn} отзыв уже отправлен (${existing.createdBy.replace(/^user:/, '')}, ${kyivDate(existing.createdAt)})`);
  }

  const input: AddRecordInput = { ...dto, phone, ttn };
  let result: { requestId: string | null; queriesLeft: number | null };
  try {
    result = await addRecord(input);
  } catch (err) {
    if (err instanceof BlackboxError) {
      // 152 - накладная уже в базе BlackBox (добавил кто-то другой): это не ошибка оператора
      throw err.code === '152' ? HttpError.conflict(err.message) : HttpError.badRequest(err.message);
    }
    throw err;
  }
  await noteQueriesLeft(result.queriesLeft);
  // Покупатель теперь в базе: следующая проверка должна спросить BlackBox, а не взять «чисто» из кэша
  await forgetPhone(phone);

  const row = await prisma.blackboxReport.create({
    data: {
      orderId: dto.orderId ?? null,
      ttn,
      phoneHash: blindIndex(`blackbox:${phone}`)!,
      typeTrack: dto.typeTrack,
      cost: dto.cost ?? null,
      payload: encryptJson({ ...input, orderId: undefined })!,
      requestId: result.requestId,
      createdBy: actor?.username ? `user:${actor.username}` : 'user'
    }
  });
  return { ...present(row), queriesLeft: result.queriesLeft };
}

export interface ReportRow {
  id: number;
  orderId: number | null;
  originalId: string | null;
  ttn: string;
  typeTrack: number;
  cost: number | null;
  phone: string | null;
  lastName: string | null;
  firstName: string | null;
  comment: string | null;
  city: string | null;
  date: string | null;
  createdBy: string;
  createdAt: Date;
}

function present(r: {
  id: number;
  orderId: number | null;
  ttn: string;
  typeTrack: number;
  cost: unknown;
  payload: string;
  createdBy: string;
  createdAt: Date;
  order?: { originalId: string } | null;
}): ReportRow {
  const p = decryptJson<AddRecordInput>(r.payload);
  return {
    id: r.id,
    orderId: r.orderId,
    originalId: r.order?.originalId ?? null,
    ttn: r.ttn,
    typeTrack: r.typeTrack,
    cost: r.cost === null || r.cost === undefined ? null : Number(r.cost),
    phone: p?.phone ?? null,
    lastName: p?.lastName ?? null,
    firstName: p?.firstName ?? null,
    comment: p?.comment ?? null,
    city: p?.city ?? null,
    date: p?.date ?? null,
    createdBy: r.createdBy,
    createdAt: r.createdAt
  };
}

/** Отправленные отзывы: по заказу или последние */
export async function list(q: { orderId?: number; limit?: number } = {}): Promise<ReportRow[]> {
  const rows = await prisma.blackboxReport.findMany({
    where: q.orderId ? { orderId: q.orderId } : {},
    include: { order: { select: { originalId: true } } },
    orderBy: { createdAt: 'desc' },
    take: q.limit ?? 50
  });
  return rows.map(present);
}
