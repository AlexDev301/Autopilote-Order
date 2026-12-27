import { notificationKinds } from '../notification-kinds';
import type { TaskStatus, TicketSeverity } from '@/generated/prisma/enums';
import { checkS3 } from '@/lib/s3';
import { prisma } from '@/lib/prisma';
import * as apiKeys from '@/modules/api-keys/api-keys.service';
import * as sync from '@/modules/crm/crm-sync.service';
import * as writeback from '@/modules/crm/crm-writeback.service';
import * as orders from '@/modules/orders/orders.service';
import type * as buyerCheck from '@/modules/blackbox/buyer-check.service';
import * as suppliers from '@/modules/suppliers/suppliers.service';
import * as tickets from '@/modules/tickets/tickets.service';
import * as settingsSvc from '@/modules/settings/settings.service';
import { buildChecklist } from '@/modules/settings/checklist.service';
import { listForSetup as taskStatusSetup } from '@/modules/crm/crm-task-status';
import { InlineKeyboard } from 'grammy';
import type { BotUser } from './context';
import { describePolicy } from '@/modules/orders/ttn-policy';
import * as refusals from '@/modules/crm/refusal-monitor.service';
import { ago, cut, esc, fmtDate, maskPhone, SEVERITY_LABEL, TASK_STATUS_LABEL } from './format';

export type View = { text: string; keyboard?: InlineKeyboard };

const ITEM_ISSUE: Record<string, string> = {
  OUT_OF_STOCK: 'нет в наличии',
  NOT_FOUND: 'не найден у поставщика',
  PRICE_CHANGED: 'другая цена'
};

/** Что принимает поставщик: 🚚 его ТТН · 🏷 наша (номер) · 📄 наша (номер + PDF) · 🔀 оба варианта (по наличию ТТН в заявке) */
export function supplierTtnIcon(s: { ttnMode: 'OWN_TTN' | 'SUPPLIER_TTN' | 'BOTH'; ttnFileRequired: boolean }) {
  if (s.ttnMode === 'BOTH') return s.ttnFileRequired ? '🔀📄' : '🔀';
  return ttnIcon({ ttnMode: s.ttnMode, ttnFileRequired: s.ttnFileRequired });
}

export function ttnIcon(p: { ttnMode: 'OWN_TTN' | 'SUPPLIER_TTN' | null; ttnFileRequired: boolean }) {
  if (!p.ttnMode) return '❔';
  if (p.ttnMode === 'SUPPLIER_TTN') return '🚚';
  return p.ttnFileRequired ? '📄' : '🏷';
}

const PAGE = 8;

// ---------------------------------------------------------------------------
// Статус сервиса
// ---------------------------------------------------------------------------

export async function statusView(user: BotUser): Promise<View> {
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const [stats, crm, outbox, openTickets, s3, completedToday, refusedToday, monitoring] = await Promise.all([
    orders.stats(),
    sync.getStatus(),
    writeback.counts(),
    prisma.ticket.groupBy({ by: ['severity'], where: { status: { in: ['OPEN', 'PROCESSING'] } }, _count: { _all: true } }),
    checkS3(),
    prisma.order.count({ where: { taskStatus: 'COMPLETED', updatedAt: { gte: startOfDay } } }),
    prisma.order.count({ where: { refusedAt: { gte: startOfDay } } }),
    settingsSvc.get('refusalMonitoring')
  ]);

  const q = (s: TaskStatus) => stats[s] ?? 0;
  const ticketsTotal = openTickets.reduce((a, t) => a + t._count._all, 0);
  const ticketsBySev = openTickets
    .sort((a, b) => b.severity.localeCompare(a.severity))
    .map(t => `${SEVERITY_LABEL[t.severity]} ${t._count._all}`)
    .join(', ');
  const rl = crm.rateLimit;

  const text = [
    '<b>📊 Статус сервиса</b>',
    '',
    '<b>Задания</b>',
    `🆕 ${q('NEW')} · ⚙️ ${q('PROCESSING')} · ⏳ ${q('WAITING_TTN')} · 🏷 ${q('TTN_RECEIVED')} · ❌ ${q('FAILED')}`,
    `✅ Выполнено сегодня: ${completedToday}`,
    `🛡 Отказы сегодня: ${refusedToday}${monitoring.enabled ? '' : ' (мониторинг выключен)'}`,
    '',
    '<b>CRM (SalesDrive)</b>',
    `${crm.configured ? (crm.enabled ? '✅ Опрос включён' : '⏸ Опрос на паузе') : '⚠️ Не настроен ключ'}, каждые ${crm.intervalSec} с`,
    `Последний успешный: ${ago(crm.lastSuccessAt)}${crm.lastFetched ? ` (получено ${crm.lastFetched}, новых ${crm.lastCreated})` : ''}`,
    crm.lastError ? `⚠️ Ошибка: <code>${esc(cut(crm.lastError, 200))}</code>` : '',
    `Лимиты: мин ${rl.minute.used}/${rl.minute.limit} · час ${rl.hour.used}/${rl.hour.limit} · сутки ${rl.day.used}/${rl.day.limit}`,
    `Запись в CRM: ожидают ${outbox.PENDING ?? 0}, ошибки ${outbox.FAILED ?? 0}`,
    '',
    `<b>Тикеты</b>: открыто ${ticketsTotal}${ticketsBySev ? ` (${ticketsBySev})` : ''}`,
    `<b>S3</b>: ${s3.ok ? '✅' : `⚠️ ${esc(s3.error ?? '')}`}`
  ]
    .filter(line => line !== '')
    .join('\n');

  const kb = new InlineKeyboard()
    .text('🔄 Синхронизировать', 'c:run')
    .text('📤 Отправить в CRM', 'c:flush')
    .row();
  if (user.role === 'ADMIN') kb.text(crm.enabled ? '⏸ Пауза опроса' : '▶️ Возобновить опрос', crm.enabled ? 'c:pause' : 'c:resume');
  kb.text('🔁 Обновить', 'st').row();
  kb.text('📦 Задания', 'ol:ALL:1').text('🎫 Тикеты', 'tl:1');
  return { text, keyboard: kb };
}

