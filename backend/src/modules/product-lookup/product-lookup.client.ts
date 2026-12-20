import { z } from 'zod';

import { env } from '@/config/env';

/**
 * Клиент плагина OpenCart «Product Lookup API» (база товаров).
 *
 * Запрос: POST JSON { by, q: [...] }, токен - заголовком X-Api-Token (не в адресе: адреса попадают в логи веб-сервера).
 * Поиск - точное совпадение. PRODUCT_LOOKUP_BY=auto (по умолчанию) - в два шага: сначала только по артикулу (sku),
 * а то, что по артикулу не нашлось, - повторно по модели (model). Так товар, у которого модель записана в артикуле
 * другого товара, не путается с ним (одновременный поиск по обоим полям давал два товара на одно значение).
 * Доп. поля плагина (например own_stock_qty) приходят в каждом товаре.
 */

export class ProductLookupError extends Error {
  constructor(
    message: string,
    /** Код ошибки плагина (token_invalid, too_many_items…) или network / timeout / bad_response */
    readonly code: string,
    readonly status?: number
  ) {
    super(message);
    this.name = 'ProductLookupError';
  }
}

const localized = z.union([z.record(z.string(), z.string().nullable()), z.string(), z.null()]).optional();

// Схема ответа - мягкая: лишние поля (доп. поля плагина) сохраняются, неожиданные типы чисел не роняют разбор
const productSchema = z
  .object({
    product_id: z.coerce.number().int(),
    sku: z.string().nullable().optional(),
    model: z.string().nullable().optional(),
    upc: z.string().nullable().optional(),
    status: z.union([z.boolean(), z.number(), z.string()]).optional(),
    name: localized,
    price: z.union([z.number(), z.string()]).nullable().optional(),
    special: z.union([z.number(), z.string()]).nullable().optional(),
    price_cost: z.unknown().optional(),
    price_rrc: z.unknown().optional(),
    dropprice: z.union([z.number(), z.string()]).nullable().optional(),
    quantity: z.union([z.number(), z.string()]).nullable().optional()
  })
  .passthrough();

const responseSchema = z.object({
  success: z.literal(true),
  by: z.string().optional(),
  results: z.array(
    z.object({
      query: z.coerce.string(),
      found: z.boolean(),
      products: z.array(productSchema)
    })
  )
});

const errorSchema = z.object({ success: z.literal(false), error: z.string().optional(), message: z.string().optional() });

export type BaseProductRaw = z.infer<typeof productSchema>;

/** Товар из базы в удобном виде */
export interface BaseProduct {
  productId: number;
  sku: string | null;
  model: string | null;
  name: string | null;
  active: boolean;
  /** Остаток на нашем складе (поле PRODUCT_LOOKUP_STOCK_FIELD); null - поля нет в ответе */
  ownStock: number | null;
  /** Наличие у поставщика (поле PRODUCT_LOOKUP_SUPPLIER_FIELD, по умолчанию quantity); null - поля нет */
  supplierStock: number | null;
  /** ID поставщика товара в базе (поле PRODUCT_LOOKUP_SUPPLIER_ID_FIELD, по умолчанию supplier_id); null - не указан */
  supplierId: number | null;
  price: number | null;
  dropprice: number | null;
  purchasePrice: number | null;
}

export function isConfigured(): boolean {
  return Boolean(env.PRODUCT_LOOKUP_URL && env.PRODUCT_LOOKUP_TOKEN);
}

function toNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/** Название: украинское, затем русское, затем любое */
function pickName(name: BaseProductRaw['name']): string | null {
  if (!name) return null;
  if (typeof name === 'string') return name;
  return name['uk-ua'] ?? name['ru-ru'] ?? Object.values(name).find(Boolean) ?? null;
}

/** Цена для контроля баланса в гривнах. Пропуски, нули и некорректные значения пропускаем.
 * price берём прямо из ответа, без акционной special, которую использует витрина. */
function purchasePrice(p: BaseProductRaw): number | null {
  for (const v of [p.price_cost, p.price_rrc, p.price]) {
    if (typeof v !== 'number' && typeof v !== 'string') continue;
    const text = String(v).trim().replace(',', '.');
    if (!/^\d+(?:\.\d+)?$/.test(text)) continue;
    const n = Number(text);
    if (n > 0 && n < 1e10) return n;
  }
  return null;
}

