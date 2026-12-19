import { env } from '@/config/env';
import { Prisma } from '@/generated/prisma/client';
import { HttpError } from '@/shared/errors/http-error';
import { prisma } from '@/lib/prisma';
import { blindIndex, decryptJson, decryptOpt, encryptJson } from '@/lib/crypto';
import * as tickets from '@/modules/tickets/tickets.service';
import * as settings from '@/modules/settings/settings.service';
import { dropReason, holdForDecision, reasonTicketKey } from '@/modules/orders/decision-reasons';

import { BlackboxError, type BlackboxResult, type BlackboxTrack, checkPhone, isConfigured, toBlackboxPhone } from './blackbox.client';

/**
 * Проверка покупателя по чёрному списку BlackBox перед выдачей задания BAS.
 *
 * Ключ API - в env (BLACKBOX_API_KEY), всё остальное - в настройках панели (группа `blackbox`, settings.service).
 *
 * Цикл (фоновый, каждые BLACKBOX_INTERVAL_SEC и сразу после синхронизации с CRM):
 *   1. Берём задания NEW / AWAITING_DECISION с пустым buyer_checked_at (пока пусто - BAS их не получает).
 *   2. Проверяем телефон получателя и телефон покупателя (если отличается). Режим recheck:
 *      EVERY_ORDER - по каждому заказу новый запрос; PERIOD - ответ по телефону берётся из кэша periodHours.
 *   3. Считаем невыкупы (за последние lookbackMonths месяцев) и сумму убытков:
 *      не найден → CLEAN; найден, но ниже порога → NOTICE (пометка, без задержки);
 *      порог достигнут (невыкупов ≥ holdMinTracks или убытков ≥ holdMinLoss) → FLAGGED + тикет;
 *      при action=HOLD задание уходит в AWAITING_DECISION с причиной BUYER_RISK и ждёт оператора.
 *   4. Нет телефона, номер не украинский, заказ без наложенного платежа (scope=COD) → SKIPPED.
 * BlackBox недоступен - задание ждёт с паузами (backoff) и тикетом; оператор может пропустить проверку вручную.
 */

export { isConfigured };
export type BlackboxSettings = settings.SettingValue<'blackbox'>;

/** Проверка работает: ключ задан в env и проверка включена в настройках */
export async function isActive(): Promise<boolean> {
  return isConfigured() && (await settings.get('blackbox')).enabled;
}

const DOWN_TICKET_KEY = 'blackbox:down';
const LOW_TICKET_KEY = 'blackbox:low-queries';
const buyerTicketKey = (orderId: number) => reasonTicketKey(orderId, 'BUYER_RISK');

/** CLEAN - не найден; NOTICE - найден, но ниже порога; FLAGGED - порог достигнут; SKIPPED - не проверялся */
export type BuyerRisk = 'CLEAN' | 'NOTICE' | 'FLAGGED' | 'SKIPPED';

const state = {
  lastRunAt: null as Date | null,
  lastSuccessAt: null as Date | null,
  lastError: null as string | null,
  lastChecked: 0,
  lastFlagged: 0,
  queriesLeft: null as number | null,
  requests: 0,
  cacheHits: 0,
  consecutiveFailures: 0
};

function backoffMs(attempt: number) {
  const steps = [30, 60, 120, 300, 600];
  return (steps[attempt - 1] ?? 900) * 1000;
}

// ---------------------------------------------------------------------------
// Отчёт по заданию (хранится зашифрованным - в нём ФИО и телефоны)
// ---------------------------------------------------------------------------

export interface PhoneReport {
  /** Чей телефон: получатель / покупатель */
  role: 'recipient' | 'customer';
  phone: string;
  found: boolean;
  names: string[];
  tracks: BlackboxTrack[];
  totalCost: number;
  /** Ответ взят из кэша (запрос к BlackBox не тратился) */
  cached: boolean;
  checkedAt: string;
}

export interface BuyerReport {
  phones: PhoneReport[];
  /** Невыкупов и убытков с учётом срока lookbackMonths - по ним сравнивается порог */
  tracks: number;
  totalCost: number;
  /** Всего записей в BlackBox (за всё время) */
  allTracks?: number;
  /** Порог на момент проверки - чтобы было видно, почему задание задержано */
  rule?: { holdMinTracks: number; holdMinLoss: number; lookbackMonths: number; action: 'HOLD' | 'FLAG' };
  /** Почему проверка пропущена (для SKIPPED) */
  skipReason?: string;
}