// ---------------------------------------------------------------------------
// Задания
// ---------------------------------------------------------------------------

const LIST_FILTERS: Array<[string, string]> = [
  ['ALL', 'Все'],
  ['NEW', '🆕'],
  ['PROCESSING', '⚙️'],
  ['WAITING_TTN', '⏳'],
  ['TTN_RECEIVED', '🏷'],
  ['FAILED', '❌'],
  ['COMPLETED', '✅'],
  ['AWAITING_DECISION', '✋ Решение?'],
  ['OWN_STOCK', '🏠']
];

export async function ordersListView(filter: string, page: number): Promise<View> {
  const statuses = filter === 'ALL' ? undefined : [filter as TaskStatus];
  const res = await orders.list({ taskStatus: statuses, page, limit: PAGE, includeRaw: false });
  const pages = Math.max(1, Math.ceil(res.total / PAGE));
  const title = filter === 'ALL' ? 'все' : TASK_STATUS_LABEL[filter as TaskStatus];

  const kb = new InlineKeyboard();
  LIST_FILTERS.forEach(([key, label], i) => {
    kb.text(key === filter ? `· ${label} ·` : label, `ol:${key}:1`);
    if (i === 3 || i === 6) kb.row();
  });
  kb.row();
  for (const o of res.items) {
    const warn = o.blockedReason ? ' ⛔' : '';
    const sup = o.supplier?.code ?? o.supplier?.name ?? '-';
    kb.text(`#${o.id} · CRM ${o.originalId} · ${sup} · ${TASK_STATUS_LABEL[o.taskStatus].split(' ')[0]}${warn}`, `o:v:${o.id}`).row();
  }
  if (pages > 1) {
    if (page > 1) kb.text('◀️', `ol:${filter}:${page - 1}`);
    kb.text(`${page}/${pages}`, 'noop');
    if (page < pages) kb.text('▶️', `ol:${filter}:${page + 1}`);
    kb.row();
  }

  const text = res.total
    ? `<b>📦 Задания: ${esc(title)}</b> - ${res.total}\n⛔ - задание не выдаётся исполнителю (см. карточку)`
    : `<b>📦 Задания: ${esc(title)}</b>\nПусто.`;
  return { text, keyboard: kb };
}