export function normalizeProduct(p: BaseProductRaw): BaseProduct {
  const stock = toNumber((p as Record<string, unknown>)[env.PRODUCT_LOOKUP_STOCK_FIELD]);
  const supplier = toNumber((p as Record<string, unknown>)[env.PRODUCT_LOOKUP_SUPPLIER_FIELD]);
  const supplierId = toNumber((p as Record<string, unknown>)[env.PRODUCT_LOOKUP_SUPPLIER_ID_FIELD]);
  return {
    productId: p.product_id,
    sku: p.sku?.trim() || null,
    model: p.model?.trim() || null,
    name: pickName(p.name),
    // status может прийти true / 1 / "1"; нет поля - считаем активным
    active: p.status === undefined ? true : p.status === true || p.status === 1 || p.status === '1',
    ownStock: stock === null ? null : Math.max(0, Math.floor(stock)),
    supplierStock: supplier === null ? null : Math.max(0, Math.floor(supplier)),
    // 0 / отрицательное - «не указан»
    supplierId: supplierId !== null && supplierId > 0 ? Math.floor(supplierId) : null,
    price: toNumber(p.special) ?? toNumber(p.price),
    purchasePrice: purchasePrice(p),
    dropprice: toNumber(p.dropprice)
  };
}

/**
 * Можно ли искать значение: плагин режет список по запятой, точке с запятой и переводу строки
 * и пропускает значения длиннее 128 символов - такой артикул найти нельзя.
 */
export function isSearchable(value: string): boolean {
  const v = value.trim();
  return v.length > 0 && v.length <= 128 && !/[\r\n,;]/.test(v);
}

async function request(values: string[], by: 'sku' | 'model'): Promise<Map<string, BaseProduct[]>> {
  let res: Response;
  try {
    res = await fetch(env.PRODUCT_LOOKUP_URL!, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Api-Token': env.PRODUCT_LOOKUP_TOKEN!
      },
      body: JSON.stringify({ by, q: values }),
      signal: AbortSignal.timeout(env.PRODUCT_LOOKUP_TIMEOUT_MS)
    });
  } catch (err) {
    const timeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new ProductLookupError(
      timeout ? `База товаров не ответила за ${env.PRODUCT_LOOKUP_TIMEOUT_MS} мс` : `Нет связи с базой товаров: ${(err as Error).message}`,
      timeout ? 'timeout' : 'network'
    );
  }

  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ProductLookupError(`База товаров вернула не JSON (HTTP ${res.status}): ${text.slice(0, 200)}`, 'bad_response', res.status);
  }

  const failed = errorSchema.safeParse(json);
  if (!res.ok || failed.success) {
    const code = failed.success ? (failed.data.error ?? `http_${res.status}`) : `http_${res.status}`;
    const message = failed.success ? (failed.data.message ?? code) : text.slice(0, 200);
    throw new ProductLookupError(`База товаров: ${message} (${code})`, code, res.status);
  }

  const parsed = responseSchema.safeParse(json);
  if (!parsed.success) {
    throw new ProductLookupError(`Неожиданный формат ответа базы товаров: ${z.prettifyError(parsed.error).slice(0, 300)}`, 'bad_response', res.status);
  }
  return new Map(parsed.data.results.map(r => [r.query, r.products.map(normalizeProduct)]));
}

/**
 * Найти товары по списку значений (артикулов / моделей). Дубликаты схлопываются,
 * запросы режутся пачками по PRODUCT_LOOKUP_BATCH (у плагина есть лимит «Макс. значений»).
 * Возвращает: значение → найденные товары (пустой массив - не найдено).
 */
export async function lookup(values: string[]): Promise<Map<string, BaseProduct[]>> {
  if (!isConfigured()) throw new ProductLookupError('База товаров не настроена (PRODUCT_LOOKUP_URL / PRODUCT_LOOKUP_TOKEN)', 'not_configured');
  const unique = [...new Set(values.map(v => v.trim()).filter(isSearchable))];
  const result = new Map<string, BaseProduct[]>();
  for (let i = 0; i < unique.length; i += env.PRODUCT_LOOKUP_BATCH) {
    const chunk = unique.slice(i, i + env.PRODUCT_LOOKUP_BATCH);
    const first: 'sku' | 'model' = env.PRODUCT_LOOKUP_BY === 'model' ? 'model' : 'sku';
    const part = await request(chunk, first);
    // Значение, которого нет в ответе, считаем ненайденным
    for (const v of chunk) result.set(v, part.get(v) ?? []);
    // auto: не найденное по артикулу - повторно по модели
    if (env.PRODUCT_LOOKUP_BY === 'auto') {
      const missing = chunk.filter(v => !result.get(v)!.length);
      if (missing.length) {
        const byModel = await request(missing, 'model');
        for (const v of missing) result.set(v, byModel.get(v) ?? []);
      }
    }
  }
  return result;
}
