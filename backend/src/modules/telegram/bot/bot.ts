import { kindKeys } from '../notification-kinds';
import * as apiKeys from '@/modules/api-keys/api-keys.service';
import { DICTIONARIES, importDictionaries } from '@/modules/crm/crm-dictionaries.service';
import * as sync from '@/modules/crm/crm-sync.service';
import * as writeback from '@/modules/crm/crm-writeback.service';
import { CRM_TASK_STATUSES, pushTaskStatuses } from '@/modules/crm/crm-task-status';
import * as stockCheck from '@/modules/product-lookup/stock-check.service';
import * as buyerCheck from '@/modules/blackbox/buyer-check.service';
import * as sd from '@/modules/crm/salesdrive/salesdrive.client';
import { env } from '@/config/env';
import * as refusals from '@/modules/crm/refusal-monitor.service';
import * as settingsSvc from '@/modules/settings/settings.service';
import { assertManualAllowed } from '@/shared/utils/manual-throttle';
import * as orders from '@/modules/orders/orders.service';
import * as ttnPdf from '@/modules/orders/ttn-pdf.service';
import * as suppliers from '@/modules/suppliers/suppliers.service';
import * as tickets from '@/modules/tickets/tickets.service';
import { HttpError } from '@/shared/errors/http-error';
import { Bot, GrammyError, InlineKeyboard, Keyboard, type BotConfig } from 'grammy';
import * as links from '../telegram-links.service';
import { isAdmin, type BotContext, type BotUser } from './context';
import { esc } from './format';
import * as views from './views';

const MENU = {
  status: '📊 Статус',
  orders: '📦 Задания',
  tickets: '🎫 Тикеты',
  crm: '🔄 CRM',
  suppliers: '🏭 Поставщики',
  settings: '⚙️ Настройки'
} as const;

const mainMenu = new Keyboard()
  .text(MENU.status)
  .text(MENU.orders)
  .row()
  .text(MENU.tickets)
  .text(MENU.crm)
  .row()
  .text(MENU.suppliers)
  .text(MENU.settings)
  .resized()
  .persistent();

export const BOT_COMMANDS = [
  { command: 'status', description: 'Статус сервиса' },
  { command: 'orders', description: 'Задания' },
  { command: 'order', description: 'Задание по номеру CRM: /order 1001' },
  { command: 'tickets', description: 'Открытые тикеты' },
  { command: 'crm', description: 'Синхронизация с SalesDrive' },
  { command: 'sync', description: 'Синхронизировать сейчас' },
  { command: 'suppliers', description: 'Поставщики' },
  { command: 'keys', description: 'API-ключи (админ)' },
  { command: 'setup', description: 'Мастер настройки с нуля' },
  { command: 'config', description: 'Все настройки' },
  { command: 'settings', description: 'Мои уведомления' },
  { command: 'monitoring', description: 'Мониторинг отказов покупателя' },
  { command: 'help', description: 'Справка' }
];

const HELP = [
  '<b>Autopilote Order</b>',
  '',
  '/status - статус: очередь, CRM, лимиты, тикеты, S3',
  '/orders - задания с фильтром по статусу',
  '/order 1001 - задание по номеру заявки CRM (или #15 - по ID задания)',
  '/tickets - открытые тикеты',
  '/crm - синхронизация с SalesDrive, очередь записи',
  '/sync - синхронизировать сейчас',
  '/suppliers - поставщики и флаг «нужен файл ТТН»',
  '/keys - API-ключи (только админ)',
  '/setup - мастер настройки с нуля (чек-лист)',
  '/config - все настройки по разделам',
  '/settings - мои уведомления',
  '/monitoring - мониторинг отказов покупателя',
  '/refusal_statuses 9,10 - ID статусов отказа в CRM (админ)',
  '',
  'Можно просто отправить номер заявки CRM.'
].join('\n');

/** Показ экрана: в ответ на кнопку - редактируем сообщение, на команду - новое сообщение */
async function render(ctx: BotContext, view: views.View) {
  const opts = { parse_mode: 'HTML' as const, reply_markup: view.keyboard, link_preview_options: { is_disabled: true } };
  if (ctx.callbackQuery?.message) {
    try {
      await ctx.editMessageText(view.text, opts);
    } catch (err) {
      if (!(err instanceof GrammyError && err.description.includes('message is not modified'))) throw err;
    }
    return;
  }
  await ctx.reply(view.text, opts);
}

