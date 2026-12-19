import { env } from '@/config/env';
import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { HttpError } from '@/shared/errors/http-error';

// Справочник отделений Новой почты. Загружается целиком (getWarehouses постранично) раз в
// NOVAPOSHTA_SYNC_INTERVAL_HOURS и кнопкой в панели; хранится в np_warehouses.
// Шаблон берёт название отделения по коду из заявки (branchRef) из базы - как в списках отделений на сайтах поставщиков:
// «Пункт №931 (до 10 кг): вул. Петропавлівська, 22 (АЗК БРСМ)», «Пункт приймання-видачі (до 30 кг): вул. Центральна, 34а ...».
// По нему выбирается отделение, в том числе пункт без номера. В API НП при сборке плана идём только за отделением,
// которого ещё нет в базе (открылось после последней загрузки).

const NP_URL = 'https://api.novaposhta.ua/v2.0/json/';
const STATE_ID = 'novaposhta';
const TIMEOUT_MS = 30_000;
const PAGE_LIMIT = 500;
const MAX_PAGES = 400;
/** Меньше - ответ неполный: закрытые отделения не удаляем (в Украине их десятки тысяч) */
const MIN_TOTAL_FOR_CLEANUP = 1000;
/** Загрузка «зависла» (процесс упал) - через столько её можно запустить снова */
const STALE_RUN_MS = 2 * 3_600_000;
const TICK_MS = 10 * 60_000;
/** НП ограничивает частоту запросов («To many requests»): повторы с нарастающей паузой */
const RATE_LIMIT_RETRIES = 6;
const RATE_LIMIT_BASE_MS = 5_000;

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Ответ НП «слишком много запросов» (HTTP 429 или success:false с таким текстом) */
export class NpRateLimitError extends Error {}
const isRateLimitText = (t: string) => /too?\s*many\s*requests|rate\s*limit|ліміт|лимит/i.test(t);

type NpWarehouse = {
  Ref?: string;
  Number?: string | number;
  CityRef?: string;
  CityDescription?: string;
  CategoryOfWarehouse?: string;
  Description?: string;
};
type NpCityRaw = { Ref?: string; Description?: string; SettlementTypeDescription?: string; AreaDescription?: string };

/** Строка города, как в списках на сайтах: «Київ (місто) Київська область», «Томилівка (село) Київська область» */
export function cityLabel(c: { description: string; typeDescription?: string | null; areaDescription?: string | null } | null) {
  if (!c) return null;
  return [c.description, c.typeDescription ? `(${c.typeDescription})` : '', c.areaDescription ? `${c.areaDescription} область` : '']
    .filter(Boolean)
    .join(' ');
}

export function isLookupEnabled() {
  return env.NOVAPOSHTA_LOOKUP_ENABLED;
}

/**
 * Начало названия до первой кавычки или апострофа - для выбора строки в списке через XPath starts-with:
 * в XPath-строке в одинарных кавычках не может быть ни ', ни " (а в названиях бывают «маг. "Родинний Маркет"», «Кам'янська»)
 */