/** Сколько невыкупов в ответе: запись без списка tracks - всё равно «есть в базе», считаем как один */
const trackCount = (r: { found: boolean; tracks: unknown[] }) => (r.found ? Math.max(1, r.tracks.length) : 0);

/** Дата записи BlackBox: 2025-09-14, 14.09.2025, 2025-09-14 12:00. Не разобрали - null */
export function parseTrackDate(v: string | null): Date | null {
  if (!v) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  const ua = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(v);
  const d = iso ? new Date(Date.UTC(+iso[1]!, +iso[2]! - 1, +iso[3]!)) : ua ? new Date(Date.UTC(+ua[3]!, +ua[2]! - 1, +ua[1]!)) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
}

/**
 * Невыкупы и убытки, которые учитываются порогом: только за последние lookbackMonths месяцев.
 * Запись без даты (или с неразборчивой датой) учитывается всегда - консервативно.
 */
export function countRecent(phones: Pick<PhoneReport, 'found' | 'tracks' | 'totalCost'>[], lookbackMonths: number, now = new Date()) {
  const from = lookbackMonths ? new Date(now.getTime() - lookbackMonths * 30.44 * 86_400_000) : null;
  let tracks = 0;
  let totalCost = 0;
  for (const p of phones) {
    if (!p.found) continue;
    if (!p.tracks.length) {
      // «Есть в базе» без списка записей - один невыкуп неизвестной даты
      tracks += 1;
      totalCost += p.totalCost;
      continue;
    }
    for (const t of p.tracks) {
      const d = parseTrackDate(t.date);
      if (from && d && d < from) continue;
      tracks += 1;
      totalCost += t.cost ?? 0;
    }
  }
  return { tracks, totalCost };
}

/** Решение по отчёту (экспортировано для тестов) */
export function riskOf(report: BuyerReport, cfg: Pick<BlackboxSettings, 'holdMinTracks' | 'holdMinLoss'>): BuyerRisk {
  if (report.skipReason) return 'SKIPPED';
  const reached = report.tracks >= cfg.holdMinTracks || (cfg.holdMinLoss > 0 && report.totalCost >= cfg.holdMinLoss);
  if (reached && report.tracks > 0) return 'FLAGGED';
  return report.phones.some(p => p.found) ? 'NOTICE' : 'CLEAN';
}

/** Наложенный платёж: к оплате больше, чем предоплата. Сумма неизвестна - считаем наложкой (проверяем) */
export function isCashOnDelivery(o: { paymentAmount: Prisma.Decimal | null; prepaymentAmount: Prisma.Decimal | null }) {
  // TODO(review): если в SalesDrive предоплата не заполняется, а наложка определяется способом оплаты - уточнить признак
  if (o.paymentAmount === null) return true;
  return Number(o.paymentAmount) - Number(o.prepaymentAmount ?? 0) > 0.009;
}

// ---------------------------------------------------------------------------
// Кэш по телефону
// ---------------------------------------------------------------------------

const cacheKey = (phone: string) => blindIndex(`blackbox:${phone}`)!;

async function fromCache(phone: string, maxAgeHours: number): Promise<BlackboxResult | null> {
  if (!maxAgeHours) return null;
  const row = await prisma.buyerCheck.findUnique({ where: { phoneHash: cacheKey(phone) } });
  if (!row || row.checkedAt.getTime() < Date.now() - maxAgeHours * 3_600_000) return null;
  const r = decryptJson<BlackboxResult>(row.report);
  return r ?? { found: row.found, phone, names: [], tracks: [], totalCost: Number(row.totalCost ?? 0), queriesLeft: null };
}

async function toCache(phone: string, r: BlackboxResult) {
  const data = {
    found: r.found,
    tracks: trackCount(r),
    totalCost: r.totalCost,
    report: encryptJson({ ...r, queriesLeft: null }),
    checkedAt: new Date()
  };
  await prisma.buyerCheck.upsert({ where: { phoneHash: cacheKey(phone) }, create: { phoneHash: cacheKey(phone), ...data }, update: data });
}

