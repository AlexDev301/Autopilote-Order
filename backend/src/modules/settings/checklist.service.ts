import { env } from '@/config/env';
import { decryptJson } from '@/lib/crypto';
import { prisma } from '@/lib/prisma';
import { checkS3 } from '@/lib/s3';
import { CRM_TASK_STATUSES } from '@/modules/crm/crm-task-status';
import { pickForMode, supplierModes } from '@/modules/templates/templates.service';
import * as stockCheck from '@/modules/product-lookup/stock-check.service';
import * as buyerCheck from '@/modules/blackbox/buyer-check.service';
import * as settings from './settings.service';

export type CheckStatus = 'ok' | 'warn' | 'off';
export type CheckItem = {
  key: string;
  title: string;
  status: CheckStatus;
  details: string[];
  /** Что сделать (если не ok) */
  todo?: string;
};

/** Чек-лист настройки сервиса «с нуля»: идёт по всем частям и показывает, что ещё не сделано */
export async function buildChecklist() {
  const [crmState, s3, statuses, taskValues, refusal, refusalIds, outboxAuthFailed, apiKeys, links, suppliers, templates, usedSuppliers, lastOrder] =
    await Promise.all([
      prisma.crmSyncState.findUnique({ where: { id: 'salesdrive' } }),
      checkS3(),
      settings.get('crmStatuses'),
      settings.get('crmTaskStatusValues'),
      settings.get('refusalMonitoring'),
      settings.refusalStatusIds(),
      prisma.crmOutbox.count({ where: { status: 'FAILED', lastError: { contains: 'редагування' } } }),
      prisma.apiKey.count({ where: { isActive: true, revokedAt: null } }),
      prisma.telegramLink.findMany({ include: { user: { select: { role: true } } } }),
      prisma.supplier.findMany({ where: { status: true }, select: { id: true, name: true, crmId: true, ttnMode: true, ttnFileRequired: true, authLogin: true } }),
      prisma.supplierTemplate.findMany({ where: { kind: 'ORDER', isActive: true }, select: { supplierId: true, appliesTo: true } }),
      prisma.order.groupBy({ by: ['supplierId'], where: { supplierId: { not: null } }, _count: { _all: true } }),
      prisma.order.findFirst({ orderBy: { id: 'desc' }, select: { crmPayload: true } })
    ]);

  const items: CheckItem[] = [];

  // 1. SalesDrive
  items.push({
    key: 'salesdrive',
    title: 'Подключение к SalesDrive',
    status: !env.SALESDRIVE_API_KEY ? 'off' : crmState?.lastError ? 'warn' : crmState?.lastSuccessAt ? 'ok' : 'warn',
    details: [
      `Адрес: ${env.SALESDRIVE_URL}`,
      `Ключ API: ${env.SALESDRIVE_API_KEY ? 'задан' : 'не задан'}`,
      `Последняя успешная синхронизация: ${crmState?.lastSuccessAt?.toISOString() ?? 'не было'}`,
      ...(crmState?.lastError ? [`Ошибка: ${crmState.lastError.slice(0, 200)}`] : [])
    ],
    todo: !env.SALESDRIVE_API_KEY
      ? 'Задайте SALESDRIVE_URL и SALESDRIVE_API_KEY в .env (ключ с правами «Заявки - читання» и «редагування»)'
      : !crmState?.lastSuccessAt
        ? 'Запустите синхронизацию и проверьте, что заявки приходят'
        : undefined
  });

  // 2. Поля заявки
  const sample = lastOrder ? decryptJson<Record<string, unknown>>(lastOrder.crmPayload) : null;
  const fieldChecks: Array<[string, string, boolean | null]> = [
    ['Автозамовлення', env.SALESDRIVE_FIELD_AUTO_ORDER, sample ? env.SALESDRIVE_FIELD_AUTO_ORDER in sample : null],
    ['Авто ТТН', env.SALESDRIVE_FIELD_SETUP_TTN, sample ? env.SALESDRIVE_FIELD_SETUP_TTN in sample : null],
    ['ID Автозамовлення', env.SALESDRIVE_FIELD_TASK_ID, sample ? env.SALESDRIVE_FIELD_TASK_ID in sample : null]
  ];
  const missing = fieldChecks.filter(f => f[2] === false);
  items.push({
    key: 'crmFields',
    title: 'Поля заявки в CRM',
    status: !sample ? 'warn' : missing.length ? 'warn' : 'ok',
    details: fieldChecks.map(([label, key, seen]) => `${seen === null ? '•' : seen ? '✓' : '✗'} ${label}: ${key}`),
    todo: !sample
      ? 'Пока нет ни одной заявки - проверьте поля через «Проверить подключение» (одна заявка из CRM)'
      : missing.length
        ? `В заявке не найдены поля: ${missing.map(m => m[1]).join(', ')} - проверьте ключи API полей в .env`
        : undefined
  });

  // 3. Запись в CRM
  items.push({
    key: 'writeback',
    title: 'Запись в CRM (ID задания, ТТН, статусы)',
    status: !env.SALESDRIVE_WRITEBACK_ENABLED ? 'off' : outboxAuthFailed ? 'warn' : 'ok',
    details: [
      `Запись: ${env.SALESDRIVE_WRITEBACK_ENABLED ? 'включена' : 'выключена'} (${env.SALESDRIVE_UPDATE_MODE})`,
      ...(outboxAuthFailed ? [`Отказов из-за прав ключа: ${outboxAuthFailed}`] : [])
    ],
    todo: outboxAuthFailed ? 'Дайте ключу SalesDrive право «Заявки - редагування» и повторите ошибки записи' : undefined
  });

  // 4. Статусы CRM (справочник)
  const noId = statuses.items.filter(i => !i.id);
  const roleLine = (role: settings.CrmStatusRole) => {
    const s = statuses.items.filter(i => i.roles.includes(role));
    return `${settings.CRM_STATUS_ROLES[role]}: ${s.length ? s.map(i => `${i.name} (${i.id ?? 'ID не задан'})`).join(', ') : '-'}`;
  };
  items.push({
    key: 'crmStatuses',
    title: 'Статусы заявки CRM (справочник)',
    status: noId.length ? 'warn' : 'ok',
    details: (Object.keys(settings.CRM_STATUS_ROLES) as settings.CrmStatusRole[]).map(roleLine),
    todo: noId.length ? `Укажите ID статусов: ${noId.map(i => i.name).join(', ')}` : undefined
  });

  // 5. Колонка «Статус автозамовлення»
  const mapped = Object.values(taskValues.values).filter(v => v !== null).length;
  const totalCodes = Object.keys(CRM_TASK_STATUSES).length;
  items.push({
    key: 'taskStatusColumn',
    title: 'Колонка «Статус автозамовлення»',
    status: !env.SALESDRIVE_FIELD_TASK_STATUS ? 'off' : mapped === 0 || mapped === totalCodes ? 'ok' : 'warn',
    details: [
      `Поле: ${env.SALESDRIVE_FIELD_TASK_STATUS ?? 'не задано (SALESDRIVE_FIELD_TASK_STATUS)'}`,
      `Ошибка: ${env.SALESDRIVE_FIELD_TASK_ERROR ?? '-'} · Номер у поставщика: ${env.SALESDRIVE_FIELD_SUPPLIER_ORDER ?? '-'}`,
      mapped === 0 ? 'Пишется текст статуса (подходит для текстового поля)' : `Сопоставлено с опциями списка: ${mapped} из ${totalCodes}`
    ],
    todo: !env.SALESDRIVE_FIELD_TASK_STATUS
      ? 'Создайте поле в SalesDrive и впишите ключ в SALESDRIVE_FIELD_TASK_STATUS'
      : mapped > 0 && mapped < totalCodes
        ? 'Поле-список: сопоставьте все статусы с ID опций (иначе для несопоставленных уйдёт текст)'
        : undefined
  });

  // 6. Мониторинг отказов
  items.push({
    key: 'refusals',
    title: 'Мониторинг отказов покупателя',
    status: !refusal.enabled ? 'off' : refusalIds.length ? 'ok' : 'warn',
    details: [
      `Состояние: ${refusal.enabled ? 'включён' : 'выключен'}`,
      `Проверка каждые ${Math.round(refusal.intervalSec / 60)} мин, окно ${refusal.windowHours} ч`,
      `ID статусов отказа: ${refusalIds.length ? refusalIds.join(', ') : 'не заданы'}`
    ],
    todo: !refusal.enabled
      ? 'Включите мониторинг (если нужен)'
      : !refusalIds.length
        ? 'Укажите ID статусов отказа в справочнике статусов CRM'
        : undefined
  });

  // 7. Поставщики
  const withCrm = suppliers.filter(s => s.crmId);
  const modes = {
    supplier: suppliers.filter(s => s.ttnMode === 'SUPPLIER_TTN').length,
    own: suppliers.filter(s => s.ttnMode === 'OWN_TTN' && !s.ttnFileRequired).length,
    ownFile: suppliers.filter(s => s.ttnMode === 'OWN_TTN' && s.ttnFileRequired).length,
    both: suppliers.filter(s => s.ttnMode === 'BOTH').length
  };
  items.push({
    key: 'suppliers',
    title: 'Поставщики и режим отправки',
    status: withCrm.length ? 'ok' : 'warn',
    details: [
      `Активных: ${suppliers.length}, сопоставлено с CRM: ${withCrm.length}`,
      `🚚 ТТН поставщика: ${modes.supplier} · 🏷 наша ТТН: ${modes.own} · 📄 наша ТТН + PDF: ${modes.ownFile} · 🔀 оба варианта: ${modes.both}`,
      ...(modes.both ? [`Для «оба варианта» вариант заявки выбирается полем CRM ${env.SALESDRIVE_FIELD_SUPPLIER_TTN}`] : [])
    ],
    todo: 'Проверьте режим отправки у каждого поставщика (по умолчанию - ТТН создаёт поставщик)'
  });

  // 8. Шаблоны и доступы поставщиков
  const withTemplate = new Set(templates.map(t => t.supplierId));
  const important = suppliers.filter(s => usedSuppliers.some(u => u.supplierId === s.id) || withTemplate.has(s.id));
  const noTemplate = suppliers.filter(s => usedSuppliers.some(u => u.supplierId === s.id) && !withTemplate.has(s.id));
  const noCreds = important.filter(s => !s.authLogin);
  // Шаблоны есть, но не на все варианты отправки (например, есть «по нашей ТТН», нет «ТТН поставщика»)
  const partial = suppliers
    .filter(s => withTemplate.has(s.id))
    .map(s => {
      const own = templates.filter(t => t.supplierId === s.id);
      const missing = supplierModes(s.ttnMode, s.ttnFileRequired).filter(m => !pickForMode(own, m.mode, m.file));
      return { s, missing };
    })
    .filter(x => x.missing.length);
  items.push({
    key: 'templates',
    title: 'Шаблоны и доступы поставщиков',
    status: noTemplate.length || noCreds.length || partial.length ? 'warn' : withTemplate.size ? 'ok' : 'warn',
    details: [
      `С шаблоном: ${withTemplate.size}`,
      ...(noTemplate.length ? [`Есть задания, но нет шаблона: ${noTemplate.map(s => s.name).join(', ')}`] : []),
      ...partial.map(({ s, missing }) => `${s.name}: нет шаблона для варианта ${missing.map(m => `«${m.label}»`).join(', ')}`),
      ...(noCreds.length ? [`Нет логина/пароля кабинета: ${noCreds.map(s => s.name).join(', ')}`] : [])
    ],
    todo:
      noTemplate.length || !withTemplate.size || partial.length
        ? 'Создайте шаблоны в конструкторе панели: универсальный или отдельный на каждый вариант отправки'
        : noCreds.length
          ? 'Задайте доступы к кабинетам поставщиков (PUT /api/suppliers/:id/credentials)'
          : undefined
  });

  // 9. S3 + PDF ТТН
  const needPdf = modes.ownFile > 0;
  items.push({
    key: 's3',
    title: 'Хранилище файлов S3',
    status: s3.ok ? 'ok' : needPdf ? 'warn' : 'off',
    details: [`S3: ${s3.ok ? 'доступно' : s3.error ?? 'не настроено'}`, `PDF ТТН из SalesDrive: ${env.SALESDRIVE_TTN_PDF_ENABLED ? 'включено' : 'выключено'}`],
    todo: !s3.ok ? `Задайте S3_* в .env${needPdf ? ' - есть поставщики, которым нужен PDF ТТН' : ''}` : undefined
  });

  // 10. BAS
  items.push({
    key: 'bas',
    title: 'API-ключ для исполнителя',
    status: apiKeys ? 'ok' : 'warn',
    details: [`Активных ключей: ${apiKeys}`],
    todo: apiKeys ? undefined : 'Создайте API-ключ в панели (POST /api/api-keys) и пропишите его в настройках исполнителя'
  });

  // 11. Telegram
  const admins = links.filter(l => l.user.role === 'ADMIN').length;
  const notifying = links.filter(l => l.notify).length;
  items.push({
    key: 'telegram',
    title: 'Telegram: доступ и уведомления',
    status: !env.TELEGRAM_BOT_TOKEN ? 'off' : admins && notifying ? 'ok' : 'warn',
    details: [`Привязано: ${links.length} (админов ${admins}), с уведомлениями: ${notifying}`],
    todo: !notifying ? 'Включите уведомления хотя бы у одного пользователя' : undefined
  });

  // 12. База товаров и остатки нашего склада (необязательно)
  const lookup = await stockCheck.getStatus();
  items.push({
    key: 'productLookup',
    title: 'База товаров и остатки нашего склада',
    status: !lookup.enabled ? 'off' : lookup.lastError ? 'warn' : 'ok',
    details: lookup.enabled
      ? [
          `Поиск: ${lookup.by}, поле остатка: ${lookup.stockField}`,
          `Ждут проверки: ${lookup.pending}, ждут решения по складу: ${lookup.awaiting}`,
          ...(lookup.lastError ? [`Последняя ошибка: ${lookup.lastError}`] : [])
        ]
      : ['Выключено: задания уходят исполнителю без проверки артикула и остатков склада'],
    todo: !lookup.enabled ? 'Если нужно - задайте PRODUCT_LOOKUP_URL и PRODUCT_LOOKUP_TOKEN (см. .env.example)' : undefined
  });

  // 13. BlackBox - проверка покупателя по чёрному списку
  const bb = await buyerCheck.getStatus();
  const lowQueries = bb.queriesLeft !== null && bb.queriesLeft < env.BLACKBOX_LOW_QUERIES;
  items.push({
    key: 'blackbox',
    title: 'Проверка покупателя в BlackBox',
    status: !bb.enabled ? 'off' : bb.lastError || lowQueries ? 'warn' : 'ok',
    details: bb.enabled
      ? [
          `Порог: от ${bb.settings.holdMinTracks} невыкупов${bb.settings.holdMinLoss ? ` или от ${bb.settings.holdMinLoss} грн убытков` : ''}` +
            `${bb.settings.lookbackMonths ? ` за ${bb.settings.lookbackMonths} мес.` : ''} → ${bb.settings.action === 'HOLD' ? 'ждёт решения оператора' : 'только пометка и тикет'}`,
          `Проверяем: ${bb.settings.scope === 'COD' ? 'только заказы с наложенным платежом' : 'всех покупателей'}, ` +
            (bb.settings.recheck === 'EVERY_ORDER' ? 'каждый заказ заново' : `телефон раз в ${bb.settings.periodHours} ч`),
          `Ждут проверки: ${bb.pending}, ждут решения по BlackBox: ${bb.awaitingDecision}`,
          ...(bb.queriesLeft !== null ? [`Осталось запросов BlackBox: ${bb.queriesLeft}`] : []),
          ...(bb.lastError ? [`Последняя ошибка: ${bb.lastError}`] : [])
        ]
      : [bb.configured ? 'Выключено в настройках: покупатели не проверяются' : 'Выключено: покупатели не проверяются по чёрному списку'],
    todo: !bb.enabled
      ? bb.configured
        ? 'Если нужно - включите в «Настройки → Проверка покупателя (BlackBox)»'
        : 'Если нужно - задайте BLACKBOX_API_KEY (см. .env.example)'
      : lowQueries
        ? 'Пополните пакет запросов в кабинете BlackBox'
        : undefined
  });

  const done = items.filter(i => i.status === 'ok').length;
  return { items, done, total: items.length };
}