export async function orderView(id: number): Promise<View> {
  const o = await orders.getById(id, false, true);
  const lines = [
    `<b>📦 Задание #${o.id}</b> · CRM <code>${esc(o.originalId)}</code>`,
    `Статус: ${TASK_STATUS_LABEL[o.taskStatus]}${o.attempts ? ` (попыток ${o.attempts})` : ''}`,
    `SalesDrive: ${esc(o.crmStatusName ?? 'название неизвестно')} · ID ${o.crmStatusId ?? '-'}`,
    `Автозаказ: ${esc(o.autoOrderStatusText)} · <code>${o.autoOrderStatusCode}</code>`,
    `Поставщик: ${o.supplier ? esc(o.supplier.name ?? '') + (o.supplier.code ? ` (${esc(o.supplier.code)})` : '') : '-'}${o.supplierManual ? ' (вручную)' : ''}`,
    `Отправка: ${ttnIcon(o)} ${esc(describePolicy(o))}${o.supplier?.ttnMode === 'BOTH' ? ' · вариант выбран по ТТН в заявке' : ''}`,
    o.supplierOrderId ? `Заказ у поставщика: <code>${esc(o.supplierOrderId)}</code>` : '',
    `Получатель: ${esc(o.recipientName ?? '-')} · ${maskPhone(o.recipientPhone)}`,
    `Доставка: ${esc(
      [
        o.deliveryProvider,
        o.deliveryCity,
        o.deliveryBranch && `отд. ${o.deliveryBranch}`,
        // Адресная доставка: отделения нет - адрес
        o.deliveryKind === 'DOORS' && (o.deliveryAddress ? `адрес: ${o.deliveryAddress}` : 'адресная доставка')
      ]
        .filter(Boolean)
        .join(', ') || '-'
    )}`,
    `ТТН: ${o.deliveryNumber ? `<code>${esc(o.deliveryNumber)}</code>` : '-'}${o.deliveryNumber ? ` · PDF: ${o.ttnFileDownloadUrl ? 'есть' : 'нет'}` : ''}`,
    o.setupTransportNumber ? '🏷 Авто ТТН на маркетплейс' : '',
    o.paymentAmount ? `Сумма: ${o.paymentAmount}${o.prepaymentAmount ? ` · предоплата ${o.prepaymentAmount}` : ''}` : '',
    '',
    '<b>Товары</b>',
    ...o.items.map(
      i =>
        `${i.supplierIssue ? '⛔' : '•'} ${esc(cut(i.name ?? i.product.name, 60))}${i.variant ? ` (${esc(cut(i.variant, 40))})` : ''} ×${i.quantity} - ${i.price}` +
        (i.supplierIssue ? ` · <b>${ITEM_ISSUE[i.supplierIssue] ?? esc(i.supplierIssue)}${i.supplierPrice ? ` (${i.supplierPrice})` : ''}</b>` : '') +
        baseInfo(i)
    ),
    o.supplierCandidates?.length
      ? '\n<b>Поставщики по базе товаров</b> (выберите одного):\n' +
        o.supplierCandidates.map(c => `• ${esc(c.name)}: ${esc(cut(c.items.join(', '), 200))}`).join('\n')
      : '',
    blackboxInfo(o),
    callInfo(o),
    o.errorMessage ? `\n⚠️ <b>Ошибка:</b> ${esc(cut(o.errorMessage, 500))}` : '',
    o.blockedReason ? `⛔ <b>Не выдаётся исполнителю:</b> ${esc(o.blockedReason)}` : '',
    o.refusedAt ? `🛑 <b>Отказ покупателя</b> ${refusals.STAGE_LABEL[o.refusalStage!] ?? ''} · ${fmtDate(o.refusedAt)}` : '',
    o.ttnPdfLastError ? `📄 PDF ТТН: ${esc(cut(o.ttnPdfLastError, 200))}` : '',
    `\nСоздано ${fmtDate(o.createdAt)} · обновлено ${ago(o.updatedAt)}`
  ];

  const kb = new InlineKeyboard();
  // Ждёт решения (товар на нашем складе и/или покупатель в BlackBox): от поставщика (уйдёт BAS) или со своего склада.
  // «Снять» - ниже
  if (o.taskStatus === 'AWAITING_DECISION') {
    // Товары от разных поставщиков (по базе товаров): кнопка на каждого кандидата
    for (const c of o.supplierCandidates ?? []) {
      kb.text(`🏭 ${cut(c.name, 30)} (${c.items.length} поз.)`, `o:S:${o.id}:${c.supplierId}`).row();
    }
    // «От поставщика» нужна, только если ждём решения не из-за одного выбора поставщика
    const onlyChoice = o.decisionReasons.length > 0 && o.decisionReasons.every(r => r === 'SUPPLIER_CHOICE');
    const buyerOnly = o.decisionReasons.includes('BUYER_RISK') && !o.decisionReasons.includes('OWN_STOCK');
    if (!onlyChoice) kb.text(buyerOnly ? '▶️ Всё равно отправить' : '🏭 От поставщика', `o:dS:${o.id}`);
    kb.text('🏠 Со своего склада', `o:dO:${o.id}`).row();
  }
  // BlackBox не отвечает, а заказ срочный - пропустить проверку покупателя
  if (o.taskStatus === 'NEW' && !o.buyerCheckedAt && o.buyerCheckError) kb.text('⏭ Без проверки BlackBox', `o:bK:${o.id}`).row();
  if (o.taskStatus === 'OWN_STOCK') kb.text('🏭 Передать поставщику', `o:dS:${o.id}`).row();
  // ТТН не пришла вовремя: заказ у поставщика есть - снова ждать ТТН, а не оформлять заново
  if (o.taskStatus === 'FAILED' && o.failReason === 'TTN_TIMEOUT') kb.text('⏳ Снова ждать ТТН', `o:T:${o.id}`).row();
  if (['FAILED', 'CANCELED'].includes(o.taskStatus)) kb.text('🔁 В очередь', `o:r:${o.id}`);
  if (['NEW', 'FAILED', 'AWAITING_DECISION', 'OWN_STOCK'].includes(o.taskStatus)) kb.text('🚫 Снять', `o:c:${o.id}`);
  if (['NEW', 'FAILED', 'CANCELED'].includes(o.taskStatus) || o.decisionReasons.includes('SUPPLIER_CHOICE')) {
    kb.text('🏭 Поставщик', `o:s:${o.id}`);
  }
  kb.row();
  if (o.deliveryNumber) kb.text('📄 Скачать PDF ТТН из CRM', `o:p:${o.id}`);
  if (o.ttnFileDownloadUrl?.startsWith('https://')) kb.url('📎 Открыть PDF', o.ttnFileDownloadUrl);
  kb.row().text('🎫 Тикеты задания', `tl:1:${o.id}`).text('🔄 Обновить из CRM', `o:y:${o.id}`).text('🔁', `o:v:${o.id}`);
  kb.row().text('« К списку', 'ol:ALL:1');

  return { text: lines.filter(l => l !== '').join('\n'), keyboard: kb };
}

const CALL_REASON_TEXT: Record<string, string> = {
  OUT_OF_STOCK: 'нет у поставщика',
  NO_STOCK: 'по базе нет ни у нас, ни у поставщика',
  PRICE_CHANGED: 'другая цена у поставщика',
  MANUAL: 'отметил оператор'
};
const CALL_STATUS_TEXT: Record<string, string> = {
  TO_CALL: 'позвонить',
  NO_ANSWER: 'не дозвонились',
  WAIT: 'покупатель подождёт',
  INFORMED: 'сообщили',
  CANCELED: 'покупатель отказался',
  DONE: 'закрыто'
};

