import { env } from '@/config/env';
import { prisma } from '@/lib/prisma';
import * as settings from '@/modules/settings/settings.service';

import { PROVIDER } from './crm-sync.service';
import * as sd from './salesdrive/salesdrive.client';
import { CrmRateLimitError } from './salesdrive/salesdrive.rate-limiter';
import { toCrmTime } from './salesdrive/salesdrive.time';

/**
 * Исход заказа после отправки - для аналитики («забрано», «возврат»).
 *
 * Сервис узнаёт его по статусу заявки в CRM: в справочнике «Статусы CRM» статусам назначаются роли
 * DELIVERED (покупатель забрал) и RETURNED (возврат / не забрал). Источники:
 *   - синхронизация с CRM (если заявка ещё попадает под фильтр автозаказа);
 *   - отдельный опрос SalesDrive: заявки с этими статусами, изменённые с прошлого прогона
 *     (1 запрос на страницу, по умолчанию раз в 30 минут - лимит SalesDrive 1000 в сутки).
 * На выдачу заданий BAS исход не влияет.
 */

export type Outcome = 'DELIVERED' | 'RETURNED';

async function outcomeOf(crmStatusId: number | null | undefined): Promise<Outcome | null> {
  if (!crmStatusId) return null;
  const ids = await settings.outcomeStatusIds();
  if (ids.delivered.includes(crmStatusId)) return 'DELIVERED';
  if (ids.returned.includes(crmStatusId)) return 'RETURNED';
  return null;
}

/** Записать исход заказа (если изменился). Возвращает true, если записан */
export async function applyOutcome(orderId: number, crmStatusId: number | null | undefined): Promise<boolean> {
  const outcome = await outcomeOf(crmStatusId);
  if (!outcome) return false;
  const { count } = await prisma.order.updateMany({
    where: { id: orderId, OR: [{ outcome: null }, { outcome: { not: outcome } }] },
    data: { outcome, outcomeAt: new Date(), status: outcome, ...(crmStatusId && { crmStatusId }) }
  });
  return count === 1;
}

/** Синхронизация с CRM увидела статус заявки */
export const checkFromSync = applyOutcome;

const OVERLAP_MS = 2 * 60_000;
const MAX_PAGES = 20;

export async function runTracker(opts: { manual?: boolean } = {}) {
  const cfg = await settings.get('outcomeTracking');
  const result = { status: 'ok' as 'ok' | 'skipped' | 'rate_limited' | 'error', checked: 0, updated: 0, reason: undefined as string | undefined };
  if (!cfg.enabled) return { ...result, status: 'skipped' as const, reason: 'отслеживание выключено' };
  if (!sd.isConfigured()) return { ...result, status: 'skipped' as const, reason: 'SALESDRIVE_API_KEY не задан' };
  const ids = await settings.outcomeStatusIds();
  const statusIds = [...ids.delivered, ...ids.returned];
  if (!statusIds.length) {
    return { ...result, status: 'skipped' as const, reason: 'в «Статусах CRM» не отмечены статусы «забрал» / «возврат» с ID' };
  }

  const runStartedAt = new Date();
  const state = await prisma.crmSyncState.upsert({ where: { id: PROVIDER }, create: { id: PROVIDER }, update: {} });
  const from = state.outcomeCursor
    ? new Date(state.outcomeCursor.getTime() - OVERLAP_MS)
    : new Date(Date.now() - cfg.windowDays * 86_400_000);

  try {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const res = await sd.listOrders(
        { page, limit: env.SALESDRIVE_PAGE_LIMIT, filter: { statusId: statusIds, updateAt: { from: toCrmTime(from, env.SALESDRIVE_TIMEZONE) } } },
        { ...opts, operation: 'outcomes' }
      );
      const rows = res.data as Array<{ id?: unknown; statusId?: unknown }>;
      result.checked += rows.length;
      const ours = await prisma.order.findMany({
        where: { originalId: { in: rows.map(r => String(r.id)).filter(Boolean) } },
        select: { id: true, originalId: true }
      });
      for (const o of ours) {
        const raw = rows.find(r => String(r.id) === o.originalId);
        if (await applyOutcome(o.id, raw?.statusId ? Number(raw.statusId) : null)) result.updated++;
      }
      const pageCount = res.pagination?.pageCount;
      if (pageCount ? page >= pageCount : rows.length < env.SALESDRIVE_PAGE_LIMIT) break;
    }
    await prisma.crmSyncState.update({
      where: { id: PROVIDER },
      data: { outcomeCursor: runStartedAt, outcomeLastRunAt: new Date(), outcomeLastError: null }
    });
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await prisma.crmSyncState.update({ where: { id: PROVIDER }, data: { outcomeLastRunAt: new Date(), outcomeLastError: message.slice(0, 1000) } });
    return { ...result, status: err instanceof CrmRateLimitError ? ('rate_limited' as const) : ('error' as const), reason: message };
  }
}

/** Состояние отслеживания - для аналитики (подсказка, если статусы не отмечены) */
export async function trackerStatus() {
  const [cfg, ids, state] = await Promise.all([
    settings.get('outcomeTracking'),
    settings.outcomeStatusIds(),
    prisma.crmSyncState.findUnique({ where: { id: PROVIDER }, select: { outcomeLastRunAt: true, outcomeLastError: true } })
  ]);
  return {
    enabled: cfg.enabled,
    intervalSec: cfg.intervalSec,
    // Отмечены ли в справочнике статусы «забрал» и «возврат» (с ID)
    deliveredConfigured: ids.delivered.length > 0,
    returnedConfigured: ids.returned.length > 0,
    lastRunAt: state?.outcomeLastRunAt ?? null,
    lastError: state?.outcomeLastError ?? null
  };
}

// ---------------------------------------------------------------------------
// Фоновый цикл: интервал из настроек на каждом шаге
// ---------------------------------------------------------------------------

let timer: NodeJS.Timeout | null = null;
let stopped = true;

async function tick() {
  if (stopped) return;
  let delaySec = 1800;
  try {
    const cfg = await settings.get('outcomeTracking');
    delaySec = cfg.enabled ? cfg.intervalSec : 300;
    if (cfg.enabled) {
      const r = await runTracker();
      if (r.updated) console.log(`[outcome-tracker] исходов: ${r.updated}`);
      if (r.status === 'error') console.error('[outcome-tracker]', r.reason);
    }
  } catch (err) {
    console.error('[outcome-tracker] tick failed', err);
  } finally {
    if (!stopped) timer = setTimeout(tick, delaySec * 1000);
  }
}

export function startOutcomeTracker() {
  if (!env.CRM_POLLER_ENABLED || !sd.isConfigured()) return;
  stopped = false;
  timer = setTimeout(tick, 60_000);
}

export function stopOutcomeTracker() {
  stopped = true;
  if (timer) clearTimeout(timer);
}
