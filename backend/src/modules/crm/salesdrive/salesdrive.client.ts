import type { RequestInfo } from './request-info';
import { env } from '@/config/env';
import { sdListResponseSchema, type SdListResponse } from './salesdrive.types';
import { acquireSlot, completeSlot, CrmRateLimitError } from './salesdrive.rate-limiter';

export class SalesDriveError extends Error {
  constructor(
    message: string,
    public readonly statusCode?: number,
    public readonly body?: string
  ) {
    super(message);
    this.name = 'SalesDriveError';
  }
}

/** Значение фильтра: скаляр, массив (statusId=[1,2]) или диапазон ({from,to}) */
export type FilterValue =
  | string
  | number
  | boolean
  | Array<string | number>
  | { from?: string | number; to?: string | number };

export type ListOrdersParams = {
  page?: number;
  limit?: number;
  filter?: Record<string, FilterValue | undefined>;
};

/** Собирает query-строку в формате SalesDrive: filter[updateAt][from]=..., filter[statusId][]=1 */
export function buildQuery(params: ListOrdersParams): URLSearchParams {
  const qs = new URLSearchParams();
  if (params.page) qs.set('page', String(params.page));
  if (params.limit) qs.set('limit', String(params.limit));
  for (const [key, value] of Object.entries(params.filter ?? {})) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const v of value) qs.append(`filter[${key}][]`, String(v));
    } else if (typeof value === 'object') {
      if (value.from !== undefined) qs.set(`filter[${key}][from]`, String(value.from));
      if (value.to !== undefined) qs.set(`filter[${key}][to]`, String(value.to));
    } else {
      qs.set(`filter[${key}]`, typeof value === 'boolean' ? (value ? '1' : '0') : String(value));
    }
  }
  return qs;
}

export function isConfigured() {
  return Boolean(env.SALESDRIVE_API_KEY);
}

/** manual - запрос запущен вручную (панель/бот): не может занять резерв суточного лимита */
export type RequestOptions = RequestInfo & { noWait?: boolean; timeoutMs?: number };

export async function listOrders(params: ListOrdersParams, opts: RequestOptions = {}): Promise<SdListResponse> {
  const endpoint = '/api/order/list/';
  const url = new URL(endpoint, env.SALESDRIVE_URL);
  url.search = buildQuery(params).toString();
  const range = params.filter?.id;
  const crmId = range && typeof range === 'object' && !Array.isArray(range) && range.from != null && range.from === range.to
    ? String(range.from) : undefined;
  return getJson(endpoint, url, { operation: 'read', ...opts, requestPage: params.page ?? 1, crmId }, parseOrders);
}

function parseOrders({ json, status, text }: JsonResponse) {

  const parsed = sdListResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new SalesDriveError('Неожиданный формат ответа SalesDrive', status, text.slice(0, 500));
  }
  if (parsed.data.status && parsed.data.status !== 'success') {
    throw new SalesDriveError(`SalesDrive: ${parsed.data.message ?? parsed.data.status}`, status, text.slice(0, 500));
  }
  return parsed.data;
}

/** GET к SalesDrive с учётом лимитов: тело как JSON */
type JsonResponse = {json: unknown; status: number; text: string};
async function getJson<T>(endpoint: string, url: URL, opts: RequestOptions, parse: (body: JsonResponse) => T) {
  if (!env.SALESDRIVE_API_KEY) throw new SalesDriveError('SALESDRIVE_API_KEY is not set');
  const slotId = await acquireSlot(endpoint, opts);
  const started = Date.now();
  let outcome = 'error';
  let statusCode: number | null = null;

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { 'X-Api-Key': env.SALESDRIVE_API_KEY, Accept: 'application/json' },
      signal: AbortSignal.timeout(Math.min(opts.timeoutMs ?? env.SALESDRIVE_TIMEOUT_MS, env.SALESDRIVE_TIMEOUT_MS))
    });
    statusCode = res.status;
    const text = await res.text();

    if (res.status === 429) {
      throw new CrmRateLimitError('minute', new Date(Date.now() + 60_000));
    }
    if (res.status === 401 || res.status === 403) {
      throw new SalesDriveError('SalesDrive: ключ API неверный или у него нет нужного права', res.status, text.slice(0, 500));
    }
    if (!res.ok) {
      throw new SalesDriveError(`SalesDrive HTTP ${res.status}`, res.status, text.slice(0, 500));
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new SalesDriveError('SalesDrive вернул не JSON', res.status, text.slice(0, 500));
    }
    const result = parse({ json, status: res.status, text });
    outcome = 'ok';
    return result;
  } catch (err) {
    if (err instanceof SalesDriveError || err instanceof CrmRateLimitError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new SalesDriveError(`SalesDrive request failed: ${msg}`, statusCode ?? undefined);
  } finally {
    await completeSlot(slotId, statusCode, Date.now() - started, outcome);
  }
}

// ---------------------------------------------------------------------------
// Справочники: способы оплаты, способы доставки, статусы заявки
// ---------------------------------------------------------------------------