/** Обзвон покупателя (ведётся в панели: «Аналитика» -> «Обзвон») */
function callInfo(o: { callStatus: string | null; callReason: string | null; callNote: string | null }) {
  if (!o.callStatus) return '';
  const reason = o.callReason ? ` (${CALL_REASON_TEXT[o.callReason] ?? o.callReason})` : '';
  return `\n📞 Обзвон: <b>${CALL_STATUS_TEXT[o.callStatus] ?? o.callStatus}</b>${reason}${o.callNote ? `\n${esc(o.callNote)}` : ''}`;
}

/** Результат проверки покупателя в BlackBox */
function blackboxInfo(o: { buyerRisk: string | null; buyerReport: buyerCheck.BuyerReport | null; decisionReasons: string[] }) {
  if (!o.buyerRisk) return '';
  if (o.buyerRisk === 'CLEAN') return '\n⚪️ BlackBox: в чёрном списке нет';
  if (o.buyerRisk === 'SKIPPED') return `\n⚪️ BlackBox: не проверялся${o.buyerReport?.skipReason ? ` (${esc(o.buyerReport.skipReason)})` : ''}`;
  const r = o.buyerReport;
  const names = [...new Set(r?.phones.flatMap(p => p.names) ?? [])].slice(0, 3);
  const dates = (r?.phones.flatMap(p => p.tracks.map(t => t.date)) ?? []).filter(Boolean).sort();
  return [
    o.buyerRisk === 'NOTICE'
      ? `\n🔘 BlackBox: есть записи, ниже порога - задание не задерживается`
      : `\n⚫️ <b>BlackBox: покупатель в чёрном списке</b>`,
    `Невыкупов: ${r?.tracks ?? '?'}${r?.allTracks && r.allTracks !== r.tracks ? ` (всего ${r.allTracks})` : ''}${r?.totalCost ? ` · убытки ${Math.round(r.totalCost)} грн` : ''}${dates.length ? ` · последний ${esc(dates.at(-1)!)}` : ''}`,
    names.length ? `ФИО в базе: ${esc(names.join('; '))}` : ''
  ]
    .filter(Boolean)
    .join('\n');
}

/** Что нашлось по позиции в базе товаров: верный артикул и остаток нашего склада */
function baseInfo(i: {
  baseStatus: string | null;
  baseSku: string | null;
  sku: string | null;
  ownStockQty: number | null;
  supplierStockQty: number | null;
}) {
  if (!i.baseStatus) return '';
  const parts: string[] = [];
  if (i.baseStatus === 'NOT_FOUND') parts.push('нет в базе');
  if (i.baseStatus === 'AMBIGUOUS') parts.push('в базе несколько товаров');
  if (i.baseStatus === 'FOUND' && i.baseSku && i.baseSku !== i.sku) parts.push(`арт. ${esc(i.baseSku)}`);
  if (i.ownStockQty) parts.push(`<b>на складе ${i.ownStockQty}</b>`);
  if (i.supplierStockQty !== null) parts.push(i.supplierStockQty > 0 ? `у поставщика ${i.supplierStockQty}` : 'у поставщика нет');
  return parts.length ? ` · ${parts.join(' · ')}` : '';
}

export async function supplierPickerView(orderId: number): Promise<View> {
  const list = (await suppliers.list({ status: true })).filter(s => s.crmId || s.name);
  const kb = new InlineKeyboard();
  list.forEach((s, i) => {
    kb.text(`${s.name ?? s.crmLabel}${s.code ? ` (${s.code})` : ''}`, `o:S:${orderId}:${s.id}`);
    if (i % 2 === 1) kb.row();
  });
  kb.row().text('« Назад', `o:v:${orderId}`);
  return { text: `<b>🏭 Поставщик для задания #${orderId}</b>`, keyboard: kb };
}

// ---------------------------------------------------------------------------
// Тикеты
// ---------------------------------------------------------------------------

export async function ticketsListView(page: number, orderId?: number): Promise<View> {
  const statusFilter = orderId ? undefined : (['OPEN'] as const);
  const res = await tickets.list({ status: statusFilter && [...statusFilter], orderId, page, limit: PAGE });
  // + «в работе», если смотрим общий список
  const processing = orderId ? { items: [], total: 0 } : await tickets.list({ status: ['PROCESSING'], page: 1, limit: PAGE });
  const items = [...res.items, ...(page === 1 ? processing.items : [])];
  const pages = Math.max(1, Math.ceil(res.total / PAGE));

  const kb = new InlineKeyboard();
  for (const t of items) {
    const icon = t.status === 'PROCESSING' ? '🛠' : t.status === 'CLOSE' ? '✅' : SEVERITY_LABEL[t.severity].split(' ')[0];
    kb.text(`${icon} #${t.id} ${cut(t.title, 48)}`, `t:v:${t.id}`).row();
  }
  if (pages > 1) {
    const suffix = orderId ? `:${orderId}` : '';
    if (page > 1) kb.text('◀️', `tl:${page - 1}${suffix}`);
    kb.text(`${page}/${pages}`, 'noop');
    if (page < pages) kb.text('▶️', `tl:${page + 1}${suffix}`);
    kb.row();
  }
  if (orderId) kb.text('« К заданию', `o:v:${orderId}`);
  const head = orderId ? `<b>🎫 Тикеты задания #${orderId}</b>` : '<b>🎫 Открытые тикеты</b>';
  return { text: items.length ? `${head} - ${res.total + processing.total}` : `${head}\nНет 🎉`, keyboard: kb };
}

