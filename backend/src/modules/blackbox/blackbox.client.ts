import { env } from '@/config/env';

/**
 * Клиент BlackBox API v1 (blackbox.net.ua) - поиск покупателя в чёрном списке по телефону.
 *
 * Запрос: GET {BLACKBOX_URL}?data={"id":…,"params":{"phonenumber":"0XXXXXXXXX","api_key":"…"}}
 * (другого способа передать ключ API v1 не поддерживает - он оказывается в адресе; сервис этот адрес не логирует).
 *
 * Ответы (официальная документация описывает только обёртку; состав data взят из модуля zBlackBox для OpenCart):
 *   найден      → { success: true, request_id, data: { phone_formatted, fios: [...], tracks: [{date, city, warehouse, type, cost, comment}] }, count_query }
 *   не найден   → { success: "Client not found", count_query? }
 *   ошибка      → { error: { code: 101…105, message } }
 * Разбор терпимый: неизвестные поля игнорируются, data может прийти массивом.
 */

export class BlackboxError extends Error {
  constructor(
    message: string,
    /** Код BlackBox (101 - параметры, 102 - ключ, 103 - нет телефона, 104 - закончились запросы, 105 - сервер) или network/timeout/bad_response */
    readonly code: string
  ) {
    super(message);
    this.name = 'BlackboxError';
  }
}

const ERROR_TEXT: Record<string, string> = {
  '101': 'неправильные параметры запроса',
  '102': 'неверный ключ API',
  '103': 'нет телефона или ФИО',
  '104': 'закончились запросы',
  '105': 'сбой на их сервере, повторите позже',
  // API v2 (добавление отзыва)
  '151': 'заполнены не все обязательные поля или поле с неправильным значением',
  '152': 'эта накладная уже есть в базе BlackBox',
  '153': 'статус накладной не подходит (BlackBox принимает возвраты, которые покупатель не забрал)',
  '154': 'BlackBox не нашёл накладную - проверьте номер ТТН и службу доставки'
};

/** Запись о невыкупе */
export interface BlackboxTrack {
  date: string | null;
  city: string | null;
  warehouse: string | null;
  /** Служба доставки (как пишет BlackBox) */
  type: string | null;
  /** Убытки продавца, грн */
  cost: number | null;
  comment: string | null;
}

export interface BlackboxResult {
  found: boolean;
  phone: string | null;
  names: string[];
  tracks: BlackboxTrack[];
  totalCost: number;
  /** Сколько запросов к BlackBox осталось (если вернул) */
  queriesLeft: number | null;
}

export function isConfigured(): boolean {
  return Boolean(env.BLACKBOX_API_KEY);
}

/** Телефон в формате BlackBox: 0XXXXXXXXX (10 цифр, украинский номер без 38) */
export function toBlackboxPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = raw.replace(/\D/g, '');
  if (d.startsWith('380') && d.length === 12) d = d.slice(2);
  else if (d.length === 9) d = `0${d}`;
  return /^0\d{9}$/.test(d) ? d : null;
}

const str = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v).trim() || null);
const num = (v: unknown) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(',', '.').replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : null;
};

function parseTrack(t: unknown): BlackboxTrack {
  const o = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>;
  return {
    date: str(o.date),
    city: str(o.city),
    warehouse: str(o.warehouse),
    type: str(o.type),
    cost: num(o.cost),
    comment: str(o.comment)
  };
}

/** Разбор успешного ответа (экспортирован для тестов) */
export function parseResponse(json: unknown): BlackboxResult {
  const r = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  const queriesLeft = num(r.count_query);

  if (r.error && typeof r.error === 'object') {
    const e = r.error as Record<string, unknown>;
    const code = String(e.code ?? 'unknown');
    // Текст BlackBox приходит по-английски («Server error») - показываем свой, а их - в скобках, если он другой
    const own = ERROR_TEXT[code];
    const theirs = str(e.message);
    throw new BlackboxError(`BlackBox: ${own ?? theirs ?? 'ошибка'}${own && theirs ? ` («${theirs}»)` : ''} (код ${code})`, code);
  }
  // «Не найден» приходит как success: "Client not found" (или пустой data)
  const notFound = typeof r.success === 'string' && /not\s*found/i.test(r.success);
  const raw = Array.isArray(r.data) ? r.data : r.data ? [r.data] : [];
  if (r.success === undefined || notFound || !raw.length) {
    if (r.success === undefined) throw new BlackboxError('Неожиданный ответ BlackBox (нет success/error)', 'bad_response');
    return { found: false, phone: null, names: [], tracks: [], totalCost: 0, queriesLeft };
  }

  const entries = raw.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object');
  const tracks = entries.flatMap(e => (Array.isArray(e.tracks) ? e.tracks.map(parseTrack) : []));
  const names = [...new Set(entries.flatMap(e => (Array.isArray(e.fios) ? e.fios.map(str) : [str(e.fio)])).filter((x): x is string => Boolean(x)))];
  return {
    found: true,
    phone: str(entries[0]?.phone_formatted) ?? str(entries[0]?.phone),
    names,
    // Записи без списка tracks всё равно означают «есть в базе» - считаем как один невыкуп
    tracks,
    totalCost: tracks.reduce((s, t) => s + (t.cost ?? 0), 0),
    queriesLeft
  };
}