/** Обёртка: ошибки сервиса показываем пользователю, а не роняем бота */
function act(handler: (ctx: BotContext) => Promise<unknown>) {
  return async (ctx: BotContext) => {
    try {
      await handler(ctx);
      if (ctx.callbackQuery) await ctx.answerCallbackQuery().catch(() => undefined);
    } catch (err) {
      const message = err instanceof HttpError ? err.message : 'Ошибка. Подробности - в логах сервиса.';
      if (!(err instanceof HttpError)) console.error('[telegram] handler failed', err);
      if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: message.slice(0, 190), show_alert: true }).catch(() => undefined);
      else await ctx.reply(`⚠️ ${esc(message)}`, { parse_mode: 'HTML' });
    }
  };
}

function adminOnly(handler: (ctx: BotContext) => Promise<unknown>) {
  return act(async ctx => {
    if (!isAdmin(ctx)) throw HttpError.forbidden('Только для администратора');
    await handler(ctx);
  });
}

// Ожидаемый ввод от пользователя (после нажатия «✏️ …»), живёт 10 минут
type Pending = { kind: 'cs_add' } | { kind: 'cs_id'; index: number } | { kind: 'ts_val'; code: string };
const pending = new Map<number, Pending & { at: number }>();
function ask(ctx: BotContext, p: Pending) {
  pending.set(ctx.from!.id, { ...p, at: Date.now() });
  setTimeout(() => {
    const cur = pending.get(ctx.from!.id);
    if (cur && Date.now() - cur.at >= 10 * 60_000) pending.delete(ctx.from!.id);
  }, 10 * 60_000).unref();
}

const num = (ctx: BotContext, i = 1) => Number((ctx.match as RegExpMatchArray)[i]);
const user = (ctx: BotContext) => ctx.user as BotUser;

async function refreshUser(ctx: BotContext) {
  const link = await links.findByTelegramId(ctx.from!.id);
  if (link) ctx.user = { ...user(ctx), notify: link.notify, mutedKinds: link.mutedKinds, minSeverity: link.minSeverity };
}