export async function ticketView(id: number): Promise<View> {
  const t = await tickets.getById(id);
  const text = [
    `<b>🎫 Тикет #${t.id}</b> · ${SEVERITY_LABEL[t.severity]}`,
    `<b>${esc(t.title)}</b>`,
    `Источник: ${t.source} · статус: ${t.status} · ${fmtDate(t.createdAt)}`,
    t.massage ? `\n<pre>${esc(cut(t.massage, 1500))}</pre>` : ''
  ]
    .filter(Boolean)
    .join('\n');
  const kb = new InlineKeyboard();
  if (t.status !== 'CLOSE') kb.text('✅ Закрыть', `t:c:${t.id}`);
  if (t.status === 'OPEN') kb.text('🛠 В работу', `t:p:${t.id}`);
  kb.row();
  if (t.order) kb.text(`📦 Задание #${t.order.id}`, `o:v:${t.order.id}`).row();
  t.screenshot
    .filter(s => s.url.startsWith('https://'))
    .slice(0, 3)
    .forEach((s, i) => kb.url(`🖼 Скриншот ${i + 1}`, s.url));
  kb.row().text('« К тикетам', 'tl:1');
  return { text, keyboard: kb };
}

/** Короткое уведомление о новом тикете */
export function ticketAlertView(t: {
  id: number;
  title: string;
  massage: string | null;
  severity: TicketSeverity;
  orderId: number | null;
  dedupeKey?: string | null;
}): View {
  const text = [`🚨 <b>${SEVERITY_LABEL[t.severity]}</b> · тикет #${t.id}`, `<b>${esc(t.title)}</b>`, t.massage ? esc(cut(t.massage, 600)) : '']
    .filter(Boolean)
    .join('\n');
  const kb = new InlineKeyboard();
  // Товар есть на складе - решение прямо из уведомления
  if (t.orderId && t.dedupeKey === `order:${t.orderId}:stock`) {
    kb.text('🏭 От поставщика', `o:dS:${t.orderId}`).text('🏠 Со своего склада', `o:dO:${t.orderId}`).row();
  }
  // Покупатель в BlackBox - решение прямо из уведомления (действия проверяют статус: если уже решено, ответят ошибкой)
  if (t.orderId && t.dedupeKey === `order:${t.orderId}:buyer`) {
    kb.text('▶️ Всё равно отправить', `o:dS:${t.orderId}`).text('🚫 Снять', `o:c:${t.orderId}`).row();
  }
  // Товары от разных поставщиков - выбор в карточке задания (там кнопка на каждого кандидата)
  if (t.orderId && t.dedupeKey === `order:${t.orderId}:supplier-choice`) {
    kb.text('🏭 Выбрать поставщика', `o:v:${t.orderId}`).row();
  }
  kb.text('🎫 Открыть', `t:v:${t.id}`);
  if (t.orderId) kb.text(`📦 Задание #${t.orderId}`, `o:v:${t.orderId}`);
  kb.row().text('✅ Закрыть', `t:c:${t.id}`);
  return { text, keyboard: kb };
}

// ---------------------------------------------------------------------------
// CRM
// ---------------------------------------------------------------------------

export async function crmView(user: BotUser): Promise<View> {
  const st = await sync.getStatus();
  const outbox = await writeback.counts();
  const text = [
    '<b>🔄 Синхронизация с SalesDrive</b>',
    `Опрос: ${st.enabled ? '✅ включён' : '⏸ на паузе'}, каждые ${st.intervalSec} с`,
    `Последний запуск: ${ago(st.lastRunAt)} · успешный: ${ago(st.lastSuccessAt)}`,
    st.lastError ? `⚠️ <code>${esc(cut(st.lastError, 300))}</code>` : '',
    `Курсор: ${fmtDate(st.cursor)}`,
    `Запись в CRM: ожидают ${outbox.PENDING ?? 0} · отправлено ${outbox.SENT ?? 0} · ошибки ${outbox.FAILED ?? 0}`,
    `Поля: <code>${esc(st.fields.autoOrder)}</code>, <code>${esc(st.fields.setupTransportNumber)}</code>, <code>${esc(st.fields.taskId)}</code>`
  ]
    .filter(Boolean)
    .join('\n');
  const kb = new InlineKeyboard().text('🔄 Синхронизировать', 'c:run').text('📤 Отправить очередь', 'c:flush').row();
  if ((outbox.FAILED ?? 0) > 0) kb.text(`❗ Ошибки записи (${outbox.FAILED})`, 'c:of').row();
  if (user.role === 'ADMIN') {
    kb.text(st.enabled ? '⏸ Пауза' : '▶️ Возобновить', st.enabled ? 'c:pause' : 'c:resume').row();
    for (const sec of [120, 180, 300, 600]) kb.text(`${st.intervalSec === sec ? '· ' : ''}${sec / 60} мин`, `c:i:${sec}`);
    kb.row();
  }
  kb.text('🔁 Обновить', 'c:v');
  return { text, keyboard: kb };
}

