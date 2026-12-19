import { env } from '@/config/env';
import { fromCrmTime } from './salesdrive.time';
import type { SdOrder } from './salesdrive.types';

export type NormalizedItem = {
  crmProductId: string;
  name: string;
  sku: string | null;
  variant: string | null;
  quantity: number;
  price: number;
  /** Скидка на позицию в деньгах (отрицательная - наценка) и сумма позиции со скидкой («Сумма со скидкой» в SalesDrive) */
  discount: number;
  lineTotal: number;
  /** Проблема с данными позиции (дробное количество, нет цены) - задание не выдаём BAS */
  issue: string | null;
};

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Сумма позиции со скидкой, как в колонке «Сумма со скидкой» SalesDrive.
 * percentDiscount = 1: discount - процент от суммы позиции; иначе - деньги на всю позицию (не за штуку).
 * Отрицательная скидка - наценка (сумма больше). Пример: 3 × 3999, скидка 500 → 11 497; 789, скидка 15% → 670.65.
 */
export type DeliveryKind = 'BRANCH' | 'DOORS' | 'POSTOMAT';

/**
 * Вид доставки по типу SalesDrive (Новая почта: WarehouseWarehouse / WarehouseDoors / WarehousePostomat и т.п.).
 * Тип не пришёл - по данным: есть отделение - BRANCH, есть улица - DOORS.
 */
export function deliveryKind(type?: string | null, branch?: string | null, street?: string | null): DeliveryKind | null {
  const t = (type ?? '').toLowerCase();
  if (t.endsWith('doors') || t.includes('courier') || t.includes('address')) return 'DOORS';
  if (t.includes('postomat') || t.includes('poshtomat') || t.includes('parcellocker')) return 'POSTOMAT';
  if (t.endsWith('warehouse') || t.includes('branch')) return 'BRANCH';
  if (branch?.trim()) return 'BRANCH';
  if (street?.trim()) return 'DOORS';
  return null;
}

/** Почтовый индекс: поле индекса (имя у служб разное), иначе номер отделения из 5 цифр (у Укрпочты отделение = индекс) */
export function postIndexOf(d: Record<string, unknown> | null | undefined): string | null {
  if (!d) return null;
  for (const k of ['postIndex', 'postcode', 'postCode', 'zip', 'zipCode', 'index']) {
    const v = String(d[k] ?? '').trim();
    if (/^\d{5}$/.test(v)) return v;
  }
  const branch = String(d.branchNumber ?? '').trim();
  return /^\d{5}$/.test(branch) ? branch : null;
}

/** «вул. 10-а Садова, 983а, кв. 4» */
export function joinAddress(street?: string | null, house?: string | null, flat?: string | null): string | null {
  const parts = [street?.trim(), house?.trim(), flat?.trim() ? `кв. ${flat.trim()}` : ''].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

export function lineWithDiscount(price: number, quantity: number, discount?: number | null, percentDiscount?: number | null) {
  const gross = price * quantity;
  const d = discount && Number.isFinite(discount) ? discount : 0;
  const money = percentDiscount === 1 ? (gross * d) / 100 : d;
  return { discount: round2(money), lineTotal: round2(gross - money) };
}

export type NormalizedOrder = {
  crmId: string;
  crmStatusId: number | null;
  /** Причина отказа в CRM (если заполнена) */
  rejectionReasonId: number | null;
  autoOrder: boolean;
  setupTransportNumber: boolean;
  /** Поле supplierTTN: в заявке выбрано «ТТН создаёт поставщик». Только для справки, на вариант задания не влияет */
  supplierTtn: boolean;
  /** Значение поля «ID Автозамовлення» в CRM (наш ID задания, если уже записан) */
  taskIdInCrm: string | null;
  customer: { firstName: string; lastName: string | null; phone: string | null };
  recipientName: string | null;
  recipientPhone: string | null;
  delivery: {
    provider: string | null;
    city: string | null;
    address: string | null;
    branch: string | null;
    /** BRANCH - отделение, DOORS - адресная (курьер), POSTOMAT - почтомат; null - не понятно */
    kind: DeliveryKind | null;
    street: string | null;
    house: string | null;
    flat: string | null;
    cityRef: string | null;
    branchRef: string | null;
    /** Почтовый индекс (Укрпочта): из полей индекса, иначе - пятизначный номер отделения */
    postIndex: string | null;
    trackingNumber: string | null;
  };
  paymentMethodCrmId: number | null;
  deliveryMethodCrmId: number | null;
  paymentAmount: number | null;
  prepaymentAmount: number | null;
  comment: string | null;
  /** «Коментар для постачальника» из CRM (SALESDRIVE_FIELD_SUPPLIER_COMMENT) */
  supplierComment: string | null;
  orderTime: Date | null;
  updateAt: Date | null;
  items: NormalizedItem[];
  /** Сводка проблем с данными заявки (null - всё в порядке) */
  dataIssue: string | null;
};

/** Значения кастомных полей SalesDrive бывают 1/"1"/true/"Так"/[id]/"" - приводим к boolean */
export function isTruthy(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (Array.isArray(value)) return value.some(isTruthy);
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>;
    return isTruthy(v.value ?? v.id ?? v.text);
  }
  const s = String(value).trim().toLowerCase();
  return ['1', 'true', 'yes', 'on', 'так', 'да', 'y'].includes(s);
}