export type SdDictionary = 'payment-methods' | 'shipping-methods' | 'statuses';
export type SdDictionaryItem = { id: number; name: string; active?: boolean };

/** GET /api/payment-methods | /api/shipping-methods | /api/statuses */
export async function getDictionary(kind: SdDictionary, opts: RequestOptions = {}): Promise<SdDictionaryItem[]> {
  const endpoint = `/api/${kind}`;
  return getJson(endpoint, new URL(endpoint, env.SALESDRIVE_URL), { operation: kind, ...opts }, body => readDictionary(endpoint, body));
}

function readDictionary(endpoint: string, { json, status, text }: JsonResponse) {
  // Формат по документации: { "success": true, "data": [{ "id": 25, "name": "Безготівково", "parameter": "card" }] }
  // (у статусов вместо parameter - type). Ошибка - success: false (или status != success в старых ответах)
  const obj = json as { success?: unknown; status?: unknown; message?: unknown; error?: unknown } | null;
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    const failed = obj.success === false || (typeof obj.status === 'string' && obj.status !== 'success');
    if (failed) {
      throw new SalesDriveError(`SalesDrive: ${String(obj.message ?? obj.error ?? 'ошибка запроса')}`, status, text.slice(0, 500));
    }
  }
  const items = parseDictionary(json);
  if (!items) throw new SalesDriveError(`Неожиданный формат ответа SalesDrive ${endpoint}`, status, text.slice(0, 500));
  return items;
}

/**
 * Разбор справочника. Основной формат - { success, data: [{ id, name }] }; на случай других версий API принимаем и:
 * массив или { data: массив | { items: массив } | { "<id>": "<название>" } };
 * элемент - { id, name | title | value | label | text, active? } или пара id -> название.
 * Возвращает null, если в ответе нет ничего похожего на список.
 */