/** Проверить телефон: кэш (не старше cacheHours; 0 - без кэша) → BlackBox */
async function lookupPhone(phone: string, cacheHours: number): Promise<{ result: BlackboxResult; cached: boolean }> {
  const hit = cacheHours ? await fromCache(phone, cacheHours) : null;
  if (hit) {
    state.cacheHits++;
    return { result: hit, cached: true };
  }
  const result = await checkPhone(phone);
  state.requests++;
  await toCache(phone, result);
  await onQueriesLeft(result.queriesLeft);
  return { result, cached: false };
}

// ---------------------------------------------------------------------------
// Фоновая проверка
// ---------------------------------------------------------------------------

const dueWhere = (now: Date): Prisma.OrderWhereInput => ({
  taskStatus: { in: ['NEW', 'AWAITING_DECISION'] },
  buyerCheckedAt: null,
  refusedAt: null,
  OR: [{ buyerCheckNextAt: null }, { buyerCheckNextAt: { lte: now } }]
});

const orderSelect = {
  id: true,
  originalId: true,
  recipientPhone: true,
  paymentAmount: true,
  prepaymentAmount: true,
  buyerCheckAttempts: true,
  customer: { select: { phone: true } }
} satisfies Prisma.OrderSelect;

type CheckedOrder = Prisma.OrderGetPayload<{ select: typeof orderSelect }>;

export async function runDue(limit = 50): Promise<number> {
  if (!(await isActive())) return 0;
  const ids = await prisma.order.findMany({ where: dueWhere(new Date()), select: { id: true }, orderBy: { id: 'asc' }, take: limit });
  return ids.length ? checkOrders(ids.map(o => o.id)) : 0;
}

/** Проверить задания. Возвращает число проверенных */
export async function checkOrders(ids: number[], opts: { useCache?: boolean } = {}): Promise<number> {
  const orders = await prisma.order.findMany({
    where: { id: { in: ids }, taskStatus: { in: ['NEW', 'AWAITING_DECISION'] }, buyerCheckedAt: null },
    select: orderSelect,
    orderBy: { id: 'asc' }
  });
  if (!orders.length) return 0;
  state.lastRunAt = new Date();
  // Настройки - одни на весь прогон
  const cfg = await settings.get('blackbox');
  // EVERY_ORDER - по каждому заказу свежий запрос; PERIOD - ответ по телефону живёт periodHours
  const cacheHours = opts.useCache === false || cfg.recheck === 'EVERY_ORDER' ? 0 : cfg.periodHours;
  let checked = 0;
  let flagged = 0;

  for (let i = 0; i < orders.length; i++) {
    const o = orders[i]!;
    let report: BuyerReport;
    try {
      report = await buildReport(o, cfg, cacheHours);
    } catch (err) {
      // BlackBox недоступен / закончились запросы - эти и оставшиеся задания ждут повтора
      await onFailure(orders.slice(i), err);
      break;
    }
    await onSuccess();
    if (await applyResult(o, report, cfg)) flagged++;
    checked++;
  }
  state.lastChecked = checked;
  state.lastFlagged = flagged;
  return checked;
}

/** Телефоны заказа в формате BlackBox: получатель, затем покупатель (если отличается) */
function phonesOf(o: CheckedOrder): { role: PhoneReport['role']; phone: string }[] {
  const out: { role: PhoneReport['role']; phone: string }[] = [];
  const recipient = toBlackboxPhone(decryptOpt(o.recipientPhone));
  const customer = toBlackboxPhone(decryptOpt(o.customer.phone));
  if (recipient) out.push({ role: 'recipient', phone: recipient });
  if (customer && customer !== recipient) out.push({ role: 'customer', phone: customer });
  return out;
}

