import { type ApiOrderState, type Carrier, type KnownStatus, SupplierApiError, type SupplierApiAdapter } from './types';

// Opt-Drop: GET https://opt-drop.com/api/v1/services/orders?ids=... (до 30 номеров), Authorization: Bearer <token>.
// Номер - order_id из ответа на создание или 8-значный номер из кабинета (старые id тоже принимаются).

const URL_ORDERS = 'https://opt-drop.com/api/v1/services/orders';
const TIMEOUT_MS = 20_000;

/** Системные статусы Opt-Drop - как в кабинете */
const STATUS_LABELS: Record<string, string> = {
  waiting_confirmation: 'Очікує підтвердження',
  new: 'Новий',
  accepted: 'Прийнятий',
  sent: 'Відправлений',
  completed: 'Завершений',
  returned: 'Повернений',
  canceled: 'Скасований'
};

/** Статус збірки (только при accepted) */
const BUILD_LABELS: Record<string, string> = {
  f8: 'Прийнято в роботу',
  print: 'У процесі зборки',
  data_scan: 'Упаковано',
  data_gave: 'Передано на пошту'
};

/** Все статусы Opt-Drop: код API (status или accepted:<код збірки>) + подпись как в кабинете */
export const KNOWN_STATUSES: KnownStatus[] = [
  ...Object.entries(STATUS_LABELS).flatMap(([code, label]) => [
    { code, label, isCancel: code === 'canceled', isFinal: code === 'completed' || code === 'returned' },
    ...(code === 'accepted'
      ? Object.entries(BUILD_LABELS).map(([b, bl]) => ({ code: `accepted:${b}`, label: `${label} · ${bl}` }))
      : [])
  ])
];

const CARRIERS: Record<string, Carrier> = { newPost: 'novaposhta', ukrPost: 'ukrposhta' };

type OptDropOrder = {
  id?: number | string;
  number?: number | string;
  status?: string;
  build_status?: { code?: string; name?: string } | null;
  delivery?: { alias?: string; ttn?: string | null } | null;
};
type OptDropResponse = { status?: string; message?: string; data?: OptDropOrder[]; not_found?: Array<number | string> };

/** Статус словами: «Прийнятий · Упаковано» (статус збірки есть только у accepted) */
export function statusText(o: OptDropOrder): string | null {
  if (!o.status) return null;
  const base = STATUS_LABELS[o.status] ?? o.status;
  const build = o.status === 'accepted' ? o.build_status?.name?.trim() : '';
  return build ? `${base} · ${build}` : base;
}

/** Код статуса: «sent», у принятого со статусом збірки - «accepted:data_scan» */
export function statusCode(o: OptDropOrder): string | null {
  if (!o.status) return null;
  const build = o.status === 'accepted' ? o.build_status?.code?.trim() : '';
  return build ? `${o.status}:${build}` : o.status;
}

export function mapOrder(o: OptDropOrder): ApiOrderState {
  const ttn = o.delivery?.ttn?.toString().trim() || null;
  return {
    id: String(o.id ?? o.number),
    statusCode: statusCode(o),
    status: statusText(o),
    statusHints: {
      isCancel: o.status === 'canceled',
      isFinal: o.status === 'completed' || o.status === 'returned'
    },
    ttn,
    carrier: o.delivery?.alias ? CARRIERS[o.delivery.alias] : undefined
  };
}

export const optDrop: SupplierApiAdapter = {
  key: 'opt-drop',
  label: 'Opt-Drop',
  maxBatch: 30,
  knownStatuses: KNOWN_STATUSES,
  // Номер у Opt-Drop - число; шаблон мог прочитать его с «№», пробелами или датой рядом: берём первое длинное число
  normalizeId(supplierOrderId) {
    const m = supplierOrderId.replace(/(\d)[\s\u00a0](?=\d{3}\b)/g, '$1').match(/\d{5,}/) ?? supplierOrderId.match(/\d+/);
    return m ? m[0] : null;
  },
  async fetchOrders(token, ids) {
    const url = `${URL_ORDERS}?ids=${encodeURIComponent(ids.join(','))}`;
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
    } catch (err) {
      throw new SupplierApiError(`Opt-Drop не отвечает: ${(err as Error).message}`);
    }
    if (res.status === 401 || res.status === 403) throw new SupplierApiError('Opt-Drop: неверный токен API (401/403)', true);
    let body: OptDropResponse;
    try {
      body = (await res.json()) as OptDropResponse;
    } catch {
      throw new SupplierApiError(`Opt-Drop: ответ не JSON (HTTP ${res.status})`);
    }
    if (!res.ok || body.status !== 'success') {
      throw new SupplierApiError(`Opt-Drop: ${body.message || `HTTP ${res.status}`}`);
    }
    return {
      orders: (body.data ?? []).map(mapOrder),
      notFound: (body.not_found ?? []).map(String)
    };
  }
};
