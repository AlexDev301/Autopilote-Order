import { env } from '@/config/env';
import { getState, runSync } from './crm-sync.service';
import { isWritebackEnabled, processOutbox } from './crm-writeback.service';
import { pushSupplierOrderIds, pushTaskStatuses } from './crm-task-status';
import { kick as kickStockCheck } from '@/modules/product-lookup/stock-check.service';
import { kick as kickBuyerCheck } from '@/modules/blackbox/buyer-check.service';

// Фоновый опрос SalesDrive. Интервал и вкл/выкл читаются из БД на каждом тике,
// поэтому меняются через API без перезапуска.

let timer: NodeJS.Timeout | null = null;
let stopped = true;
let current: Promise<unknown> | null = null;

async function tick() {
  if (stopped) return;
  let delaySec = env.SALESDRIVE_POLL_INTERVAL_SEC;
  try {
    const state = await getState();
    delaySec = state.intervalSec;
    if (state.enabled) {
      current = runSync('poller');
      const res = (await current) as Awaited<ReturnType<typeof runSync>>;
      // Новые задания - сразу проверить по базе товаров, не дожидаясь её тика
      if (res.created) {
        kickStockCheck();
        kickBuyerCheck();
      }
      // Упёрлись в часовой/суточный лимит - ждём до освобождения слота
      if (res.status === 'rate_limited' && res.retryAt) {
        delaySec = Math.max(delaySec, Math.ceil((Date.parse(res.retryAt) - Date.now()) / 1000));
      }
    }
  } catch (err) {
    console.error('[crm-poller] tick failed', err);
  } finally {
    current = null;
    if (!stopped) timer = setTimeout(tick, delaySec * 1000);
  }
}

export function startCrmPoller() {
  if (!env.CRM_POLLER_ENABLED) {
    console.log('[crm-poller] disabled by CRM_POLLER_ENABLED=false');
    return;
  }
  if (!env.SALESDRIVE_API_KEY) {
    console.warn('[crm-poller] SALESDRIVE_API_KEY is not set - poller not started');
    return;
  }
  stopped = false;
  console.log('[crm-poller] started');
  timer = setTimeout(tick, 3_000);
}

export async function stopCrmPoller() {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = null;
  // Даём текущему прогону завершиться, чтобы не оставить isRunning=true
  if (current) await current.catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Воркер записи в CRM: раз в SALESDRIVE_WRITER_INTERVAL_SEC отправляет очередь crm_outbox
// ---------------------------------------------------------------------------

let writerTimer: NodeJS.Timeout | null = null;
let writerBusy: Promise<unknown> | null = null;

export function startCrmWriter() {
  if (!isWritebackEnabled()) {
    console.log('[crm-writer] disabled (SALESDRIVE_WRITEBACK_ENABLED=false или нет SALESDRIVE_API_KEY)');
    return;
  }
  console.log('[crm-writer] started');
  writerTimer = setInterval(() => {
    if (writerBusy) return;
    writerBusy = pushTaskStatuses()
      .then(() => pushSupplierOrderIds())
      .then(() => processOutbox())
      .then(s => {
        if (s.sent || s.failed) console.log(`[crm-writer] sent=${s.sent} failed=${s.failed} deferred=${s.deferred}`);
      })
      .catch(err => console.error('[crm-writer] failed', err))
      .finally(() => (writerBusy = null));
  }, env.SALESDRIVE_WRITER_INTERVAL_SEC * 1000);
}

export async function stopCrmWriter() {
  if (writerTimer) clearInterval(writerTimer);
  writerTimer = null;
  if (writerBusy) await writerBusy.catch(() => undefined);
}