export function parseDictionary(json: unknown): SdDictionaryItem[] | null {
  const pickList = (v: unknown): unknown[] | Record<string, unknown> | null => {
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      for (const key of ['data', 'items', 'list', 'result']) {
        if (key in o) {
          const inner = pickList(o[key]);
          if (inner) return inner;
        }
      }
      // Объект-карта { "1": "Готівка" }
      const vals = Object.values(o);
      if (vals.length && Object.keys(o).every(k => /^\d+$/.test(k))) return o;
    }
    return null;
  };
  const list = pickList(json);
  if (!list) return null;

  const toId = (v: unknown) => {
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  const toName = (o: Record<string, unknown>) => {
    for (const key of ['name', 'title', 'value', 'label', 'text']) {
      const v = o[key];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return null;
  };
  const toActive = (o: Record<string, unknown>) => {
    for (const key of ['active', 'isActive', 'enabled']) {
      if (key in o) return !['0', 'false', ''].includes(String(o[key]).toLowerCase());
    }
    return undefined;
  };

  const entries: Array<[unknown, unknown]> = Array.isArray(list)
    ? list.map(v => [v && typeof v === 'object' ? (v as Record<string, unknown>).id : undefined, v])
    : Object.entries(list);
  const out: SdDictionaryItem[] = [];
  for (const [rawId, v] of entries) {
    const id = toId(rawId);
    if (!id) continue;
    if (typeof v === 'string' && v.trim()) {
      out.push({ id, name: v.trim() });
    } else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      const name = toName(o);
      if (name) out.push({ id, name, active: toActive(o) });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Обновление заявки
// ---------------------------------------------------------------------------

/** Служба доставки для записи ТТН: data.<carrier>.ttn */
export type Carrier = 'novaposhta' | 'ukrposhta' | 'meest' | 'rozetka_delivery';

export function carrierFromProvider(provider: string | null | undefined): Carrier {
  const p = (provider ?? '').toLowerCase();
  if (p.includes('ukr')) return 'ukrposhta';
  if (p.includes('meest')) return 'meest';
  if (p.includes('rozetka')) return 'rozetka_delivery';
  return 'novaposhta';
}

export type OrderUpdateData = Record<string, unknown>;

/**
 * Обновляет заявку в SalesDrive. Передаются только изменяемые поля.
 * put:    PUT  /api/orders/{id}        {...поля в корне тела...}  - как в документации SalesDrive
 * legacy: POST /api/order/update/      {"id": 123, "data": {...}}
 * Важно: PUT с обёрткой {"data": {...}} SalesDrive принимает с ответом «успешно», но поля не меняет.
 * Город/отделение/адрес НП и Укрпошты по API менять нельзя (ограничение SalesDrive).
 */
export async function updateOrder(crmId: string | number, data: OrderUpdateData, opts: RequestOptions = {}): Promise<unknown> {
  if (!env.SALESDRIVE_API_KEY) throw new SalesDriveError('SALESDRIVE_API_KEY is not set');

  const legacy = env.SALESDRIVE_UPDATE_MODE === 'legacy';
  const endpoint = legacy ? '/api/order/update/' : `/api/orders/${encodeURIComponent(String(crmId))}`;
  const body = legacy ? { id: Number(crmId), data } : data;

  const slotId = await acquireSlot(legacy ? endpoint : '/api/orders/{id}', { operation: 'write', ...opts, crmId: String(crmId) });
  const started = Date.now();
  let outcome = 'error';
  let statusCode: number | null = null;

  try {
    const res = await fetch(new URL(endpoint, env.SALESDRIVE_URL), {
      method: legacy ? 'POST' : 'PUT',
      headers: {
        'X-Api-Key': env.SALESDRIVE_API_KEY,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(env.SALESDRIVE_TIMEOUT_MS)
    });
    statusCode = res.status;
    const text = await res.text();

    if (res.status === 429) throw new CrmRateLimitError('minute', new Date(Date.now() + 60_000));
    if (res.status === 401 || res.status === 403) {
      throw new SalesDriveError('SalesDrive: у ключа нет права «Заявки - редагування»', res.status, text.slice(0, 500));
    }
    if (res.status === 404) {
      throw new SalesDriveError(`SalesDrive: заявка ${crmId} не найдена`, res.status, text.slice(0, 500));
    }
    if (!res.ok) throw new SalesDriveError(`SalesDrive HTTP ${res.status}`, res.status, text.slice(0, 500));

    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      /* пустой/не-JSON ответ при 2xx считаем успехом */
    }
    // Ответ с ошибкой при HTTP 200: {success:false} / {status:"error"} / {message:"..."} без success
    if (json && (json.success === false || json.status === 'error' || (json.message && json.success === undefined && json.status !== 'success'))) {
      throw new SalesDriveError(`SalesDrive: ${String(json.message ?? json.error ?? 'update failed')}`, res.status, text.slice(0, 500));
    }
    outcome = 'ok';
    return json;
  } catch (err) {
    if (err instanceof SalesDriveError || err instanceof CrmRateLimitError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new SalesDriveError(`SalesDrive request failed: ${msg}`, statusCode ?? undefined);
  } finally {
    await completeSlot(slotId, statusCode, Date.now() - started, outcome);
  }
}

// ---------------------------------------------------------------------------
// Создание заявки: POST {SALESDRIVE_URL}/api/orders (тот же X-Api-Key, что и для чтения/обновления)
// ---------------------------------------------------------------------------

export interface CreateOrderProduct {
  /** ID товара в каталоге SalesDrive; если товара в каталоге нет - артикул */
  id: string;
  name: string;
  sku: string;
  costPerItem: number;
  amount: number;
}

/**
 * Создаёт заявку: POST /api/orders с ключом SALESDRIVE_API_KEY (как в документации SalesDrive).
 * getResultData: "1" - SalesDrive возвращает данные созданной заявки (нужен её ID, чтобы поставить статус).
 * Возвращает ID заявки или null, если SalesDrive его не вернул.
 */
export async function createOrder(products: CreateOrderProduct[], extra: Record<string, unknown> = {}, opts: RequestOptions = {}) {
  if (!env.SALESDRIVE_API_KEY) throw new SalesDriveError('SALESDRIVE_API_KEY не задан');
  const endpoint = '/api/orders';
  const slotId = await acquireSlot(endpoint, { operation: 'service', ...opts });
  let createdId: string | undefined;
  const started = Date.now();
  let outcome = 'error';
  let statusCode: number | null = null;
  try {
    const res = await fetch(new URL(endpoint, env.SALESDRIVE_URL), {
      method: 'POST',
      headers: { 'X-Api-Key': env.SALESDRIVE_API_KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ getResultData: '1', products, ...extra }),
      signal: AbortSignal.timeout(env.SALESDRIVE_TIMEOUT_MS)
    });
    statusCode = res.status;
    const text = await res.text();
    if (res.status === 429) throw new CrmRateLimitError('minute', new Date(Date.now() + 60_000));
    if (res.status === 401 || res.status === 403) {
      throw new SalesDriveError('SalesDrive: у ключа API нет права на создание заявок', res.status, text.slice(0, 500));
    }
    if (!res.ok) throw new SalesDriveError(`SalesDrive HTTP ${res.status}`, res.status, text.slice(0, 500));
    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      /* не JSON */
    }
    if (json && (json.success === false || json.status === 'error')) {
      throw new SalesDriveError(`SalesDrive: ${String(json.message ?? json.error ?? 'заявка не создана')}`, res.status, text.slice(0, 500));
    }
    // ID заявки: в разных версиях ответа - data.orderId / data.id / orderId / id
    const data = (json?.data && typeof json.data === 'object' ? json.data : {}) as Record<string, unknown>;
    const id = data.orderId ?? data.id ?? json?.orderId ?? json?.id ?? null;
    if (id != null) createdId = String(id);
    outcome = 'ok';
    return { crmId: id === null || id === undefined || id === '' ? null : String(id), raw: json };
  } catch (err) {
    if (err instanceof SalesDriveError || err instanceof CrmRateLimitError) throw err;
    throw new SalesDriveError(`SalesDrive request failed: ${err instanceof Error ? err.message : String(err)}`, statusCode ?? undefined);
  } finally {
    await completeSlot(slotId, statusCode, Date.now() - started, outcome, createdId);
  }
}