export function createBot(token: string, config?: BotConfig<BotContext>) {
  const bot = new Bot<BotContext>(token, config);

  // Только личные чаты
  bot.use(async (ctx, next) => {
    if (ctx.chat && ctx.chat.type !== 'private') return;
    await next();
  });

  // /start <код> - привязка аккаунта (доступна без авторизации)
  bot.command('start', async (ctx, next) => {
    const code = ctx.match.trim();
    if (!code) {
      // Стартовый админ из TELEGRAM_ADMIN_IDS - привязываем без кода
      if (links.isBootstrapAdmin(ctx.from!.id) && !(await links.findByTelegramId(ctx.from!.id))) {
        let u;
        try {
          u = await links.bootstrapAdmin(ctx.from!, ctx.chat.id);
        } catch (err) {
          if (err instanceof links.LinkError) {
            await ctx.reply(`⛔ ${err.message}`);
            return;
          }
          throw err;
        }
        await ctx.reply(
          `👑 Вы - администратор сервиса (пользователь <b>${esc(u.username)}</b>).\n\nНачните с мастера настройки: /setup\n\n${HELP}`,
          { parse_mode: 'HTML', reply_markup: mainMenu }
        );
        return;
      }
      return next();
    }
    try {
      const u = await links.consumeCode(code, ctx.from!, ctx.chat.id);
      await ctx.reply(`✅ Telegram привязан к пользователю <b>${esc(u.username)}</b> (${u.role}).\n\n${HELP}`, {
        parse_mode: 'HTML',
        reply_markup: mainMenu
      });
    } catch (err) {
      if (err instanceof links.LinkError) await ctx.reply(`⛔ ${err.message}`);
      else throw err;
    }
  });

  // Авторизация: дальше - только привязанные и не заблокированные пользователи
  bot.use(async (ctx, next) => {
    if (!ctx.from) return;
    const link = await links.findByTelegramId(ctx.from.id);
    if (!link || link.user.isBanned) {
      if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: 'Нет доступа', show_alert: true }).catch(() => undefined);
      else
        await ctx.reply(
          `⛔ Нет доступа.\nВаш Telegram ID: <code>${ctx.from.id}</code>\n\n` +
            'Получите код привязки в панели (или у администратора: npm run tg:link-code -- &lt;логин&gt;) и отправьте боту: /start &lt;код&gt;.\n' +
            'Стартовый администратор: впишите этот ID в TELEGRAM_ADMIN_IDS и отправьте /start.',
          { parse_mode: 'HTML' }
        );
      return;
    }
    ctx.user = {
      linkId: link.id,
      userId: link.user.id,
      username: link.user.username,
      role: link.user.role,
      notify: link.notify,
      mutedKinds: link.mutedKinds, minSeverity: link.minSeverity
    };
    void links.touch(link.id);
    await next();
  });

  // ----- Ввод значений сообщением (ID статусов и т.п.) -----
  bot.on('message:text', async (ctx, next) => {
    const p = pending.get(ctx.from.id);
    if (!p) return next();
    const text = ctx.message.text.trim();
    if (text.startsWith('/')) {
      pending.delete(ctx.from.id);
      if (text === '/cancel') {
        await ctx.reply('Отменено.');
        return;
      }
      return next();
    }
    await act(async c => {
      const uid = user(c).userId;
      if (p.kind === 'cs_add') {
        const m = text.match(/^(.+?)(?:\s+(\d+))?$/);
        const name = m?.[1]?.trim();
        if (!name) throw HttpError.badRequest('Пустое название');
        await settingsSvc.updateStatusItems(items => [...items, { name, id: m?.[2] ? Number(m[2]) : null, roles: [] }], uid);
        pending.delete(c.from!.id);
        await render(c, await views.crmStatusesView(user(c)));
      } else if (p.kind === 'cs_id') {
        const id = text === '-' ? null : Number(text);
        if (id !== null && !(Number.isInteger(id) && id > 0)) throw HttpError.badRequest('Нужно целое число (ID статуса) или «-»');
        await settingsSvc.updateStatusItems(items => {
          if (!items[p.index]) throw HttpError.notFound('Статус не найден');
          items[p.index]!.id = id;
          return items;
        }, uid);
        pending.delete(c.from!.id);
        await render(c, await views.crmStatusesView(user(c)));
      } else if (p.kind === 'ts_val') {
        const value = text === '-' ? null : /^\d+$/.test(text) ? Number(text) : text;
        await settingsSvc.setTaskStatusValue(p.code, value, uid);
        pending.delete(c.from!.id);
        await render(c, await views.taskStatusMapView(user(c)));
      }
    })(ctx);
  });
  bot.command('cancel', ctx => ctx.reply('Нечего отменять.'));

  // ----- Меню / справка -----
  bot.command(['start', 'help'], act(async ctx => {
    await ctx.reply(HELP, { parse_mode: 'HTML', reply_markup: mainMenu });
  }));
  bot.callbackQuery('noop', ctx => ctx.answerCallbackQuery());

  // ----- Статус -----
  const status = act(async ctx => render(ctx, await views.statusView(user(ctx))));
  bot.command('status', status);
  bot.hears(MENU.status, status);
  bot.callbackQuery('st', status);

  // ----- Задания -----
  const ordersList = act(async ctx => render(ctx, await views.ordersListView('ALL', 1)));
  bot.command('orders', ordersList);
  bot.hears(MENU.orders, ordersList);
  bot.callbackQuery(/^ol:([A-Z_]+):(\d+)$/, act(async ctx => {
    await render(ctx, await views.ordersListView((ctx.match as RegExpMatchArray)[1]!, num(ctx, 2)));
  }));

  const findOrder = async (ctx: BotContext, query: string) => {
    const q = query.trim();
    if (!q) return ctx.reply('Укажите номер заявки CRM: /order 1001 (или #15 - ID задания)');
    if (q.startsWith('#')) return render(ctx, await views.orderView(Number(q.slice(1))));
    try {
      const o = await orders.getByCrmId(q);
      return render(ctx, await views.orderView(o.id));
    } catch (err) {
      if (err instanceof HttpError && err.status === 404 && /^\d+$/.test(q)) {
        return render(ctx, await views.orderView(Number(q))); // вдруг это ID задания
      }
      throw err;
    }
  };
  bot.command('order', act(async ctx => findOrder(ctx, String(ctx.match ?? ''))));

  bot.callbackQuery(/^o:v:(\d+)$/, act(async ctx => render(ctx, await views.orderView(num(ctx)))));
  // Повтор: сначала подтверждение; если у поставщика уже есть заказ - явное предупреждение о втором заказе
  bot.callbackQuery(/^o:r:(\d+)$/, act(async ctx => {
    const o = await orders.getById(num(ctx));
    const placed = Boolean(o.supplierOrderId || o.placedAt);
    // Повтор с риском второго заказа - только администратору
    const canForce = isAdmin(ctx);
    const kb = new InlineKeyboard();
    // Неизвестно, оформлен ли заказ: повтор - только после проверки кабинета («заказа нет»)
    const uncertain = !placed && o.placementUncertain;
    if (placed && canForce) kb.text('⚠️ Да, повторить (будет второй заказ)', `o:F:${o.id}`);
    else if (uncertain) kb.text('✅ Проверил кабинет: заказа нет, в очередь', `o:N:${o.id}`).row();
    else if (!placed) kb.text('🔁 Да, вернуть в очередь', `o:R:${o.id}`);
    kb.text('Отмена', `o:v:${o.id}`);
    await render(ctx, {
      text: uncertain
        ? `⚠️ <b>Неизвестно, оформлен ли заказ у поставщика.</b>\nИсполнитель не дошёл до результата по заданию #${o.id}. ` +
          'Проверьте кабинет поставщика (заказы за это время, телефон покупателя). Есть заказ - не повторяйте, укажите ТТН вручную.'
        : placed
        ? `⚠️ <b>У поставщика уже есть заказ ${esc(o.supplierOrderId ?? '(размещён)')}.</b>\nПовтор задания #${o.id} создаст <b>второй заказ</b>. ` +
          (canForce
            ? 'Сначала проверьте кабинет поставщика.'
            : 'Повтор создаст второй заказ - это может сделать только администратор.')
        : `Вернуть задание #${o.id} в очередь? Исполнитель возьмёт его заново.`,
      keyboard: kb
    });
  }));
  // Повторно загрузить заявку из CRM (даже если в CRM она не менялась)
  bot.callbackQuery(/^o:y:(\d+)$/, act(async ctx => {
    const o = await orders.getById(num(ctx));
    await sync.resyncOne(o.originalId);
    await render(ctx, await views.orderView(num(ctx)));
  }));
  bot.callbackQuery(/^o:T:(\d+)$/, act(async ctx => {
    await orders.resumeTtnWait(num(ctx));
    await render(ctx, await views.orderView(num(ctx)));
  }));
  bot.callbackQuery(/^o:R:(\d+)$/, act(async ctx => {
    await orders.retry(num(ctx), false, user(ctx));
    await render(ctx, await views.orderView(num(ctx)));
  }));
  bot.callbackQuery(/^o:N:(\d+)$/, act(async ctx => {
    await orders.retry(num(ctx), false, user(ctx), true);
    await render(ctx, await views.orderView(num(ctx)));
  }));
  bot.callbackQuery(/^o:F:(\d+)$/, adminOnly(async ctx => {
    await orders.retry(num(ctx), true, user(ctx));
    await render(ctx, await views.orderView(num(ctx)));
  }));
  bot.callbackQuery(/^o:c:(\d+)$/, act(async ctx => {
    await render(ctx, {
      text: `Снять задание #${num(ctx)}? Оно не уйдёт исполнителю, пока его не вернут в очередь.`,
      keyboard: new InlineKeyboard().text('🚫 Да, снять', `o:C:${num(ctx)}`).text('Отмена', `o:v:${num(ctx)}`)
    });
  }));
  bot.callbackQuery(/^o:C:(\d+)$/, act(async ctx => {
    await orders.update(num(ctx), { taskStatus: 'CANCELED' }, user(ctx));
    await render(ctx, await views.orderView(num(ctx)));
  }));
  // ----- BlackBox не отвечает: пропустить проверку покупателя -----
  bot.callbackQuery(/^o:bK:(\d+)$/, act(async ctx => {
    await buyerCheck.skip(num(ctx), { username: `${user(ctx).username}@telegram` });
    await ctx.answerCallbackQuery({ text: 'Проверка BlackBox пропущена' }).catch(() => undefined);
    await render(ctx, await views.orderView(num(ctx)));
  }));
  // ----- Ждёт решения (склад / BlackBox): откуда отправка -----
  bot.callbackQuery(/^o:dS:(\d+)$/, act(async ctx => {
    await stockCheck.decide(num(ctx), { source: 'SUPPLIER' }, { id: user(ctx).userId, username: `${user(ctx).username}@telegram` });
    await ctx.answerCallbackQuery({ text: 'Задание передано поставщику (исполнителю)' }).catch(() => undefined);
    await render(ctx, await views.orderView(num(ctx)));
  }));
  bot.callbackQuery(/^o:dO:(\d+)$/, act(async ctx => {
    await render(ctx, {
      text:
        `Отправить заказ задания #${num(ctx)} <b>со своего склада</b>?\n` +
        'Исполнитель это задание не получит. ТТН укажите в CRM или в панели (карточка задания → ТТН).',
      keyboard: new InlineKeyboard().text('🏠 Да, со склада', `o:DO:${num(ctx)}`).text('Отмена', `o:v:${num(ctx)}`)
    });
  }));
  bot.callbackQuery(/^o:DO:(\d+)$/, act(async ctx => {
    await stockCheck.decide(num(ctx), { source: 'OWN_STOCK' }, { id: user(ctx).userId, username: `${user(ctx).username}@telegram` });
    await render(ctx, await views.orderView(num(ctx)));
  }));
  bot.callbackQuery(/^o:s:(\d+)$/, act(async ctx => render(ctx, await views.supplierPickerView(num(ctx)))));
  bot.callbackQuery(/^o:S:(\d+):(\d+)$/, act(async ctx => {
    await orders.update(num(ctx), { supplierId: num(ctx, 2) }, user(ctx));
    await render(ctx, await views.orderView(num(ctx)));
  }));
  bot.callbackQuery(/^o:p:(\d+)$/, act(async ctx => {
    await ctx.answerCallbackQuery({ text: 'Скачиваю PDF ТТН…' }).catch(() => undefined);
    await ttnPdf.fetchForOrder(num(ctx), { force: true });
    await render(ctx, await views.orderView(num(ctx)));
  }));

  // ----- Тикеты -----
  const ticketsList = act(async ctx => render(ctx, await views.ticketsListView(1)));
  bot.command('tickets', ticketsList);
  bot.hears(MENU.tickets, ticketsList);
  bot.callbackQuery(/^tl:(\d+)(?::(\d+))?$/, act(async ctx => {
    const m = ctx.match as RegExpMatchArray;
    await render(ctx, await views.ticketsListView(Number(m[1]), m[2] ? Number(m[2]) : undefined));
  }));
  bot.callbackQuery(/^t:v:(\d+)$/, act(async ctx => render(ctx, await views.ticketView(num(ctx)))));
  bot.callbackQuery(/^t:c:(\d+)$/, act(async ctx => {
    await tickets.setStatus(num(ctx), 'CLOSE');
    await render(ctx, await views.ticketView(num(ctx)));
  }));
  bot.callbackQuery(/^t:p:(\d+)$/, act(async ctx => {
    await tickets.setStatus(num(ctx), 'PROCESSING');
    await render(ctx, await views.ticketView(num(ctx)));
  }));

  // ----- CRM -----
  const crm = act(async ctx => render(ctx, await views.crmView(user(ctx))));
  bot.command('crm', crm);
  bot.hears(MENU.crm, crm);
  bot.callbackQuery('c:v', crm);

  // Ручные запуски тратят лимит SalesDrive: только админ и не чаще раза в минуту
  const runSync = adminOnly(async ctx => {
    assertManualAllowed('sync');
    if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: 'Синхронизирую…' }).catch(() => undefined);
    const r = await sync.runSync('manual');
    const text =
      r.status === 'ok'
        ? `✅ Синхронизация: получено ${r.fetched}, новых ${r.created}, обновлено ${r.updated}, без изменений ${r.unchanged}`
        : r.status === 'rate_limited'
          ? `⏳ Лимит SalesDrive, повтор после ${r.retryAt ? new Date(r.retryAt).toLocaleTimeString('ru-RU', { timeZone: 'Europe/Kyiv' }) : '-'}`
          : `⚠️ ${r.status === 'skipped' ? 'Пропущено' : 'Ошибка'}: ${esc(r.reason ?? '')}`;
    await ctx.reply(text, { parse_mode: 'HTML' });
  });
  bot.command('sync', runSync);
  bot.callbackQuery('c:run', runSync);

  bot.callbackQuery('c:flush', adminOnly(async ctx => {
    assertManualAllowed('flush');
    await pushTaskStatuses();
    const r = await writeback.processOutbox(20, { manual: true });
    await ctx.answerCallbackQuery({ text: `Отправлено ${r.sent}, ошибок ${r.failed}, отложено ${r.deferred}`, show_alert: true });
  }));
  bot.callbackQuery('c:of', act(async ctx => render(ctx, await views.outboxFailedView())));
  bot.callbackQuery(/^c:or:(\d+)$/, act(async ctx => {
    await writeback.retry(num(ctx));
    await render(ctx, await views.outboxFailedView());
  }));
  bot.callbackQuery(/^c:(pause|resume)$/, adminOnly(async ctx => {
    await sync.updateSettings({ enabled: (ctx.match as RegExpMatchArray)[1] === 'resume' });
    const msg = ctx.callbackQuery?.message;
    // Кнопка могла быть в статусе или в экране CRM - перерисовываем тот же экран
    const isStatus = msg && 'text' in msg && msg.text?.startsWith('📊');
    await render(ctx, isStatus ? await views.statusView(user(ctx)) : await views.crmView(user(ctx)));
  }));
  bot.callbackQuery(/^c:i:(\d+)$/, adminOnly(async ctx => {
    const sec = num(ctx);
    if (sec < 90) throw HttpError.badRequest('Минимум 90 секунд');
    await sync.updateSettings({ intervalSec: sec });
    await render(ctx, await views.crmView(user(ctx)));
  }));

  // ----- Поставщики -----
  const sup = act(async ctx => render(ctx, await views.suppliersView(user(ctx))));
  bot.command('suppliers', sup);
  bot.hears(MENU.suppliers, sup);
  bot.callbackQuery(/^s:t:(\d+)$/, adminOnly(async ctx => {
    const s = await suppliers.getById(num(ctx));
    // 🚚 ТТН поставщика -> 🏷 наша ТТН (номер) -> 📄 наша ТТН (номер + PDF) -> 🔀 оба (номер) -> 🔀📄 оба (номер + PDF) -> 🚚
    const cycle = [
      { ttnMode: 'SUPPLIER_TTN', ttnFileRequired: false },
      { ttnMode: 'OWN_TTN', ttnFileRequired: false },
      { ttnMode: 'OWN_TTN', ttnFileRequired: true },
      { ttnMode: 'BOTH', ttnFileRequired: false },
      { ttnMode: 'BOTH', ttnFileRequired: true }
    ] as const;
    const cur = cycle.findIndex(
      c => c.ttnMode === s.ttnMode && (c.ttnMode === 'SUPPLIER_TTN' || c.ttnFileRequired === s.ttnFileRequired)
    );
    const next = cycle[(cur + 1) % cycle.length]!;
    await suppliers.update(s.id, { ...next });
    await render(ctx, await views.suppliersView(user(ctx)));
  }));

  // ----- API-ключи -----
  bot.command('keys', adminOnly(async ctx => render(ctx, await views.keysView())));
  bot.callbackQuery(/^k:t:(\d+)$/, adminOnly(async ctx => {
    const k = await apiKeys.getById(num(ctx));
    await apiKeys.update(k.id, { isActive: !k.isActive });
    await render(ctx, await views.keysView());
  }));
  bot.callbackQuery(/^k:r:(\d+)$/, adminOnly(async ctx => {
    const k = await apiKeys.getById(num(ctx));
    await render(ctx, {
      text: `Отозвать ключ <b>${esc(k.name)}</b> <code>${esc(k.prefix)}</code>? Это необратимо - исполнитель с этим ключом перестанет работать.`,
      keyboard: new InlineKeyboard().text('🗑 Да, отозвать', `k:R:${k.id}`).text('Отмена', 'k:v')
    });
  }));
  bot.callbackQuery(/^k:R:(\d+)$/, adminOnly(async ctx => {
    await apiKeys.revoke(num(ctx));
    await render(ctx, await views.keysView());
  }));
  bot.callbackQuery('k:v', adminOnly(async ctx => render(ctx, await views.keysView())));

  // ----- Уведомления -----
  const settings = act(async ctx => render(ctx, views.settingsView(user(ctx))));
  bot.command('settings', settings);
  bot.callbackQuery('n:t', act(async ctx => {
    await links.updateSettings(user(ctx).linkId, { notify: !user(ctx).notify });
    await refreshUser(ctx);
    await render(ctx, views.settingsView(user(ctx)));
  }));
  bot.callbackQuery(/^n:s:(LOW|MEDIUM|HIGH|CRITICAL)$/, act(async ctx => {
    await links.updateSettings(user(ctx).linkId, {
      minSeverity: (ctx.match as RegExpMatchArray)[1] as BotUser['minSeverity']
    });
    await refreshUser(ctx);
    await render(ctx, views.settingsView(user(ctx)));
  }));
  bot.callbackQuery('n:k', act(async ctx => render(ctx, views.kindsView(user(ctx)))));
  bot.callbackQuery(/^n:k:([a-zA-Z]+)$/, act(async ctx => {
    const key = (ctx.match as RegExpMatchArray)[1]!;
    if (!kindKeys.some(k => k === key)) return;
    const muted = new Set(user(ctx).mutedKinds);
    if (muted.has(key)) muted.delete(key);
    else muted.add(key);
    await links.updateSettings(user(ctx).linkId, { mutedKinds: [...muted] });
    await refreshUser(ctx);
    await render(ctx, views.kindsView(user(ctx)));
  }));
  bot.callbackQuery('n:u', act(async ctx => {
    await render(ctx, {
      text: 'Отвязать Telegram от вашего пользователя? Бот перестанет отвечать и присылать уведомления.',
      keyboard: new InlineKeyboard().text('🔓 Да, отвязать', 'n:U').text('Отмена', 'n:v')
    });
  }));
  bot.callbackQuery('n:v', settings);
  bot.callbackQuery('n:U', act(async ctx => {
    await links.unlink(user(ctx).linkId);
    await ctx.editMessageText('🔓 Telegram отвязан. Чтобы вернуть доступ - новый код в панели.');
    await ctx.reply('Меню скрыто.', { reply_markup: { remove_keyboard: true } });
  }));

  // ----- Мониторинг отказов -----
  const monitoring = act(async ctx => render(ctx, await views.monitoringView(user(ctx))));
  bot.command('monitoring', monitoring);
  bot.callbackQuery('m:v', monitoring);
  const patchMonitoring = (fn: (c: Awaited<ReturnType<typeof settingsSvc.get<'refusalMonitoring'>>>) => Partial<typeof c>) =>
    adminOnly(async ctx => {
      const cur = await settingsSvc.get('refusalMonitoring');
      await settingsSvc.update('refusalMonitoring', fn(cur), user(ctx).userId);
      await render(ctx, await views.monitoringView(user(ctx)));
    });
  bot.callbackQuery('m:e', patchMonitoring(c => ({ enabled: !c.enabled })));
  bot.callbackQuery('m:a', patchMonitoring(c => ({ autoCancelBeforeSupplier: !c.autoCancelBeforeSupplier })));
  bot.callbackQuery('m:r', patchMonitoring(c => ({ useRejectionReason: !c.useRejectionReason })));
  bot.callbackQuery(/^m:i:(\d+)$/, adminOnly(async ctx => {
    await settingsSvc.update('refusalMonitoring', { intervalSec: num(ctx) }, user(ctx).userId);
    await render(ctx, await views.monitoringView(user(ctx)));
  }));
  bot.callbackQuery(/^m:w:(\d+)$/, adminOnly(async ctx => {
    await settingsSvc.update('refusalMonitoring', { windowHours: num(ctx) }, user(ctx).userId);
    await render(ctx, await views.monitoringView(user(ctx)));
  }));
  bot.callbackQuery('m:run', adminOnly(async ctx => {
    assertManualAllowed('refusals');
    await ctx.answerCallbackQuery({ text: 'Проверяю отказы…' }).catch(() => undefined);
    const r = await refusals.runMonitor({ manual: true });
    await ctx.reply(
      r.status === 'ok'
        ? `🛡 Проверено заявок со статусом отказа: ${r.checked}, новых отказов: ${r.refusals}`
        : `⚠️ ${esc(r.reason ?? r.status)}`,
      { parse_mode: 'HTML' }
    );
  }));
  bot.command('refusal_statuses', adminOnly(async ctx => {
    const ids = String(ctx.match ?? '')
      .split(/[\s,;]+/)
      .filter(Boolean)
      .map(Number);
    if (!ids.length || ids.some(n => !Number.isInteger(n) || n <= 0)) {
      throw HttpError.badRequest('Укажите ID статусов отказа из SalesDrive через запятую: /refusal_statuses 9,10');
    }
    await settingsSvc.update('refusalMonitoring', { statusIds: ids }, user(ctx).userId);
    await render(ctx, await views.monitoringView(user(ctx)));
  }));

  // ----- Настройки: меню, мастер, справочник статусов, колонка статуса -----
  const configMenu = act(async ctx => render(ctx, views.configMenuView(user(ctx))));
  bot.command('config', configMenu);
  bot.hears(MENU.settings, configMenu);
  bot.callbackQuery('cfg', configMenu);

  const setup = act(async ctx => render(ctx, await views.setupView()));
  bot.command('setup', setup);
  bot.callbackQuery('w:list', setup);
  bot.callbackQuery(/^w:(\d+)$/, act(async ctx => render(ctx, await views.setupStepView(num(ctx)))));
  bot.callbackQuery('sup', act(async ctx => render(ctx, await views.suppliersView(user(ctx)))));

  // Проверка подключения: одна заявка из CRM и наличие полей
  bot.callbackQuery('cfg:test', act(async ctx => {
    await ctx.answerCallbackQuery({ text: 'Запрашиваю заявку из SalesDrive…' }).catch(() => undefined);
    if (!sd.isConfigured()) throw HttpError.serviceUnavailable('SALESDRIVE_API_KEY не задан');
    const res = await sd.listOrders({ page: 1, limit: 1 });
    const sample = res.data[0] as Record<string, unknown> | undefined;
    if (!sample) {
      await ctx.reply('✅ Подключение работает, но заявок нет.');
      return;
    }
    const products = Array.isArray(sample.products) ? (sample.products as Record<string, unknown>[]) : [];
    const check = (label: string, key: string, present: boolean) => `${present ? '✅' : '❌'} ${label}: <code>${esc(key)}</code>`;
    await ctx.reply(
      [
        `✅ Подключение работает. Заявка #${esc(sample.id)}:`,
        check('Автозамовлення', env.SALESDRIVE_FIELD_AUTO_ORDER, env.SALESDRIVE_FIELD_AUTO_ORDER in sample),
        check('Авто ТТН', env.SALESDRIVE_FIELD_SETUP_TTN, env.SALESDRIVE_FIELD_SETUP_TTN in sample),
        check('ID Автозамовлення', env.SALESDRIVE_FIELD_TASK_ID, env.SALESDRIVE_FIELD_TASK_ID in sample),
        env.SALESDRIVE_FIELD_TASK_STATUS ? check('Статус автозамовлення', env.SALESDRIVE_FIELD_TASK_STATUS, env.SALESDRIVE_FIELD_TASK_STATUS in sample) : '',
        `Статус заявки (statusId): ${esc(sample.statusId ?? '-')}`
      ]
        .filter(Boolean)
        .join('\n'),
      { parse_mode: 'HTML' }
    );
  }));

  bot.callbackQuery('cs:v', act(async ctx => render(ctx, await views.crmStatusesView(user(ctx)))));
  bot.callbackQuery(/^cs:r:(\d+)$/, adminOnly(async ctx => render(ctx, await views.crmStatusRolesView(num(ctx)))));
  bot.callbackQuery(/^cs:R:(\d+):([A-Z_]+)$/, adminOnly(async ctx => {
    const idx = num(ctx);
    const role = (ctx.match as RegExpMatchArray)[2] as settingsSvc.CrmStatusRole;
    await settingsSvc.updateStatusItems(items => {
      const it = items[idx];
      if (!it) throw HttpError.notFound('Статус не найден');
      it.roles = it.roles.includes(role) ? it.roles.filter(r => r !== role) : [...it.roles, role];
      return items;
    }, user(ctx).userId);
    await render(ctx, await views.crmStatusRolesView(idx));
  }));
  bot.callbackQuery(/^cs:d:(\d+)$/, adminOnly(async ctx => {
    await settingsSvc.updateStatusItems(items => items.filter((_, i) => i !== num(ctx)), user(ctx).userId);
    await render(ctx, await views.crmStatusesView(user(ctx)));
  }));
  // Подтянуть справочники из SalesDrive: статусы заявки, способы оплаты и доставки (3 запроса из лимита)
  bot.callbackQuery('cs:imp', adminOnly(async ctx => {
    assertManualAllowed('dictionaries');
    await ctx.answerCallbackQuery({ text: 'Загружаю из SalesDrive…' }).catch(() => undefined);
    const r = await importDictionaries(DICTIONARIES, { manual: true, userId: user(ctx).userId });
    const line = (title: string, x: (typeof r)[keyof typeof r]) =>
      !x ? null : 'error' in x ? `⚠️ ${title}: ${esc(x.error)}` : `${title}: всего ${x.total}, новых ${x.created}, обновлено ${x.updated}`;
    await ctx.reply(
      ['<b>⬇️ Загружено из SalesDrive</b>', line('Статусы заявки', r.statuses), line('Способы оплаты', r.paymentMethods), line('Способы доставки', r.deliveryMethods)]
        .filter(Boolean)
        .join('\n'),
      { parse_mode: 'HTML' }
    );
    await render(ctx, await views.crmStatusesView(user(ctx)));
  }));
  bot.callbackQuery('cs:add', adminOnly(async ctx => {
    ask(ctx, { kind: 'cs_add' });
    await ctx.reply('Отправьте название статуса и (если знаете) его ID в SalesDrive, например:\n<code>Відмова 13</code> или просто <code>Повернення</code>\n\n/cancel - отмена', { parse_mode: 'HTML' });
  }));
  bot.callbackQuery(/^cs:id:(\d+)$/, adminOnly(async ctx => {
    const { items } = await settingsSvc.get('crmStatuses');
    const it = items[num(ctx)];
    if (!it) throw HttpError.notFound('Статус не найден');
    ask(ctx, { kind: 'cs_id', index: num(ctx) });
    await ctx.reply(`Отправьте ID статуса «${esc(it.name)}» в SalesDrive (число). «-» - очистить.\n/cancel - отмена`, { parse_mode: 'HTML' });
  }));

  bot.callbackQuery('ts:v', act(async ctx => render(ctx, await views.taskStatusMapView(user(ctx)))));
  bot.callbackQuery('ts:clear', adminOnly(async ctx => {
    await settingsSvc.update('crmTaskStatusValues', { values: Object.fromEntries(Object.keys(CRM_TASK_STATUSES).map(c => [c, null])) }, user(ctx).userId);
    await render(ctx, await views.taskStatusMapView(user(ctx)));
  }));
  bot.callbackQuery(/^ts:([A-Z_]+)$/, adminOnly(async ctx => {
    const code = (ctx.match as RegExpMatchArray)[1] as keyof typeof CRM_TASK_STATUSES;
    if (!CRM_TASK_STATUSES[code]) throw HttpError.badRequest('Неизвестный статус');
    ask(ctx, { kind: 'ts_val', code });
    await ctx.reply(
      `Отправьте ID опции списка в CRM для статуса «${esc(CRM_TASK_STATUSES[code].label)}». «-» - писать текст.\n/cancel - отмена`,
      { parse_mode: 'HTML' }
    );
  }));

  // Просто номер - ищем заявку CRM
  bot.hears(/^#?\d{1,12}$/, act(async ctx => findOrder(ctx, ctx.message!.text!)));
  bot.on('message:text', ctx => ctx.reply('Не понял. /help - список команд.', { reply_markup: mainMenu }));
  bot.on('callback_query:data', ctx => ctx.answerCallbackQuery({ text: 'Кнопка устарела' }));

  bot.catch(err => console.error('[telegram] unhandled', err.error));
  return bot;
}
