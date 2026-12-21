import { syncBalanceAlerts } from '@/modules/suppliers/balance-alert';
import { alarmBalance } from "@/modules/suppliers/balance-gate";
import { refreshPurchasePrices } from "@/modules/product-lookup/stock-check.service";
import { processDue as processServiceOrders } from '@/modules/service-orders/service-orders.service';
import { purgeExpiredTokens } from '@/modules/auth/auth.service';
import { purgeOld as purgeCrmLog } from '@/modules/crm/salesdrive/salesdrive.rate-limiter';
import { alarmMissingCrmTtn, alarmStaleMarketplace, failTtnTimeouts, releaseStaleLocks } from '@/modules/orders/orders.service';
import { run as rotateScreenshots } from '@/modules/files/screenshot-rotation.service';
import { processDue as fetchDueTtnPdfs } from '@/modules/orders/ttn-pdf.service';
import { expire as expireCancellations } from '@/modules/orders/cancellation.service';
import { releaseStaleChecks } from '@/modules/orders/checks.service';
import { alarmMissingCredentials } from '@/modules/suppliers/credentials-gate';

// Раз в минуту: зависшие задания (в т.ч. на этапе маркетплейса), таймауты ТТН. Раз в час: чистка служебных таблиц.
// Следующий тик планируется только после завершения текущего - тики не накладываются.
const TICK_MS = 60_000;
let timer: NodeJS.Timeout | null = null;
let stopped = true;
let ticks = 0;

async function tick() {
  try {
    const stale = await releaseStaleLocks();
    // Проверки у поставщика, по которым исполнитель не ответил (следующая уже запланирована)
    await releaseStaleChecks();
    await expireCancellations();
    // Зависшие на этапе маркетплейса (TTN_RECEIVED) - только тикет, статус не меняется
    await alarmStaleMarketplace();
    const ttn = await failTtnTimeouts();
    const pdfs = await fetchDueTtnPdfs();
    await alarmMissingCrmTtn();
    // Задания ждут: шаблону поставщика нужен логин кабинета, а он не задан - тикет (и закрыть, когда задали)
    await alarmMissingCredentials();
    await refreshPurchasePrices().catch(e => console.warn("[watchdog] purchase prices", e.message));
    await syncBalanceAlerts();
    await alarmBalance().catch(e => console.error("[watchdog] balance", e.message));
    // Сервисные заявки в CRM, у которых подошло время
    const service = await processServiceOrders();
    if (service) console.log(`[watchdog] сервисных заявок создано: ${service}`);
    if (stale || ttn || pdfs) console.log(`[watchdog] stale=${stale}, ttn timeouts=${ttn}, ttn pdf retries=${pdfs}`);
    if (ticks++ % 60 === 0) {
      await purgeExpiredTokens();
      await purgeCrmLog();
      // Ротация скриншотов BAS (если включена в настройках)
      await rotateScreenshots();
    }
  } catch (err) {
    console.error('[watchdog] tick failed', err);
  } finally {
    if (!stopped) timer = setTimeout(tick, TICK_MS);
  }
}

export function startWatchdog() {
  stopped = false;
  void tick();
}

export function stopWatchdog() {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = null;
}