async function buildReport(o: CheckedOrder, cfg: BlackboxSettings, cacheHours: number): Promise<BuyerReport> {
  if (cfg.scope === 'COD' && !isCashOnDelivery(o)) {
    return { phones: [], tracks: 0, totalCost: 0, skipReason: 'Заказ без наложенного платежа (проверяются только наложки)' };
  }
  const phones = phonesOf(o);
  if (!phones.length) return { phones: [], tracks: 0, totalCost: 0, skipReason: 'В заявке нет украинского номера телефона' };

  const reports: PhoneReport[] = [];
  for (const p of phones) {
    try {
      const { result, cached } = await lookupPhone(p.phone, cacheHours);
      reports.push({ ...p, found: result.found, names: result.names, tracks: result.tracks, totalCost: result.totalCost, cached, checkedAt: new Date().toISOString() });
    } catch (err) {
      // BlackBox не принял именно этот номер (101/103) - это не сбой сервиса: пропускаем номер
      // TODO(review): если 101 окажется общей ошибкой (а не по номеру) - перевести в onFailure
      if (err instanceof BlackboxError && (err.code === '101' || err.code === '103')) continue;
      throw err;
    }
  }
  if (!reports.length) return { phones: [], tracks: 0, totalCost: 0, skipReason: 'BlackBox не принял номер телефона' };
  const recent = countRecent(reports, cfg.lookbackMonths);
  return {
    phones: reports,
    tracks: recent.tracks,
    totalCost: recent.totalCost,
    allTracks: reports.reduce((s, r) => s + trackCount(r), 0),
    rule: { holdMinTracks: cfg.holdMinTracks, holdMinLoss: cfg.holdMinLoss, lookbackMonths: cfg.lookbackMonths, action: cfg.action }
  };
}

/** Сохранить результат. Возвращает true, если покупатель найден в BlackBox */
async function applyResult(o: CheckedOrder, report: BuyerReport, cfg: BlackboxSettings): Promise<boolean> {
  const risk = riskOf(report, cfg);
  const hold = risk === 'FLAGGED' && cfg.action === 'HOLD';
  const data = {
    buyerCheckedAt: new Date(),
    buyerRisk: risk,
    buyerReport: encryptJson(report),
    buyerCheckAttempts: 0,
    buyerCheckNextAt: null,
    buyerCheckError: report.skipReason ?? null
  };
  // Атомарно: только если задание всё ещё ждёт проверки (синхронизация могла его снять/изменить)
  const saved = await prisma.$transaction(async tx => {
    const { count } = await tx.order.updateMany({
      where: { id: o.id, taskStatus: { in: ['NEW', 'AWAITING_DECISION'] }, buyerCheckedAt: null },
      data
    });
    if (count && hold) await holdForDecision(tx, o.id, 'BUYER_RISK');
    return count === 1;
  });
  if (!saved || risk !== 'FLAGGED') return false;

  const dates = report.phones.flatMap(p => p.tracks.map(t => t.date)).filter(Boolean).sort();
  await tickets.raise({
    title: `Покупатель в чёрном списке BlackBox (CRM #${o.originalId})`,
    message: [
      `Невыкупов наложенного платежа: ${report.tracks}${report.totalCost ? `, убытки продавцов ${report.totalCost.toFixed(0)} грн` : ''}` +
        `${cfg.lookbackMonths ? ` (за ${cfg.lookbackMonths} мес.)` : ''}.`,
      `Порог: от ${cfg.holdMinTracks} невыкупов${cfg.holdMinLoss ? ` или от ${cfg.holdMinLoss} грн убытков` : ''}.`,
      dates.length ? `Последний: ${dates.at(-1)}.` : null,
      report.phones.length > 1 ? `Проверены телефоны получателя и покупателя.` : null,
      '',
      hold
        ? 'Задание ждёт решения: продолжить (уйдёт исполнителю), отправить со своего склада или снять. Подробности - в задании в панели.'
        : 'Задание уйдёт исполнителю как обычно (в настройках выбрано «только пометка»). Подробности - в задании в панели.'
    ]
      .filter(x => x !== null)
      .join('\n'),
    source: 'BACKEND',
    severity: hold ? 'MEDIUM' : 'LOW',
    orderId: o.id,
    dedupeKey: buyerTicketKey(o.id)
  });
  return true;
}

async function onFailure(orders: CheckedOrder[], err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  state.lastError = message;
  state.consecutiveFailures++;
  console.error('[blackbox] check failed:', message);
  for (const o of orders) {
    const attempt = o.buyerCheckAttempts + 1;
    await prisma.order.updateMany({
      where: { id: o.id, buyerCheckedAt: null },
      data: { buyerCheckAttempts: attempt, buyerCheckNextAt: new Date(Date.now() + backoffMs(attempt)), buyerCheckError: message.slice(0, 500) }
    });
  }
  // Неверный ключ / закончились запросы сами не пройдут - тикет сразу
  const fatal = err instanceof BlackboxError && (err.code === '102' || err.code === '104');
  if (fatal || state.consecutiveFailures >= env.BLACKBOX_ALERT_AFTER) {
    const hint =
      err instanceof BlackboxError && err.code === '104'
        ? 'Пополните пакет запросов в кабинете BlackBox.'
        : err instanceof BlackboxError && err.code === '102'
          ? 'Проверьте BLACKBOX_API_KEY.'
          : 'Проверьте доступность blackbox.net.ua.';
    await tickets.raise({
      title: 'BlackBox недоступен - новые задания ждут проверки покупателя',
      message: `${message}\n${hint}\n\nЗадания не уходят исполнителю, пока покупатель не проверен. Срочный заказ - откройте задание и нажмите «Пропустить проверку покупателя».`,
      source: 'BACKEND',
      severity: 'HIGH',
      dedupeKey: DOWN_TICKET_KEY
    });
  }
}