export async function outboxFailedView(): Promise<View> {
  const res = await writeback.list({ status: 'FAILED', page: 1, limit: 10 });
  const text = res.items.length
    ? ['<b>❗ Ошибки записи в CRM</b>', ...res.items.map(i => `#${i.id} · CRM ${esc(i.crmId)} · ${esc(i.kind)}\n<code>${esc(cut(i.lastError, 150))}</code>`)].join('\n\n')
    : 'Ошибок записи нет ✅';
  const kb = new InlineKeyboard();
  for (const i of res.items) kb.text(`🔁 Повторить #${i.id}`, `c:or:${i.id}`).row();
  kb.text('« Назад', 'c:v');
  return { text, keyboard: kb };
}

// ---------------------------------------------------------------------------
// Поставщики
// ---------------------------------------------------------------------------

export async function suppliersView(user: BotUser): Promise<View> {
  const list = await suppliers.list({});
  const text = [
    '<b>🏭 Поставщики</b>',
    '🚚 - ТТН создаёт поставщик · 🏷 - по нашей ТТН (номер) · 📄 - по нашей ТТН (номер + PDF)',
    '🔀 - оба варианта (номер) · 🔀📄 - оба варианта (номер + PDF); есть ТТН в заявке - наша, нет - поставщика',
    '',
    ...list.map(
      s =>
        `${supplierTtnIcon(s)} ${esc(s.name ?? s.crmLabel ?? `#${s.id}`)}${s.code ? ` (${esc(s.code)})` : ''} · crm ${s.crmId ?? '-'}${s.hasCredentials ? ' · 🔑' : ''}${s.status ? '' : ' · выкл.'}`
    )
  ].join('\n');
  const kb = new InlineKeyboard();
  if (user.role === 'ADMIN') {
    list.forEach((s, i) => {
      kb.text(`${supplierTtnIcon(s)} ${s.code ?? s.name ?? s.id}`, `s:t:${s.id}`);
      if (i % 3 === 2) kb.row();
    });
    kb.row();
  }
  return {
    text: user.role === 'ADMIN' ? `${text}\n\nНажмите на поставщика, чтобы переключить режим: 🚚 → 🏷 → 📄 → 🔀 → 🔀📄 → 🚚` : text,
    keyboard: kb
  };
}

// ---------------------------------------------------------------------------
// API-ключи (ADMIN)
// ---------------------------------------------------------------------------

export async function keysView(): Promise<View> {
  const keys = await apiKeys.list({ includeRevoked: false });
  const text = keys.length
    ? [
        '<b>🔑 API-ключи</b>',
        ...keys.map(
          k =>
            `${k.isActive ? '🟢' : '⚪️'} <b>${esc(k.name)}</b> <code>${esc(k.prefix)}</code>\n   использован ${ago(k.lastUsedAt)}${k.lastUsedIp ? ` с ${esc(k.lastUsedIp)}` : ''}${k.expiresAt ? ` · до ${fmtDate(k.expiresAt)}` : ''}`
        ),
        '',
        'Создавать ключи - в панели (ключ показывается один раз).'
      ].join('\n')
    : 'Ключей нет. Создайте в панели.';
  const kb = new InlineKeyboard();
  for (const k of keys) {
    kb.text(`${k.isActive ? '⏸ Выключить' : '▶️ Включить'} ${k.name}`, `k:t:${k.id}`).text('🗑', `k:r:${k.id}`).row();
  }
  return { text, keyboard: kb };
}

// ---------------------------------------------------------------------------
// Уведомления
// ---------------------------------------------------------------------------

export function kindsView(user: BotUser): View {
  const keyboard = new InlineKeyboard();
  for (const [key, label] of Object.entries(notificationKinds)) {
    keyboard.text((user.mutedKinds?.includes(key) ? '🔕 ' : '✅ ') + label, 'n:k:' + key).row();
  }
  keyboard.text('Назад', 'n:v');
  return { keyboard, text: '<b>Типы уведомлений</b>\nНажмите для переключения. Действует общий порог важности. Тикеты сохраняются в панели.' };
}