let requestSeq = 1;

/** Проверить телефон в BlackBox */
export async function checkPhone(phone: string): Promise<BlackboxResult> {
  if (!isConfigured()) throw new BlackboxError('BlackBox не настроен (BLACKBOX_API_KEY)', 'not_configured');
  const payload = { id: String(requestSeq++), params: { phonenumber: phone, api_key: env.BLACKBOX_API_KEY } };
  const url = `${env.BLACKBOX_URL}?data=${encodeURIComponent(JSON.stringify(payload))}`;

  let res: Response;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(env.BLACKBOX_TIMEOUT_MS) });
  } catch (err) {
    const timeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    // Сообщение без адреса запроса: в нём ключ API
    throw new BlackboxError(timeout ? `BlackBox не ответил за ${env.BLACKBOX_TIMEOUT_MS} мс` : 'Нет связи с BlackBox', timeout ? 'timeout' : 'network');
  }
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new BlackboxError(`BlackBox вернул не JSON (HTTP ${res.status})`, 'bad_response');
  }
  return parseResponse(json);
}

// ---------------------------------------------------------------------------
// API v2: добавить отзыв о покупателе (method=add)
// ---------------------------------------------------------------------------

/** Служба доставки в BlackBox: 1 - Нова пошта, 4 - Delivery (других BlackBox не принимает) */
export type TrackType = 1 | 4;

export interface AddRecordInput {
  /** 0XXXXXXXXX */
  phone: string;
  ttn: string;
  lastName: string;
  firstName?: string | null;
  typeTrack: TrackType;
  comment?: string | null;
  city?: string | null;
  /** Дата отправки, ДД.ММ.ГГГГ */
  date?: string | null;
  /** Убытки, грн */
  cost?: number | null;
}

/**
 * POST {BLACKBOX_URL_V2} формой: id, api_key, method=add, phonenumber, ttn, last_name, first_name, type_track,
 * comment, city, date, cost. Ответ: { success, request_id, count_query } или { error: { code: 151..154 } }.
 */
export async function addRecord(input: AddRecordInput): Promise<{ requestId: string | null; queriesLeft: number | null }> {
  if (!isConfigured()) throw new BlackboxError('BlackBox не настроен (BLACKBOX_API_KEY)', 'not_configured');
  const form = new URLSearchParams({
    id: String(requestSeq++),
    api_key: env.BLACKBOX_API_KEY!,
    method: 'add',
    phonenumber: input.phone,
    ttn: input.ttn,
    last_name: input.lastName,
    type_track: String(input.typeTrack)
  });
  if (input.firstName) form.set('first_name', input.firstName);
  if (input.comment) form.set('comment', input.comment);
  if (input.city) form.set('city', input.city);
  if (input.date) form.set('date', input.date);
  if (input.cost !== null && input.cost !== undefined) form.set('cost', String(input.cost));

  let res: Response;
  try {
    res = await fetch(env.BLACKBOX_URL_V2, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: form.toString(),
      signal: AbortSignal.timeout(env.BLACKBOX_TIMEOUT_MS)
    });
  } catch (err) {
    const timeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new BlackboxError(timeout ? `BlackBox не ответил за ${env.BLACKBOX_TIMEOUT_MS} мс` : 'Нет связи с BlackBox', timeout ? 'timeout' : 'network');
  }
  const text = await res.text();
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new BlackboxError(`BlackBox вернул не JSON (HTTP ${res.status})`, 'bad_response');
  }
  if (json.error && typeof json.error === 'object') {
    const e = json.error as Record<string, unknown>;
    const code = String(e.code ?? 'unknown');
    const own = ERROR_TEXT[code];
    const theirs = str(e.message);
    throw new BlackboxError(`BlackBox: ${own ?? theirs ?? 'ошибка'}${own && theirs ? ` («${theirs}»)` : ''} (код ${code})`, code);
  }
  if (json.success !== true) throw new BlackboxError('Неожиданный ответ BlackBox (нет success)', 'bad_response');
  return { requestId: str(json.request_id), queriesLeft: num(json.count_query) };
}