async function onSuccess() {
  if (state.consecutiveFailures > 0) await tickets.resolveByKey(DOWN_TICKET_KEY);
  state.consecutiveFailures = 0;
  state.lastError = null;
  state.lastSuccessAt = new Date();
}

async function onQueriesLeft(left: number | null) {
  if (left === null) return;
  const wasLow = state.queriesLeft !== null && state.queriesLeft < env.BLACKBOX_LOW_QUERIES;
  state.queriesLeft = left;
  if (left < env.BLACKBOX_LOW_QUERIES) {
    await tickets.raise({
      title: `BlackBox: осталось ${left} запросов`,
      message: 'Когда запросы закончатся, новые задания будут ждать проверки покупателя. Пополните пакет в кабинете BlackBox.',
      source: 'BACKEND',
      severity: left === 0 ? 'HIGH' : 'MEDIUM',
      dedupeKey: LOW_TICKET_KEY
    });
  } else if (wasLow) {
    await tickets.resolveByKey(LOW_TICKET_KEY);
  }
}

/** Остаток запросов из ответа BlackBox (в т.ч. API v2): тикет «мало запросов», статус во вкладке */
export const noteQueriesLeft = onQueriesLeft;

/** Забыть ответ по телефону (после нашего отзыва покупатель уже в базе - кэш «чисто» неверен) */
export async function forgetPhone(phone: string) {
  await prisma.buyerCheck.deleteMany({ where: { phoneHash: cacheKey(phone) } });
}

// ---------------------------------------------------------------------------
// Действия оператора и данные для панели
// ---------------------------------------------------------------------------

type Actor = { username?: string } | undefined;
const actorName = (a: Actor) => (a?.username ? `user:${a.username}` : 'user');

/** Сброс проверки покупателя (поля задания) - используется синхронизацией при смене телефона */
export const BUYER_RECHECK = {
  buyerCheckedAt: null,
  buyerRisk: null,
  buyerReport: null,
  buyerCheckAttempts: 0,
  buyerCheckNextAt: null,
  buyerCheckError: null
} as const;

/** Проверить покупателя заново, мимо кэша (например, после звонка покупателю прошло время) */
export async function recheck(id: number) {
  if (!isConfigured()) throw HttpError.badRequest('Проверка покупателя не настроена (BLACKBOX_API_KEY)');
  if (!(await isActive())) throw HttpError.badRequest('Проверка BlackBox выключена в настройках');
  const order = await prisma.order.findUnique({ where: { id }, select: { taskStatus: true } });
  if (!order) throw HttpError.notFound('Задание не найдено');
  const { count } = await prisma.order.updateMany({
    where: { id, taskStatus: { in: ['NEW', 'AWAITING_DECISION'] } },
    data: BUYER_RECHECK
  });
  if (!count) throw HttpError.conflict('Перепроверить можно только задание в очереди или ожидающее решения');
  await dropReason(prisma, id, 'BUYER_RISK');
  await tickets.resolveByKey(buyerTicketKey(id));
  await checkOrders([id], { useCache: false });
}

/** Пропустить проверку (BlackBox недоступен, а заказ нужно отправить) */
export async function skip(id: number, actor: Actor) {
  const { count } = await prisma.order.updateMany({
    where: { id, taskStatus: { in: ['NEW', 'AWAITING_DECISION'] }, buyerCheckedAt: null },
    data: {
      buyerCheckedAt: new Date(),
      buyerRisk: 'SKIPPED',
      buyerCheckNextAt: null,
      buyerCheckError: `Проверка пропущена вручную (${actorName(actor)})`
    }
  });
  if (!count) throw HttpError.conflict('Покупатель уже проверен или задание не в очереди');
}