export function branchPrefix(name: string | null | undefined) {
  if (!name) return null;
  const cut = name.replace(/\s+/g, ' ').trim().split(/['"’ʼ`]/)[0]!.trimEnd();
  return cut || null;
}

/** Варианты апострофа, которые встречаются в названиях (Кам'янське, Кам’янське, Камʼянське) */
const APOSTROPHES = /[’ʼ‘`ʹ′]/g;

/** Строка как литерал XPath 1.0: с апострофом - через concat('Кам', "'", 'янське') */
export function xpathLiteral(text: string) {
  if (!text.includes("'")) return `'${text}'`;
  const parts = text.split("'").map(p => `'${p}'`);
  return `concat(${parts.join(`, "'", `)})`;
}

/**
 * Готовое условие XPath для [ ... ]: текст элемента начинается с / содержит значение.
 * Пробелы схлопываются, все варианты апострофа считаются одинаковыми (на сайте и в справочнике они бывают разные).
 * Пустое значение - false(): шаг ничего не найдёт и остановится, а не кликнет первую строку списка.
 */
export function xpathMatch(mode: 'starts' | 'contains', value: string | null | undefined) {
  const v = value?.replace(/\s+/g, ' ').trim().replace(APOSTROPHES, "'");
  if (!v) return 'false()';
  const node = `translate(normalize-space(.), "’ʼ‘\`ʹ′", "''''''")`;
  return `${mode === 'starts' ? 'starts-with' : 'contains'}(${node}, ${xpathLiteral(v)})`;
}

/**
 * Условие XPath для строки города в списке сайта - по частям, а не по всей строке: сайты пишут тёзок по-разному,
 * например Opt-Drop: «Десна (Вінницька обл.) (селище міського типу) Вінницька область», а у одиночных -
 * «Томилівка (село) Київська область». Условие: текст начинается с названия (дальше - пробел или конец),
 * содержит тип «(селище міського типу)» и область «Вінницька». Апостроф любого вида, пусто - false().
 */
export function xpathCityMatch(c: CityParts | null) {
  const norm = (v: string | null | undefined) => v?.replace(/\s+/g, ' ').trim().replace(APOSTROPHES, "'") || null;
  const name = norm(c?.description);
  if (!name) return 'false()';
  const node = `translate(normalize-space(.), "’ʼ‘\`ʹ′", "''''''")`;
  const parts = [`(${node} = ${xpathLiteral(name)} or starts-with(${node}, ${xpathLiteral(`${name} `)}))`];
  const type = norm(c?.typeDescription);
  if (type) parts.push(`contains(${node}, ${xpathLiteral(`(${type})`)})`);
  const area = norm(c?.areaDescription);
  if (area) parts.push(`contains(${node}, ${xpathLiteral(area)})`);
  return parts.join(' and ');
}

/** Запрос к API Новой почты */
async function npCall<T>(modelName: string, calledMethod: string, props: Record<string, string>): Promise<{ data: T[]; total: number | null }> {
  const res = await fetch(NP_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ apiKey: env.NOVAPOSHTA_API_KEY ?? '', modelName, calledMethod, methodProperties: { Language: 'UA', ...props } }),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (res.status === 429) throw new NpRateLimitError('Новая почта: слишком много запросов (HTTP 429)');
  if (!res.ok) throw new Error(`Новая почта: HTTP ${res.status}`);
  const body = (await res.json()) as { success?: boolean; data?: T[]; errors?: string[]; info?: { totalCount?: number } };
  if (body.success === false) {
    const text = (body.errors ?? []).join('; ') || 'ошибка';
    if (isRateLimitText(text)) throw new NpRateLimitError(`Новая почта: ${text}`);
    throw new Error(`Новая почта: ${text}`);
  }
  return { data: body.data ?? [], total: body.info?.totalCount ?? null };
}

const getWarehouses = (props: Record<string, string>) => npCall<NpWarehouse>('AddressGeneral', 'getWarehouses', props);
const getCities = (props: Record<string, string>) => npCall<NpCityRaw>('Address', 'getCities', props);

/** Страница справочника с повторами при лимите НП: пауза 5, 10, 20, 40... с */
async function getPage<T>(
  get: (p: Record<string, string>) => Promise<{ data: T[]; total: number | null }>,
  page: number,
  baseDelayMs = RATE_LIMIT_BASE_MS
) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await get({ Page: String(page), Limit: String(PAGE_LIMIT) });
    } catch (err) {
      if (!(err instanceof NpRateLimitError) || attempt >= RATE_LIMIT_RETRIES) throw err;
      const wait = baseDelayMs * 2 ** attempt;
      console.warn(`[novaposhta] лимит НП на странице ${page}, повтор через ${Math.round(wait / 1000)} с`);
      await sleep(wait);
    }
  }
}

const rowOf = (w: NpWarehouse) =>
  w.Ref && w.Description?.trim()
    ? {
        ref: w.Ref,
        number: w.Number != null && String(w.Number) !== '' ? String(w.Number) : null,
        cityRef: w.CityRef || null,
        cityName: w.CityDescription?.trim() || null,
        category: w.CategoryOfWarehouse || null,
        description: w.Description.trim()
      }
    : null;

/** Записать пачку отделений одним запросом (insert ... on conflict update) */
async function upsertPage(rows: NonNullable<ReturnType<typeof rowOf>>[], syncedAt: Date) {
  if (!rows.length) return;
  await prisma.$executeRaw`
    INSERT INTO np_warehouses (ref, number, city_ref, city_name, category, description, fetched_at, synced_at)
    SELECT r.ref, r.number, r.city_ref, r.city_name, r.category, r.description, ${syncedAt}, ${syncedAt}
      FROM jsonb_to_recordset(${JSON.stringify(
        rows.map(r => ({
          ref: r.ref,
          number: r.number,
          city_ref: r.cityRef,
          city_name: r.cityName,
          category: r.category,
          description: r.description
        }))
      )}::jsonb) AS r(ref text, number text, city_ref text, city_name text, category text, description text)
    ON CONFLICT (ref) DO UPDATE
       SET number = EXCLUDED.number, city_ref = EXCLUDED.city_ref, city_name = EXCLUDED.city_name,
           category = EXCLUDED.category, description = EXCLUDED.description,
           fetched_at = EXCLUDED.fetched_at, synced_at = EXCLUDED.synced_at`;
}

/**
 * Загрузить справочник целиком. Один запуск за раз (флаг в np_sync_state, атомарно): параллельный вызов получит 409.
 * Отделения, которых нет в полной загрузке, удаляются (закрыты) - только если загрузка полная и большая.
 */
export async function syncDirectory() {
  return runClaimed(await claimRun());
}

/** Занять загрузку (атомарно): уже идёт - 409 */
async function claimRun() {
  await prisma.npSyncState.upsert({ where: { id: STATE_ID }, create: { id: STATE_ID }, update: {} });
  const startedAt = new Date();
  const { count } = await prisma.npSyncState.updateMany({
    where: { id: STATE_ID, OR: [{ isRunning: false }, { startedAt: { lt: new Date(Date.now() - STALE_RUN_MS) } }] },
    data: { isRunning: true, startedAt }
  });
  if (!count) throw HttpError.conflict('Справочник Новой почты уже загружается');
  return startedAt;
}

/** Для тестов: короткая пауза повтора */
let testRetryBaseMs: number | null = null;
export function setRetryBaseForTests(ms: number | null) {
  testRetryBaseMs = ms;
}

async function runClaimed(startedAt: Date) {
  try {
    // Отделения, потом населённые пункты - теми же страницами и паузами
    const wh = await loadAll(getWarehouses, async data => {
      const rows = data.map(rowOf).filter((r): r is NonNullable<typeof r> => r !== null);
      await upsertPage(rows, startedAt);
      return rows.length;
    });
    const ct = await loadAll(getCities, async data => {
      const rows = data
        .filter(c => c.Ref && c.Description?.trim())
        .map(c => ({
          ref: c.Ref!,
          description: c.Description!.trim(),
          type_description: c.SettlementTypeDescription?.trim() || null,
          area_description: c.AreaDescription?.trim() || null
        }));
      if (rows.length) {
        await prisma.$executeRaw`
          INSERT INTO np_cities (ref, description, type_description, area_description, fetched_at, synced_at)
          SELECT r.ref, r.description, r.type_description, r.area_description, ${startedAt}, ${startedAt}
            FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
                 AS r(ref text, description text, type_description text, area_description text)
          ON CONFLICT (ref) DO UPDATE
             SET description = EXCLUDED.description, type_description = EXCLUDED.type_description,
                 area_description = EXCLUDED.area_description, fetched_at = EXCLUDED.fetched_at, synced_at = EXCLUDED.synced_at`;
      }
      return rows.length;
    });

    const total = wh.saved;
    const citiesTotal = ct.saved;

    // Закрытые отделения и упразднённые пункты удаляем, только если загрузка полная: получено столько, сколько НП
    // заявила (totalCount), и не меньше MIN_TOTAL_FOR_CLEANUP. Иначе старые записи остаются (лучше лишнее, чем потерянное)
    const stale = { OR: [{ syncedAt: { lt: startedAt } }, { syncedAt: null, fetchedAt: { lt: startedAt } }] };
    const removed = wh.cleanup ? (await prisma.npWarehouse.deleteMany({ where: stale })).count : 0;
    const citiesRemoved = ct.cleanup ? (await prisma.npCity.deleteMany({ where: stale })).count : 0;
    const incomplete = [
      !wh.complete && `отделения: получено ${total}${wh.expected !== null ? ` из ${wh.expected}` : ''}`,
      !ct.complete && `населённые пункты: получено ${citiesTotal}${ct.expected !== null ? ` из ${ct.expected}` : ''}`
    ].filter(Boolean);
    const warning = incomplete.length ? `Загрузка неполная (${incomplete.join('; ')}) - старые записи не удалялись` : null;
    await prisma.npSyncState.update({
      where: { id: STATE_ID },
      data: {
        isRunning: false,
        lastSuccessAt: new Date(),
        lastError: warning,
        lastErrorAt: warning ? new Date() : null,
        total,
        citiesTotal,
        removed,
        citiesRemoved
      }
    });
    if (warning) console.warn(`[novaposhta] ${warning}`);
    console.log(
      `[novaposhta] справочник загружен: ${total} отделений, ${citiesTotal} населённых пунктов, удалено: ${removed} отделений, ${citiesRemoved} пунктов`
    );
    return { total, citiesTotal, removed, citiesRemoved };
  } catch (err) {
    const message = (err as Error).message.slice(0, 500);
    await prisma.npSyncState.update({
      where: { id: STATE_ID },
      data: { isRunning: false, lastError: message, lastErrorAt: new Date() }
    });
    throw new HttpError(502, `Не удалось загрузить справочник Новой почты: ${message}`);
  }
}

/** Все страницы справочника: пауза между страницами, повтор при лимите; save - записать страницу, вернуть сколько записано */
async function loadAll<T>(
  get: (p: Record<string, string>) => Promise<{ data: T[]; total: number | null }>,
  save: (data: T[]) => Promise<number>
) {
  let saved = 0;
  let received = 0;
  let expected: number | null = null;
  let ended = false;
  for (let page = 1; page <= MAX_PAGES; page++) {
    // Пауза между страницами - чтобы не упираться в лимит НП
    if (page > 1 && env.NOVAPOSHTA_PAGE_DELAY_MS) await sleep(env.NOVAPOSHTA_PAGE_DELAY_MS);
    const { data, total } = await getPage(get, page, testRetryBaseMs ?? RATE_LIMIT_BASE_MS);
    if (total !== null) expected = total;
    received += data.length;
    saved += await save(data);
    if (data.length < PAGE_LIMIT || (expected !== null && page * PAGE_LIMIT >= expected)) {
      ended = true;
      break;
    }
  }
  // Полная: дошли до конца списка и получили не меньше, чем НП заявила (totalCount)
  const complete = ended && (expected === null || received >= expected);
  // Удалять старые записи - только после полной загрузки и при большом ответе (защита от пустого / урезанного ответа)
  const cleanup = complete && received >= MIN_TOTAL_FOR_CLEANUP;
  return { saved, expected, complete, cleanup };
}

/**
 * Строка города по коду из заявки («Київ (місто) Київська область»). Из справочника в базе;
 * нет в базе - один запрос к НП. null - не нашли (шаблон тогда выбирает город по названию).
 */
export async function cityLabelByRef(cityRef: string | null | undefined) {
  return cityLabel(await cityByRef(cityRef));
}

type CityParts = { description: string; typeDescription: string | null; areaDescription: string | null };

/** Населённый пункт по коду из заявки: из справочника в базе; нет в базе - один запрос к НП. null - не нашли */
export async function cityByRef(cityRef: string | null | undefined): Promise<CityParts | null> {
  if (!cityRef) return null;
  const row = await prisma.npCity.findUnique({ where: { ref: cityRef } });
  if (row) return row;
  if (!isLookupEnabled()) return null;
  try {
    const c = (await getCities({ Ref: cityRef, Limit: '5', Page: '1' })).data.find(x => x.Ref === cityRef);
    if (!c?.Description?.trim()) return null;
    const r = {
      ref: cityRef,
      description: c.Description.trim(),
      typeDescription: c.SettlementTypeDescription?.trim() || null,
      areaDescription: c.AreaDescription?.trim() || null
    };
    await prisma.npCity.upsert({ where: { ref: cityRef }, create: r, update: { ...r, fetchedAt: new Date() } });
    return r;
  } catch (err) {
    console.warn(`[novaposhta] город ${cityRef}: ${(err as Error).message}`);
    return null;
  }
}

/**
 * Название отделения по коду из заявки. Из справочника в базе; нет в базе (новое отделение) - один запрос к НП по коду.
 * null - не нашли или НП недоступна (шаблон тогда ищет по номеру). Ошибки НП не роняют сборку плана.
 */
export async function branchName(input: { branchRef: string | null; cityRef?: string | null; number?: string | null }) {
  const { branchRef } = input;
  if (!branchRef) return null;
  const row = await prisma.npWarehouse.findUnique({ where: { ref: branchRef }, select: { description: true } });
  if (row) return row.description;
  if (!isLookupEnabled()) return null;
  try {
    const hit = (await getWarehouses({ Ref: branchRef, Limit: '5', Page: '1' })).data.find(w => w.Ref === branchRef);
    const r = hit && rowOf(hit);
    if (!r) return null;
    await prisma.npWarehouse.upsert({ where: { ref: r.ref }, create: r, update: { ...r, fetchedAt: new Date() } });
    return r.description;
  } catch (err) {
    console.warn(`[novaposhta] отделение ${branchRef}: ${(err as Error).message}`);
    return null;
  }
}

/** Запустить загрузку в фоне (кнопка в панели). Уже идёт - 409; ошибка загрузки - в состоянии (lastError) */
export async function startSync() {
  // Занимаем до ответа - повторное нажатие сразу получит 409
  const startedAt = await claimRun();
  void runClaimed(startedAt).catch(err => console.warn('[novaposhta]', (err as Error).message));
  return { started: true };
}

/** Для панели: состояние справочника */
export async function status() {
  const [state, count, citiesCount] = await Promise.all([
    prisma.npSyncState.findUnique({ where: { id: STATE_ID } }),
    prisma.npWarehouse.count(),
    prisma.npCity.count()
  ]);
  const hours = env.NOVAPOSHTA_SYNC_INTERVAL_HOURS;
  return {
    enabled: isLookupEnabled(),
    hasApiKey: Boolean(env.NOVAPOSHTA_API_KEY),
    intervalHours: hours,
    count,
    citiesCount,
    isRunning: state?.isRunning ?? false,
    startedAt: state?.startedAt ?? null,
    lastSuccessAt: state?.lastSuccessAt ?? null,
    lastError: state?.lastError ?? null,
    lastErrorAt: state?.lastErrorAt ?? null,
    lastTotal: state?.total ?? 0,
    lastCitiesTotal: state?.citiesTotal ?? 0,
    lastRemoved: state?.removed ?? 0,
    lastCitiesRemoved: state?.citiesRemoved ?? 0,
    nextAt:
      hours > 0 && state?.lastSuccessAt ? new Date(state.lastSuccessAt.getTime() + hours * 3_600_000) : null
  };
}

/** Для панели: поиск отделения по коду, номеру, городу или тексту названия - что получит шаблон */
export async function search(q: string, limit = 20) {
  const s = q.trim();
  if (!s) return [];
  const words = s.split(/\s+/).filter(Boolean).slice(0, 5);
  return prisma.npWarehouse.findMany({
    where: {
      OR: [
        { ref: s },
        { cityRef: s },
        { AND: words.map(w => ({ OR: [{ description: { contains: w, mode: Prisma.QueryMode.insensitive } }, { cityName: { contains: w, mode: Prisma.QueryMode.insensitive } }, { number: w }] })) }
      ]
    },
    orderBy: [{ cityName: 'asc' }, { description: 'asc' }],
    take: limit,
    select: { ref: true, number: true, cityName: true, cityRef: true, category: true, description: true }
  });
}

// --- Таймер: раз в 10 минут смотрим, пора ли загрузить справочник ---
let timer: NodeJS.Timeout | null = null;
let stopped = true;

async function tick() {
  try {
    const hours = env.NOVAPOSHTA_SYNC_INTERVAL_HOURS;
    if (isLookupEnabled() && hours > 0) {
      const state = await prisma.npSyncState.findUnique({ where: { id: STATE_ID } });
      const due = !state?.lastSuccessAt || state.lastSuccessAt.getTime() < Date.now() - hours * 3_600_000;
      // После ошибки - не чаще раза в час
      const recentError = state?.lastErrorAt && state.lastErrorAt.getTime() > Date.now() - 3_600_000;
      if (due && !recentError && !state?.isRunning) await syncDirectory().catch(err => console.warn('[novaposhta]', (err as Error).message));
    }
  } catch (err) {
    console.error('[novaposhta] tick failed', err);
  } finally {
    if (!stopped) timer = setTimeout(tick, TICK_MS);
  }
}

export function startNpDirectorySync() {
  stopped = false;
  // Первый запуск - через минуту после старта сервиса
  timer = setTimeout(tick, 60_000);
}

export function stopNpDirectorySync() {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = null;
}
