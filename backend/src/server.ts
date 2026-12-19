import { createApp } from '@/app';
import { env } from '@/config/env';
import { startWatchdog, stopWatchdog } from '@/jobs/watchdog';
import { startCrmPoller, startCrmWriter, stopCrmPoller, stopCrmWriter } from '@/modules/crm/crm-poller';
import { startTelegramBot, stopTelegramBot } from '@/modules/telegram/telegram';
import { startRefusalMonitor, stopRefusalMonitor } from '@/modules/crm/refusal-monitor.service';
import { startOutcomeTracker, stopOutcomeTracker } from '@/modules/crm/outcome-tracker.service';
import { startStockChecker, stopStockChecker } from '@/modules/product-lookup/stock-check.service';
import { startBuyerChecker, stopBuyerChecker } from '@/modules/blackbox/buyer-check.service';
import { startApiMonitor, stopApiMonitor } from '@/modules/suppliers/api/api-monitor.service';
import { startNpDirectorySync, stopNpDirectorySync } from '@/modules/delivery-methods/novaposhta.service';
import { prisma } from './lib/prisma';

const app = createApp();

const server = app.listen(env.PORT, () => {
  console.log(`Server running on http://localhost:${env.PORT}`);
  startWatchdog();
  startCrmPoller();
  startCrmWriter();
  startRefusalMonitor();
  startOutcomeTracker();
  startStockChecker();
  startBuyerChecker();
  // Статус и ТТН у поставщиков с API
  startApiMonitor();
  // Справочник отделений Новой почты - по таймеру
  startNpDirectorySync();
  void startTelegramBot();
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down...`);
  stopWatchdog();
  await stopCrmPoller();
  await stopCrmWriter();
  stopRefusalMonitor();
  stopOutcomeTracker();
  await stopStockChecker();
  await stopBuyerChecker();
  stopApiMonitor();
  stopNpDirectorySync();
  await stopTelegramBot();
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(signal === 'uncaughtException' ? 1 : 0);
  });
  // Если соединения не закрылись за 10 с - выходим принудительно
  setTimeout(() => process.exit(1), 10_000).unref();
}

// Неперехваченные ошибки: логируем; исключение - корректно останавливаемся (менеджер процессов перезапустит)
process.on('unhandledRejection', err => console.error('[process] unhandledRejection', err));
process.on('uncaughtException', err => {
  console.error('[process] uncaughtException', err);
  void shutdown('uncaughtException');
});

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