/** Отчёт по заданию - расшифрованный, для панели */
export function reportOf(encrypted: string | null): BuyerReport | null {
  return decryptJson<BuyerReport>(encrypted);
}

export async function getStatus() {
  const cfg = await settings.get('blackbox');
  const active = isConfigured() && cfg.enabled;
  const [pending, flagged, awaiting] = active
    ? await Promise.all([
        prisma.order.count({ where: { taskStatus: { in: ['NEW', 'AWAITING_DECISION'] }, buyerCheckedAt: null, refusedAt: null } }),
        prisma.order.count({ where: { buyerRisk: 'FLAGGED', createdAt: { gt: new Date(Date.now() - 30 * 86_400_000) } } }),
        prisma.order.count({ where: { taskStatus: 'AWAITING_DECISION', decisionReasons: { has: 'BUYER_RISK' } } })
      ])
    : [0, 0, 0];
  return {
    /** Ключ API задан в env */
    configured: isConfigured(),
    /** Ключ задан и проверка включена в настройках */
    enabled: active,
    settings: cfg,
    intervalSec: env.BLACKBOX_INTERVAL_SEC,
    pending,
    flagged30d: flagged,
    awaitingDecision: awaiting,
    queriesLeft: state.queriesLeft,
    requests: state.requests,
    cacheHits: state.cacheHits,
    lastRunAt: state.lastRunAt,
    lastSuccessAt: state.lastSuccessAt,
    lastError: state.lastError,
    lastChecked: state.lastChecked,
    lastFlagged: state.lastFlagged,
    consecutiveFailures: state.consecutiveFailures
  };
}

/** Пробная проверка номера из панели (ADMIN). Тратит запрос BlackBox, если номера нет в кэше */
export async function test(rawPhone: string, useCache = true) {
  // Пробная проверка работает и при выключенной в настройках проверке - чтобы проверить ключ до включения
  if (!isConfigured()) throw HttpError.badRequest('Проверка покупателя не настроена (BLACKBOX_API_KEY)');
  const cfg = await settings.get('blackbox');
  const phone = toBlackboxPhone(rawPhone);
  if (!phone) throw HttpError.badRequest('Нужен украинский номер: 0XXXXXXXXX или 380XXXXXXXXX');
  try {
    const { result, cached } = await lookupPhone(phone, useCache ? cfg.periodHours : 0);
    await onSuccess();
    const phoneReport = { found: result.found, tracks: result.tracks, totalCost: result.totalCost };
    const recent = countRecent([phoneReport], cfg.lookbackMonths);
    const risk = riskOf({ phones: [{ ...phoneReport, role: 'recipient', phone, names: [], cached, checkedAt: '' }], ...recent }, cfg);
    return {
      ...result,
      phone,
      cached,
      tracksCount: trackCount(result),
      // С учётом срока lookbackMonths - как при проверке задания
      recentTracks: recent.tracks,
      recentCost: recent.totalCost,
      risk,
      flagged: risk === 'FLAGGED'
    };
  } catch (err) {
    if (err instanceof BlackboxError) {
      state.lastError = err.message;
      throw HttpError.badRequest(err.message);
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Планировщик
// ---------------------------------------------------------------------------

let timer: NodeJS.Timeout | null = null;
let running: Promise<unknown> | null = null;
let stopped = true;

async function tick() {
  try {
    running = runDue();
    await running;
  } catch (err) {
    console.error('[blackbox] tick failed', err);
  } finally {
    running = null;
    if (!stopped) timer = setTimeout(tick, env.BLACKBOX_INTERVAL_SEC * 1000);
  }
}

/** Проверить сразу (после синхронизации с CRM), не дожидаясь тика */
export function kick() {
  if (stopped || running || !isConfigured()) return;
  if (timer) clearTimeout(timer);
  void tick();
}

export function startBuyerChecker() {
  // Таймер работает, если задан ключ; включена ли проверка - смотрим на каждом тике (настройка меняется на лету)
  if (!isConfigured()) {
    console.log('[blackbox] disabled (BLACKBOX_API_KEY не задан)');
    return;
  }
  stopped = false;
  console.log(`[blackbox] started, every ${env.BLACKBOX_INTERVAL_SEC}s (settings: панель → Настройки → BlackBox)`);
  timer = setTimeout(tick, 2_500);
}

export async function stopBuyerChecker() {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = null;
  if (running) await running.catch(() => undefined);
}
