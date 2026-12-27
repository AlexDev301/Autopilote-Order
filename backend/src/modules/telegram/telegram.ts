import { env } from '@/config/env';
import { notificationKind } from './notification-kinds';
import { appEvents, type AppEvents } from '@/lib/events';
import { safeEqual } from '@/lib/crypto';
import { prisma } from '@/lib/prisma';
import { GrammyError, webhookCallback, type Bot } from 'grammy';
import type { RequestHandler } from 'express';
import { BOT_COMMANDS, createBot } from './bot/bot';
import type { BotContext } from './bot/context';
import { SEVERITY_RANK } from './bot/format';
import { ticketAlertView } from './bot/views';

let bot: Bot<BotContext> | null = null;
let webhookHandler: RequestHandler | null = null;

export function isTelegramEnabled() {
  return Boolean(env.TELEGRAM_BOT_TOKEN);
}

export function getBot() {
  if (bot) return bot;
  if (!env.TELEGRAM_BOT_TOKEN) return null;
  // Таймаут запросов к Bot API (long polling ждёт до 30 с)
  bot = createBot(env.TELEGRAM_BOT_TOKEN, { client: { timeoutSeconds: 60 } });
  return bot;
}

/** Для тестов/инструментов: подменить экземпляр бота */
export function setBot(instance: Bot<BotContext> | null) {
  bot = instance;
}

let retryTimer: NodeJS.Timeout | null = null;
let stopping = false;

export async function startTelegramBot() {
  const b = getBot();
  if (!b) {
    console.log('[telegram] TELEGRAM_BOT_TOKEN не задан - бот выключен');
    return;
  }
  stopping = false;
  subscribeNotifications();
  console.log('[telegram] запуск бота…');
  try {
    await b.init();
    await b.api.setMyCommands(BOT_COMMANDS);
    if (env.TELEGRAM_MODE === 'webhook') {
      if (!env.TELEGRAM_WEBHOOK_URL || !env.TELEGRAM_WEBHOOK_SECRET) {
        throw new Error('Для TELEGRAM_MODE=webhook нужны TELEGRAM_WEBHOOK_URL и TELEGRAM_WEBHOOK_SECRET');
      }
      await b.api.setWebhook(env.TELEGRAM_WEBHOOK_URL, {
        secret_token: env.TELEGRAM_WEBHOOK_SECRET,
        allowed_updates: ['message', 'callback_query']
      });
      console.log(`[telegram] @${b.botInfo.username} - webhook ${env.TELEGRAM_WEBHOOK_URL}`);
    } else {
      await b.api.deleteWebhook();
      // Не await: long polling работает, пока сервис жив
      void b.start({
        allowed_updates: ['message', 'callback_query'],
        onStart: info => console.log(`[telegram] @${info.username} - long polling`)
      }).catch(err => console.error('[telegram] polling stopped', err));
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[telegram] не удалось запустить бота: ${msg}. Повтор через 60 с`);
    // Сеть/Telegram недоступны - пробуем снова, сервис при этом работает
    if (!stopping) retryTimer = setTimeout(() => void startTelegramBot(), 60_000);
  }
}

export async function stopTelegramBot() {
  stopping = true;
  if (retryTimer) clearTimeout(retryTimer);
  if (bot?.isRunning()) await bot.stop();
}

/** Express-обработчик для POST /api/telegram/webhook (проверяет секретный заголовок) */
export const telegramWebhook: RequestHandler = (req, res, next) => {
  const b = getBot();
  // Без секрета webhook не принимаем вовсе - иначе любой мог бы слать боту поддельные обновления
  if (!b || env.TELEGRAM_MODE !== 'webhook' || !env.TELEGRAM_WEBHOOK_SECRET) {
    res.status(404).end();
    return;
  }
  const header = req.get('x-telegram-bot-api-secret-token') ?? '';
  if (!safeEqual(header, env.TELEGRAM_WEBHOOK_SECRET)) {
    res.status(401).end();
    return;
  }
  webhookHandler ??= webhookCallback(b, 'express', { secretToken: env.TELEGRAM_WEBHOOK_SECRET });
  return webhookHandler(req, res, next);
};

export function botUsername() {
  return bot?.isInited() ? bot.botInfo.username : null;
}

// ---------------------------------------------------------------------------
// Уведомления о тикетах
// ---------------------------------------------------------------------------

let subscribed = false;

export function subscribeNotifications() {
  if (subscribed) return;
  subscribed = true;
  appEvents.on('ticket.created', ticket => {
    void notifyTicket(ticket).catch(err => console.error('[telegram] notify failed', err));
  });
}

export async function notifyTicket(ticket: Parameters<typeof ticketAlertView>[0] & Pick<AppEvents['ticket.created'][0], 'productIssue'>) {
  const b = getBot();
  if (!b) return 0;
  const recipients = await prisma.telegramLink.findMany({
    where: { notify: true, user: { isBanned: false } },
    select: { id: true, chatId: true, minSeverity: true, mutedKinds: true }
  });
  const view = ticketAlertView(ticket);
  const kind = notificationKind(ticket);
  let sent = 0;
  for (const r of recipients) {
    if (r.mutedKinds.includes(kind) || SEVERITY_RANK[ticket.severity] < SEVERITY_RANK[r.minSeverity]) continue;
    try {
      await b.api.sendMessage(Number(r.chatId), view.text, {
        parse_mode: 'HTML',
        reply_markup: view.keyboard,
        link_preview_options: { is_disabled: true }
      });
      sent++;
    } catch (err) {
      // Пользователь заблокировал бота - выключаем ему уведомления
      if (err instanceof GrammyError && err.error_code === 403) {
        await prisma.telegramLink.update({ where: { id: r.id }, data: { notify: false } });
      } else {
        console.error('[telegram] sendMessage failed', err);
      }
    }
  }
  return sent;
}