/** Телефон -> только цифры, украинские номера к формату 380XXXXXXXXX */
export function normalizePhone(raw: unknown): string | null {
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (first === null || first === undefined) return null;
  let digits = String(first).replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length === 10 && digits.startsWith('0')) digits = `38${digits}`;
  if (digits.length === 9) digits = `380${digits}`;
  return digits;
}

const clean = (v: string | null | undefined) => {
  const s = v?.toString().trim();
  return s ? s : null;
};

/** Текстовое поле заявки: строка или число; пусто / не текст - null (до 2000 символов) */
function textOf(v: unknown): string | null {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  return clean(String(v))?.slice(0, 2000) ?? null;
}

export function mapOrder(o: SdOrder): NormalizedOrder {
  const raw = o as Record<string, unknown>;
  const contact = o.primaryContact ?? undefined;
  const deliveryRaw = Array.isArray(o.ord_delivery_data) ? o.ord_delivery_data[0] : o.ord_delivery_data;
  const phone = normalizePhone(contact?.phone);

  const firstName = clean(contact?.fName) ?? 'Без имени';
  const lastName = clean(contact?.lName);
  const fullName = [lastName, clean(contact?.fName), clean(contact?.mName)].filter(Boolean).join(' ') || null;

  const items: NormalizedItem[] = (o.products ?? []).map((p, idx) => {
    const sku = clean(p.sku);
    const crmProductId = clean(p.productId) ?? clean(p.id) ?? (sku ? `sku:${sku}` : `order:${o.id}:${idx}`);
    const name = clean(p.text) ?? clean(p.name) ?? `Товар ${crmProductId}`;
    const amount = p.amount ?? 1;
    // Количество и цену не «чиним» молча: дробное количество / нет цены - проблема данных
    const issues: string[] = [];
    if (!Number.isInteger(amount) || amount < 1) issues.push(`количество ${amount}`);
    // Цена 0 - подарок/акция, это нормально; проблема - только отсутствующая, не число или отрицательная
    if (p.price === undefined || p.price === null || !Number.isFinite(p.price)) issues.push('нет цены');
    else if (p.price < 0) issues.push(`цена ${p.price}`);
    const { discount, lineTotal } = lineWithDiscount(p.price ?? 0, Math.max(1, Math.round(amount)), p.discount, p.percentDiscount);
    if (lineTotal < 0) issues.push(`сумма со скидкой ${lineTotal}`);
    return {
      crmProductId,
      name,
      sku,
      variant: clean(p.parameter),
      // В БД количество целое; задание с такой позицией всё равно не уйдёт BAS (dataIssue)
      quantity: Math.max(1, Math.round(amount)),
      price: p.price ?? 0,
      discount,
      lineTotal,
      issue: issues.length ? `«${name}»: ${issues.join(', ')}` : null
    };
  });
  const itemIssues = items.map(i => i.issue).filter(Boolean);

  return {
    crmId: String(o.id),
    crmStatusId: o.statusId ?? null,
    rejectionReasonId: o.rejectionReasonId ? o.rejectionReasonId : null,
    autoOrder: isTruthy(raw[env.SALESDRIVE_FIELD_AUTO_ORDER]),
    setupTransportNumber: isTruthy(raw[env.SALESDRIVE_FIELD_SETUP_TTN]),
    supplierTtn: isTruthy(raw[env.SALESDRIVE_FIELD_SUPPLIER_TTN]),
    taskIdInCrm: raw[env.SALESDRIVE_FIELD_TASK_ID] == null || raw[env.SALESDRIVE_FIELD_TASK_ID] === ''
      ? null
      : String(raw[env.SALESDRIVE_FIELD_TASK_ID]).trim(),
    customer: { firstName, lastName, phone },
    recipientName: fullName,
    recipientPhone: phone,
    delivery: {
      provider: clean(deliveryRaw?.provider),
      city: clean(deliveryRaw?.cityName),
      // Адресная доставка: общего address нет - собираем из улицы, дома и квартиры
      address: clean(deliveryRaw?.address) ?? joinAddress(deliveryRaw?.streetName, deliveryRaw?.house, deliveryRaw?.flat),
      branch: clean(deliveryRaw?.branchNumber),
      kind: deliveryKind(deliveryRaw?.type, deliveryRaw?.branchNumber, deliveryRaw?.streetName),
      street: clean(deliveryRaw?.streetName),
      house: clean(deliveryRaw?.house),
      flat: clean(deliveryRaw?.flat),
      cityRef: clean(deliveryRaw?.cityRef),
      branchRef: clean(deliveryRaw?.branchRef),
      postIndex: postIndexOf(deliveryRaw),
      trackingNumber: clean(deliveryRaw?.trackingNumber)
    },
    paymentMethodCrmId: o.payment_method ?? null,
    deliveryMethodCrmId: o.shipping_method ?? null,
    paymentAmount: o.paymentAmount ?? null,
    prepaymentAmount: o.prepaymentAmount ?? null,
    comment: clean(o.comment),
    supplierComment: env.SALESDRIVE_FIELD_SUPPLIER_COMMENT ? textOf(raw[env.SALESDRIVE_FIELD_SUPPLIER_COMMENT]) : null,
    orderTime: fromCrmTime(o.orderTime, env.SALESDRIVE_TIMEZONE),
    updateAt: fromCrmTime(o.updateAt, env.SALESDRIVE_TIMEZONE),
    items,
    dataIssue: itemIssues.length ? itemIssues.join('; ').slice(0, 500) : null
  };
}