export function settingsView(user: BotUser): View {
  const text = [
    '<b>⚙️ Уведомления</b>',
    `Уведомления о тикетах: ${user.notify ? '✅ включены' : '🔕 выключены'}`,
    `Минимальная важность: ${SEVERITY_LABEL[user.minSeverity]}`,
    '',
    `Вы: <b>${esc(user.username)}</b> (${user.role})`
  ].join('\n');
  const kb = new InlineKeyboard()
    .text(user.notify ? '🔕 Выключить' : '🔔 Включить', 'n:t')
    .text('🛡 Мониторинг отказов', 'm:v')
    .row();
  (['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const).forEach(s =>
    kb.text(`${user.minSeverity === s ? '· ' : ''}${SEVERITY_LABEL[s]}`, `n:s:${s}`)
  );
  kb.row().text('🔔 Типы уведомлений', 'n:k');
  kb.row().text('🔓 Отвязать Telegram', 'n:u');
  return { text, keyboard: kb };
}

// ---------------------------------------------------------------------------
// Мониторинг отказов
// ---------------------------------------------------------------------------

export async function monitoringView(user: BotUser): Promise<View> {
  const st = await refusals.monitorStatus();
  const c = st.settings;
  const today = Object.entries(st.refusalsToday)
    .map(([stage, n]) => `${refusals.STAGE_LABEL[stage as keyof typeof refusals.STAGE_LABEL] ?? stage}: ${n}`)
    .join(', ');
  const text = [
    '<b>🛡 Мониторинг отказов покупателя</b>',
    `Состояние: ${c.enabled ? '✅ включён' : '⏸ выключен'}`,
    `Проверка SalesDrive: каждые ${Math.round(c.intervalSec / 60)} мин`,
    `Следим за заказом: ${c.windowHours} ч после создания задания`,
    `Статусы отказа (ID): ${st.refusalStatusIds.length ? st.refusalStatusIds.join(', ') : '- не заданы (🗂 Статусы CRM)'}`,
    `Причина отказа в заявке = отказ: ${c.useRejectionReason ? 'да' : 'нет'}`,
    `Отказ до отправки поставщику - снять задание: ${c.autoCancelBeforeSupplier ? 'да' : 'нет'}`,
    '',
    `Последняя проверка: ${ago(st.lastRunAt)}`,
    st.lastError ? `⚠️ <code>${esc(cut(st.lastError, 200))}</code>` : '',
    `Отказов сегодня: ${today || 'нет'}`
  ]
    .filter(l => l !== '')
    .join('\n');

  const kb = new InlineKeyboard();
  if (user.role === 'ADMIN') {
    kb.text(c.enabled ? '⏸ Выключить' : '▶️ Включить', 'm:e').text('🔎 Проверить сейчас', 'm:run').row();
    for (const sec of [120, 300, 600, 900, 1800]) kb.text(`${c.intervalSec === sec ? '· ' : ''}${sec / 60} мин`, `m:i:${sec}`);
    kb.row();
    for (const h of [24, 48, 72, 168]) kb.text(`${c.windowHours === h ? '· ' : ''}${h} ч`, `m:w:${h}`);
    kb.row();
    kb.text(`${c.autoCancelBeforeSupplier ? '✅' : '▫️'} Снимать до отправки`, 'm:a')
      .text(`${c.useRejectionReason ? '✅' : '▫️'} По причине отказа`, 'm:r')
      .row()
      .text('🗂 Статусы отказа', 'cs:v')
      .row();
  }
  kb.text('🔁 Обновить', 'm:v');
  return { text, keyboard: kb };
}

// ---------------------------------------------------------------------------
// Настройки: справочник статусов CRM, колонка статуса, мастер, меню
// ---------------------------------------------------------------------------

const ROLE_SHORT: Record<settingsSvc.CrmStatusRole, string> = {
  REFUSAL: '🛑 отказ',
  SHIPPED: '📦 отправлено',
  ON_PLACED: '✅ размещён',
  ON_TTN: '🏷 ТТН',
  ON_FAILED: '❌ ошибка',
  DELIVERED: '📦 забрал',
  RETURNED: '↩️ возврат'
};

export async function crmStatusesView(user: BotUser): Promise<View> {
  const { items } = await settingsSvc.get('crmStatuses');
  const text = [
    '<b>🗂 Статусы заявки в SalesDrive</b>',
    'Сопоставьте статусы вашей CRM с ролями в сервисе. ID можно указать позже',
    'или загрузить список из SalesDrive кнопкой «⬇️ Загрузить из CRM» (роли сохранятся).',
    '',
    ...items.map(
      (i, n) =>
        `${n + 1}. <b>${esc(i.name)}</b> - ID ${i.id ?? '<i>не задан</i>'}${i.roles.length ? ' · ' + i.roles.map(r => ROLE_SHORT[r]).join(', ') : ''}`
    ),
    '',
    '🛑 отказ - мониторинг отказов покупателя',
    '✅ / 🏷 / ❌ - сервис сам ставит этот статус заявке при размещении / получении ТТН / ошибке'
  ].join('\n');
  const kb = new InlineKeyboard();
  if (user.role === 'ADMIN') {
    items.forEach((i, n) => {
      kb.text(`✏️ ID ${cut(i.name, 18)}`, `cs:id:${n}`).text('🎭 Роли', `cs:r:${n}`).text('🗑', `cs:d:${n}`).row();
    });
    kb.text('➕ Добавить статус', 'cs:add').row();
    kb.text('⬇️ Загрузить из CRM (статусы, оплата, доставка)', 'cs:imp').row();
  }
  kb.text('« Настройки', 'cfg');
  return { text, keyboard: kb };
}

export async function crmStatusRolesView(index: number): Promise<View> {
  const { items } = await settingsSvc.get('crmStatuses');
  const item = items[index];
  if (!item) return { text: 'Статус не найден', keyboard: new InlineKeyboard().text('« Назад', 'cs:v') };
  const kb = new InlineKeyboard();
  for (const [role, label] of Object.entries(settingsSvc.CRM_STATUS_ROLES) as Array<[settingsSvc.CrmStatusRole, string]>) {
    kb.text(`${item.roles.includes(role) ? '☑️' : '⬜️'} ${label}`, `cs:R:${index}:${role}`).row();
  }
  kb.text('« К статусам', 'cs:v');
  return { text: `<b>🎭 Роли статуса «${esc(item.name)}»</b> (ID ${item.id ?? 'не задан'})`, keyboard: kb };
}

export async function taskStatusMapView(user: BotUser): Promise<View> {
  const setup = await taskStatusSetup();
  const text = [
    '<b>🧭 Колонка «Статус автозамовлення»</b>',
    `Поле в CRM: ${setup.field ? `<code>${esc(setup.field)}</code>` : '⚠️ не задано (SALESDRIVE_FIELD_TASK_STATUS)'}`,
    'Если поле - список, укажите ID опции для каждого статуса. Без ID пишется текст.',
    '',
    ...setup.statuses.map(s => `${s.crmValue !== null ? '✅' : '▫️'} ${esc(s.label)} - ${esc(String(s.crmValue ?? 'текст'))}`)
  ].join('\n');
  const kb = new InlineKeyboard();
  if (user.role === 'ADMIN') {
    setup.statuses.forEach((s, i) => {
      kb.text(`${s.crmValue !== null ? '✅' : '✏️'} ${cut(s.label, 28)}`, `ts:${s.code}`);
      if (i % 2 === 1) kb.row();
    });
    kb.row().text('↩️ Сбросить всё (писать текст)', 'ts:clear').row();
  }
  kb.text('« Настройки', 'cfg');
  return { text, keyboard: kb };
}

const STATUS_ICON = { ok: '✅', warn: '⚠️', off: '⏸' } as const;

/** Шаги мастера: ключ пункта чек-листа -> кнопки раздела */
function stepActions(key: string, kb: InlineKeyboard) {
  switch (key) {
    case 'salesdrive':
      kb.text('🔌 Проверить подключение', 'cfg:test').text('🔄 Синхронизировать', 'c:run');
      break;
    case 'crmFields':
      kb.text('🔌 Проверить поля на заявке', 'cfg:test');
      break;
    case 'writeback':
      kb.text('❗ Ошибки записи', 'c:of').text('📤 Отправить очередь', 'c:flush');
      break;
    case 'crmStatuses':
      kb.text('🗂 Справочник статусов', 'cs:v');
      break;
    case 'taskStatusColumn':
      kb.text('🧭 Сопоставить статусы', 'ts:v');
      break;
    case 'refusals':
      kb.text('🛡 Мониторинг отказов', 'm:v');
      break;
    case 'suppliers':
      kb.text('🏭 Поставщики', 'sup');
      break;
    case 'bas':
      kb.text('🔑 API-ключи', 'k:v');
      break;
    case 'telegram':
      kb.text('🔔 Уведомления', 'n:v');
      break;
  }
  kb.row();
}

export async function setupView(): Promise<View> {
  const cl = await buildChecklist();
  const text = [
    `<b>🧙 Мастер настройки</b> - готово ${cl.done} из ${cl.total}`,
    'Пройдите пункты по порядку - так ничего не упустите.',
    '',
    ...cl.items.map((it, i) => `${STATUS_ICON[it.status]} ${i + 1}. ${esc(it.title)}${it.status !== 'ok' && it.todo ? `\n      → ${esc(it.todo)}` : ''}`)
  ].join('\n');
  const kb = new InlineKeyboard();
  cl.items.forEach((it, i) => {
    kb.text(`${STATUS_ICON[it.status]} ${i + 1}. ${cut(it.title, 26)}`, `w:${i}`);
    if (i % 2 === 1) kb.row();
  });
  kb.row().text('▶️ Начать с первого', 'w:0').text('🔁 Обновить', 'w:list');
  return { text, keyboard: kb };
}

export async function setupStepView(index: number): Promise<View> {
  const cl = await buildChecklist();
  const i = Math.max(0, Math.min(index, cl.items.length - 1));
  const it = cl.items[i]!;
  const text = [
    `<b>Шаг ${i + 1} из ${cl.total}: ${esc(it.title)}</b> ${STATUS_ICON[it.status]}`,
    '',
    ...it.details.map(d => esc(d)),
    it.status !== 'ok' && it.todo ? `\n👉 <b>${esc(it.todo)}</b>` : it.status === 'ok' ? '\nГотово ✅' : ''
  ].join('\n');
  const kb = new InlineKeyboard();
  stepActions(it.key, kb);
  if (i > 0) kb.text('◀️ Назад', `w:${i - 1}`);
  kb.text('☰ Чек-лист', 'w:list');
  if (i < cl.total - 1) kb.text('Далее ▶️', `w:${i + 1}`);
  else kb.text('🏁 Готово', 'w:list');
  return { text, keyboard: kb };
}

export function configMenuView(user: BotUser): View {
  const text = [
    '<b>⚙️ Настройки</b>',
    user.role === 'ADMIN' ? 'Выберите раздел. «Мастер» проведёт по всем пунктам по порядку.' : 'Просмотр. Изменять настройки может администратор.'
  ].join('\n');
  const kb = new InlineKeyboard()
    .text('🧙 Мастер настройки', 'w:list')
    .row()
    .text('🗂 Статусы CRM', 'cs:v')
    .text('🧭 Колонка статуса', 'ts:v')
    .row()
    .text('🛡 Мониторинг отказов', 'm:v')
    .text('🔄 Синхронизация', 'c:v')
    .row()
    .text('🏭 Поставщики', 'sup')
    .text('🔑 API-ключи', 'k:v')
    .row()
    .text('🔔 Мои уведомления', 'n:v')
    .text('🔌 Проверить CRM', 'cfg:test');
  return { text, keyboard: kb };
}
