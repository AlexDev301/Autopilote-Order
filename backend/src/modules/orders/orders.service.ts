import { displayStatus, statusIndex } from '@/modules/crm/order-status';
import { checkBeforeSubmit } from './check-before-submit';
import { hasScopes } from '@/modules/api-keys/api-key.scopes';
import * as funds from '@/modules/suppliers/balance-gate';
import * as supplierHealth from '@/modules/suppliers/supplier-health';
import { MISSING_CREDENTIALS, NO_CREDENTIALS_REASON, suppliersMissingCredentials } from '@/modules/suppliers/credentials-gate';
import { getAdapter } from '@/modules/suppliers/api/registry';
import { normalizeTtn, TTN_FORMAT_ERROR } from './ttn-format';
import { env } from '@/config/env';
import crypto from 'node:crypto';
import { Prisma } from '@/generated/prisma/client';
import type { TaskStatus, TtnMode, UserRole } from '@/generated/prisma/enums';
import { dependsOnTtn, policyForSupplierId } from './ttn-policy';
import { decryptJson, decryptOpt } from '@/lib/crypto';
import { prisma } from '@/lib/prisma';
import { orderPage } from './order-totals';
import * as crm from '@/modules/crm/crm-writeback.service';
import * as settings from '@/modules/settings/settings.service';
import * as files from '@/modules/files/files.service';
import * as ttnPdf from './ttn-pdf.service';
import type { ScreenshotInput } from '@/modules/tickets/tickets.service';
import * as tickets from '@/modules/tickets/tickets.service';
import { dropReason, reasonTicketKey } from './decision-reasons';
import { HttpError } from '@/shared/errors/http-error';
import * as stockCheck from '@/modules/product-lookup/stock-check.service';
import * as buyerCheck from '@/modules/blackbox/buyer-check.service';
import * as calls from '@/modules/calls/call-list.service';
import * as supplierStatuses from '@/modules/suppliers/supplier-statuses.service';
import * as baseSupplier from '@/modules/product-lookup/base-supplier';
import { stripSkuSuffix } from '@/modules/suppliers/sku-suffix';
import type { AuthContext } from '@/shared/types/express';
import { syncBalanceAlerts } from '@/modules/suppliers/balance-alert';
import { applyMoney, attachScreenshots, moneyFrom } from './bas-report';
import type {
  ClaimDto,
  ListOrdersQuery,
  UnavailableDto,
  MarketplaceResultDto,
  PlacementResultDto,
  TtnDto,
  UpdateOrderDto
} from './orders.schema';

const include = {
  customer: true,
  supplier: {
    select: { id: true, name: true, code: true, crmId: true, ttnMode: true, ttnFileRequired: true, skuSuffix: true, paymentMode: true, paymentNote: true, trackBalance: true, checkCrmBeforeSubmit: true, codBalanceRequired: true, codPaymentCrmIds: true }
  },
  paymentMethod: { select: { id: true, name: true, crmId: true } },
  deliveryMethod: { select: { id: true, name: true, crmId: true } },
  items: {
    include: { product: { select: { id: true, name: true, model: true, article: true, crmId: true } } },
    orderBy: { id: 'asc' as const }
  },
  // Сколько скриншотов BAS сохранено по заданию (после ротации - сколько осталось)
  _count: { select: { files: { where: { kind: 'SCREENSHOT' as const } } } }
} satisfies Prisma.OrderInclude;

type OrderWithRelations = Prisma.OrderGetPayload<{ include: typeof include }>;

/**
 * Расшифровываем ПДн для выдачи и подставляем ссылку на файл ТТН.
 * Сырой ответ CRM большой и содержит ПДн - отдаём только по запросу.
 */
async function present(order: OrderWithRelations, includeRaw = false, includeBuyerReport = false, auth?: AuthContext, waits?: Awaited<ReturnType<typeof funds.waiting>>) {
  const readFiles = auth?.type !== 'apiKey' || hasScopes(auth.scopes, ['files:read']);
  // claimToken наружу не отдаём - его получает только BAS в ответе на claim.
  // Отчёт BlackBox (ФИО, невыкупы) - только пользователям панели в карточке задания, не BAS и не в списке
  const { crmPayload, recipientPhoneHash: _h, customer, claimToken: _ct, checkToken: _check, buyerReport, _count, ...rest } = order;
  const { phoneHash: _ph, ...cust } = customer;
  const reason = blockedReason(order, await buyerCheck.isActive(),
    order.supplierId !== null && (await suppliersMissingCredentials()).has(order.supplierId));
  const wait = !reason && order.taskStatus === 'NEW' && order.supplier?.trackBalance && order.supplier.paymentMode === 'BALANCE'
    ? (waits ?? await funds.waiting([order.id])).get(order.id) : null;
  return {
    ...rest,
    recipientName: decryptOpt(order.recipientName),
    recipientPhone: decryptOpt(order.recipientPhone),
    deliveryAddress: decryptOpt(order.deliveryAddress),
    deliveryStreet: decryptOpt(order.deliveryStreet),
    deliveryHouse: decryptOpt(order.deliveryHouse),
    deliveryFlat: decryptOpt(order.deliveryFlat),
    comment: decryptOpt(order.comment),
    supplierComment: decryptOpt(order.supplierComment),
    customer: {
      ...cust,
      first_name: decryptOpt(customer.first_name) ?? '',
      last_name: decryptOpt(customer.last_name),
      phone: decryptOpt(customer.phone)
    },
    // Почему задание (ещё) не выдаётся BAS - для панели
    blockedReason: wait ? `${wait.label}. ${wait.reason}` : reason,
    balanceWait: wait?.label ?? null,
    screenshotCount: _count.files,
    // Ссылка на PDF ТТН: загруженный в S3 файл (подписанная ссылка) или внешний URL
    ttnFileKey: readFiles ? order.ttnFileKey : null,
    ttnFileUrl: readFiles ? order.ttnFileUrl : null,
    ttnFileDownloadUrl: readFiles
      ? (await files.urlForKey(order.ttnFileKey, `ТТН-${order.originalId}.pdf`)) ?? order.ttnFileUrl
      : null,
    ...(includeRaw && { crmPayload: decryptJson(crmPayload) }),
    buyerReport: includeBuyerReport ? buyerCheck.reportOf(buyerReport) : null
  };
}

function blockedReason(o: {
  taskStatus: TaskStatus;
  placementUncertain: boolean;
  stockCheckedAt: Date | null;
  stockCheckError: string | null;
  decisionReasons: string[];
  buyerCheckedAt: Date | null;
  buyerCheckError: string | null;
  autoOrder: boolean;
  supplierId: number | null;
  deliveryNumber: string | null;
  ttnFileKey: string | null;
  ttnMode: TtnMode | null;
  ttnFileRequired: boolean;
  refusedAt: Date | null;
  dataIssue: string | null;
  retryAt: Date | null;
}, buyerCheckActive = false, missingCredentials = false): string | null {
  if (o.taskStatus === 'AWAITING_DECISION') {
    const why = [
      o.decisionReasons.includes('OWN_STOCK') && 'товар есть на нашем складе',
      o.decisionReasons.includes('BUYER_RISK') && 'покупатель в чёрном списке BlackBox',
      o.decisionReasons.includes('SUPPLIER_CHOICE') && 'товары у разных поставщиков - выберите поставщика'
    ].filter(Boolean);
    return `Ждёт решения оператора: ${why.length ? why.join(', ') : 'выберите, откуда отправка'}`;
  }
  if (o.taskStatus === 'OWN_STOCK') return 'Отправка со своего склада - исполнитель задание не выполняет';
  if (o.taskStatus !== 'NEW') return null;
  if (o.placementUncertain) return 'Проверьте в кабинете поставщика, был ли оформлен заказ, и подтвердите результат перед повтором';
  if (o.refusedAt) return 'Покупатель отказался от заказа';
  if (o.dataIssue) return `Проблема с данными заявки: ${o.dataIssue}`;
  if (!o.autoOrder) return 'В CRM снята галочка «Автозамовлення»';
  if (!o.supplierId) return 'Не назначен поставщик';
  if (!o.ttnMode) return 'Не задан режим ТТН';
  if (o.ttnMode === 'OWN_TTN' && !o.deliveryNumber) return 'Отправка по нашей ТТН, а в заявке CRM нет ТТН';
  if (o.ttnMode === 'OWN_TTN' && o.ttnFileRequired && !o.ttnFileKey) return 'Ждём PDF ТТН из SalesDrive';
  if (missingCredentials) return NO_CREDENTIALS_REASON;
  if (o.retryAt && o.retryAt > new Date()) {
    return `Повтор после временной ошибки исполнителя - не раньше ${o.retryAt.toLocaleTimeString('ru-RU', { timeZone: env.SALESDRIVE_TIMEZONE, hour: '2-digit', minute: '2-digit' })}`;
  }
  if (stockCheck.isEnabled() && !o.stockCheckedAt) {
    return o.stockCheckError
      ? `Не удалось проверить товары по базе: ${o.stockCheckError}`
      : 'Проверяем товары по базе и остатки нашего склада';
  }
  if (buyerCheckActive && !o.buyerCheckedAt) {
    return o.buyerCheckError
      ? `Не удалось проверить покупателя в BlackBox: ${o.buyerCheckError}`
      : 'Проверяем покупателя в BlackBox';
  }
  return null;
}

function screenshotsFrom(dto: { screenshotUrl?: string; screenshotKey?: string }): ScreenshotInput[] | undefined {
  const list: ScreenshotInput[] = [];
  if (dto.screenshotUrl) list.push({ url: dto.screenshotUrl });
  if (dto.screenshotKey) list.push({ storageKey: dto.screenshotKey });
  return list.length ? list : undefined;
}

function lockOwner(auth: AuthContext | undefined) {
  if (!auth) return 'unknown';
  return auth.type === 'apiKey' ? `apikey:${auth.apiKeyId}` : `user:${auth.userId}`;
}

export async function list(q: ListOrdersQuery, auth?: AuthContext) {
  // Итоги и строки одной страницы читаем в одном снимке, даже когда исполнитель меняет статус.
  const { items, total, totals } = await prisma.$transaction(async tx => {
    const { ids, total, totals } = await orderPage(tx, q);
    const items = await tx.order.findMany({
      where: { id: { in: ids } }, include, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]
    });
    return { items, total, totals };
  }, { isolationLevel: 'RepeatableRead' });

  return {
    ...(totals && { totals }),
    items: await (async () => {
      // Цвет статуса у поставщика - одним запросом на страницу
      const ids = items.filter(o => o.taskStatus === 'NEW' && o.supplier?.trackBalance && o.supplier.paymentMode === 'BALANCE').map(o => o.id);
      const [colors, waits, index] = await Promise.all([supplierStatuses.colorsFor(items), funds.waiting(ids), statusIndex()]);
      return Promise.all(items.map(async o => ({ ...(await present(o, q.includeRaw, false, auth, waits)), ...displayStatus(o, index), supplierStatusColor: colors.get(o.id) ?? null })));
    })(),
    total,
    page: q.page,
    limit: q.limit
  };
}

/** Скриншоты задания (для карточки в панели): свежие ссылки, шаг, когда снят */
export async function screenshots(id: number) {
  await findOrThrow(id);
  const rows = await prisma.storedFile.findMany({
    where: { orderId: id, kind: 'SCREENSHOT' },
    orderBy: { createdAt: 'asc' }
  });
  return Promise.all(
    rows.map(async f => ({
      id: f.id,
      key: f.key,
      step: f.stepName,
      phase: f.phase,
      size: f.size,
      mimeType: f.mimeType,
      createdAt: f.createdAt,
      url: await files.urlForKey(f.key, f.originalName)
    }))
  );
}

async function findOrThrow(id: number) {
  const order = await prisma.order.findUnique({ where: { id }, include });
  if (!order) throw HttpError.notFound('Order not found');
  return order;
}

export async function getById(id: number, includeRaw = false, includeBuyerReport = false, auth?: AuthContext) {
  const order = await findOrThrow(id);
  const index = await statusIndex();
  const lastWrite = auth?.type === 'user' ? await prisma.crmOutbox.findFirst({
    where:{orderId:id,kind:'STATUS:manual'},orderBy:{id:'desc'},select:{data:true,status:true}
  }) : null;
  return {
    ...(await present(order, includeRaw, includeBuyerReport, auth)),
    ...displayStatus(order, index),
    ...(auth?.type === 'user' && {
      cancellationState: (await prisma.supplierCancellation.findUnique({where:{orderId:id},select:{state:true}}))?.state ?? null,
      crmWriteState: lastWrite?.status ?? null,
      pendingCrmStatus: lastWrite?.status === 'PENDING' ? (lastWrite.data as {statusId:number}).statusId : null,
      ...(auth.role === 'ADMIN' && {
        crmWriteEnabled: crm.isWritebackEnabled(),
        crmOptions: [...index.names].map(([id,name]) => ({id,name,refusal:index.refused.has(id)}))
      })
    }),
    statusMonitor: await statusMonitorInfo(order),
    supplierStatusColor: (await supplierStatuses.colorsFor([order])).get(order.id) ?? null,
    // Товары у разных поставщиков - из кого выбирать (поставщик и его товары)
    supplierCandidates: order.decisionReasons.includes('SUPPLIER_CHOICE') ? await baseSupplier.candidatesFor(order.id) : null
  };
}

/** Статусы задания, в которых статус у поставщика проверяется (как в checks.service / api-monitor) */
const STATUS_MONITORED: TaskStatus[] = ['WAITING_TTN', 'TTN_RECEIVED', 'COMPLETED'];

/**
 * Мониторинг статуса у поставщика для карточки задания: проверяется ли, как (API или шаблон), когда следующая проверка,
 * а если нет - почему. null - заказ у поставщика ещё не размещён.
 */
export async function statusMonitorInfo(order: {
  placedAt: Date | null;
  taskStatus: TaskStatus;
  supplierId: number | null;
  supplierOrderId: string | null;
  supplierCanceledAt: Date | null;
  statusMonitorDone: boolean;
  nextStatusCheckAt: Date | null;
}) {
  if (!order.placedAt || !order.supplierId) return null;
  const off = (reason: string) => ({ state: 'OFF' as const, via: null, nextAt: null, dueNow: false, reason });
  const done = (reason: string) => ({ state: 'DONE' as const, via: null, nextAt: null, dueNow: false, reason });
  if (order.supplierCanceledAt) return done('Поставщик отменил заказ - дальше не проверяется');
  if (order.statusMonitorDone) return done('Статус конечный - дальше не проверяется');
  const s = await prisma.supplier.findUnique({
    where: { id: order.supplierId },
    select: { statusCheckDays: true, apiMonitor: true, apiProvider: true, apiToken: true }
  });
  if (!s) return null;
  if (order.placedAt.getTime() < Date.now() - s.statusCheckDays * 86_400_000) {
    return done(`Прошло больше ${s.statusCheckDays} дн. после оформления («Следить после размещения, дней»)`);
  }
  if (!STATUS_MONITORED.includes(order.taskStatus)) return off('В этом статусе задания статус у поставщика не проверяется');
  if (!order.supplierOrderId) {
    return off('Нет номера заказа у поставщика: шаблон оформления его не прочитал (шаг READ supplierOrderId) - проверять не по чему');
  }
  const byApi = s.apiMonitor && Boolean(s.apiProvider && s.apiToken);
  const tpl = byApi ? 0 : await prisma.supplierTemplate.count({ where: { supplierId: order.supplierId, kind: 'STATUS', isActive: true } });
  if (!byApi && !tpl) {
    return off('У поставщика не включена проверка через API и нет шаблона «Статус заказа»');
  }
  return {
    state: 'PLANNED' as const,
    via: byApi ? ('API' as const) : ('TEMPLATE' as const),
    nextAt: order.nextStatusCheckAt ?? order.placedAt,
    // Время проверки уже наступило - она в очереди (API - в течение минуты, шаблон - когда исполнитель возьмёт)
    dueNow: (order.nextStatusCheckAt ?? order.placedAt).getTime() <= Date.now(),
    reason: null
  };
}

export async function getByCrmId(crmId: string, includeRaw = false, includeBuyerReport = false, auth?: AuthContext) {
  const order = await prisma.order.findUnique({ where: { originalId: crmId }, include });
  if (!order) throw HttpError.notFound('Order not found');
  return { ...(await present(order, includeRaw, includeBuyerReport, auth)), ...displayStatus(order, await statusIndex()), statusMonitor: await statusMonitorInfo(order) };
}

/** Сводка по очереди - для дашборда и мониторинга */
export async function stats() {
  const rows = await prisma.order.groupBy({ by: ['taskStatus'], _count: { _all: true } });
  return Object.fromEntries(rows.map(r => [r.taskStatus, r._count._all])) as Partial<Record<TaskStatus, number>>;
}

// ---------------------------------------------------------------------------
// Работа BAS с заданиями
// ---------------------------------------------------------------------------

/**
 * Взять следующее задание в работу. Атомарно (FOR UPDATE SKIP LOCKED) -
 * несколько потоков BAS никогда не получат одно и то же задание.
 * Каждой выдаче - новый claimToken: только этот поток BAS сможет отчитаться по заданию.
 * Возвращает null, если очередь пуста.
 */
export async function claimNext(dto: ClaimDto, auth: AuthContext | undefined) {
  const supplierFilter = dto.supplierId ? Prisma.sql`AND supplier_id = ${dto.supplierId}` : Prisma.empty;
  // Включена база товаров - задание выдаётся только после проверки товаров и остатков нашего склада
  const stockFilter = stockCheck.isEnabled() ? Prisma.sql`AND stock_checked_at IS NOT NULL` : Prisma.empty;
  // Включён BlackBox - задание выдаётся только после проверки покупателя
  const buyerFilter = (await buyerCheck.isActive()) ? Prisma.sql`AND buyer_checked_at IS NOT NULL` : Prisma.empty;
  // Не выдаём задание с обязательным файлом тому, кто не сможет его прочитать.
  const fileFilter = auth?.type === 'apiKey' && !hasScopes(auth.scopes, ['files:read'])
    ? Prisma.sql`AND (ttn_mode = 'SUPPLIER_TTN'::ttn_mode OR NOT ttn_file_required)` : Prisma.empty;
  // Older runners do not send an explicit final check and must skip protected suppliers.
  const capable = dto.supportsCrmRecheck ? Prisma.empty : Prisma.sql`AND NOT EXISTS (
    SELECT 1 FROM supplies s WHERE s.id = orders.supplier_id AND s.check_crm_before_submit
  )`;
  const claimToken = crypto.randomUUID();

  const id = await prisma.$transaction(async tx => {
    const [candidate] = await tx.$queryRaw<{ id: number; supplier_id: number }[]>`
       SELECT id, supplier_id FROM orders
        WHERE task_status = 'NEW'::task_status
          AND auto_order = true
          AND placement_uncertain = false
          AND supplier_id IS NOT NULL
          AND refused_at IS NULL
          AND data_issue IS NULL
          AND ttn_mode IS NOT NULL
          -- Отправка по нашей ТТН: нужен номер ТТН, а если поставщику нужен файл - и PDF в S3
          AND (
            ttn_mode = 'SUPPLIER_TTN'::ttn_mode
            OR (delivery_number IS NOT NULL AND (NOT ttn_file_required OR ttn_file_key IS NOT NULL))
          )
          -- Поставщик на паузе (авто-пауза после ошибок подряд или вручную) - его задания ждут в очереди
          AND NOT EXISTS (SELECT 1 FROM supplies s WHERE s.id = orders.supplier_id AND s.paused_at IS NOT NULL)
          -- Повтор после временной ошибки исполнителя - не раньше retry_at
          AND (retry_at IS NULL OR retry_at <= (now() AT TIME ZONE 'UTC'))
          -- Шаблону поставщика нужен логин кабинета, а он не задан - задания ждут (тикет поднимает watchdog)
          AND NOT EXISTS (SELECT 1 FROM supplies s WHERE s.id = orders.supplier_id AND ${MISSING_CREDENTIALS})
          AND NOT ${funds.WAIT_FOR_FUNDS}
          ${supplierFilter}
          ${fileFilter}
          ${capable}
          ${stockFilter}
          ${buyerFilter}
        ORDER BY created_at ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
    `;
    if (!candidate) return null;
    const policy = await funds.reserve(tx, candidate.id, candidate.supplier_id);
    if (!policy) return null;
    await tx.$executeRaw`
      UPDATE orders
         SET task_status = 'PROCESSING'::task_status, balance_exempt = ${policy.balanceExempt}, locked_by = ${lockOwner(auth)},
             locked_at = (now() AT TIME ZONE 'UTC'), claim_token = ${claimToken},
             attempts = attempts + 1, error_message = NULL, updated_at = (now() AT TIME ZONE 'UTC')
       WHERE id = ${candidate.id}`;
    return candidate.id;
  });
  if (!id) return null;
  await assignCommentVariant(id);
  return { ...(await getById(id, false, false, auth)), claimToken };
}

/**
 * Варианты комментария поставщику по кругу: при первой выдаче задания закрепляем за ним следующий вариант
 * (повторы того же задания получают тот же комментарий).
 */
async function assignCommentVariant(orderId: number) {
  await prisma.$executeRaw`
    WITH s AS (
      UPDATE supplies sp
         SET comment_cursor = sp.comment_cursor + 1
        FROM orders o
       WHERE o.id = ${orderId}
         AND o.comment_variant IS NULL
         -- Комментарий для поставщика из CRM важнее вариантов: очередь вариантов не сдвигаем
         AND o.supplier_comment IS NULL
         AND sp.id = o.supplier_id
         AND sp.comment_rotate
         AND cardinality(sp.comment_variants) > 0
      RETURNING sp.comment_cursor - 1 AS idx, cardinality(sp.comment_variants) AS n
    )
    UPDATE orders SET comment_variant = (SELECT idx % n FROM s)
     WHERE id = ${orderId} AND comment_variant IS NULL AND EXISTS (SELECT 1 FROM s)`;
}

/** Настройки мониторинга поставщика и есть ли у него шаблон «Ожидание ТТН» */
async function monitorSettings(supplierId: number | null | undefined) {
  const defaults = { ttnWaitHours: 72, ttnCheckIntervalMin: 30, statusCheckIntervalMin: 60, hasTtnTemplate: false };
  if (!supplierId) return defaults;
  const s = await prisma.supplier.findUnique({
    where: { id: supplierId },
    select: { ttnWaitHours: true, ttnCheckIntervalMin: true, statusCheckIntervalMin: true, apiMonitor: true, apiProvider: true, apiToken: true }
  });
  if (!s) return defaults;
  const { apiMonitor, apiProvider, apiToken, ...rest } = s;
  // ТТН ищет шаблон «Ожидание ТТН» или API поставщика - тогда ждём ttnWaitHours
  const byApi = apiMonitor && Boolean(apiProvider && apiToken);
  const tpl = byApi ? 1 : await prisma.supplierTemplate.count({ where: { supplierId, kind: 'TTN', isActive: true } });
  return { ...rest, hasTtnTemplate: tpl > 0 };
}

const CLAIM_CONFLICT = 'Задание взято другим исполнителем или уже закрыто';

/**
 * Условие «отчитывается владелец задания» для where атомарного перехода.
 * - пользователь панели - без ограничений;
 * - API-ключ с токеном - claimToken должен совпасть;
 * - API-ключ без токена - запрещено при CLAIM_TOKEN_REQUIRED, иначе старая логика (lockedBy) + предупреждение.
 */
function ownerWhere(auth: AuthContext | undefined, claimToken: string | undefined, orderId: number): Prisma.OrderWhereInput {
  if (auth?.type !== 'apiKey') return {};
  if (claimToken) return { claimToken };
  if (env.CLAIM_TOKEN_REQUIRED) throw HttpError.conflict(`${CLAIM_CONFLICT}: нужен claimToken (заголовок X-Claim-Token)`);
  console.warn(`[orders] claimToken missing: задание #${orderId}, ключ ${auth.prefix} - обновите скрипт исполнителя`);
  return { OR: [{ lockedBy: null }, { lockedBy: lockOwner(auth) }] };
}

/** Неатомарная проверка владельца - для действий без смены статуса (отчёт об изменении сайта) */
export async function assertClaim(id: number, auth: AuthContext | undefined, claimToken: string | undefined) {
  if (auth?.type !== 'apiKey') return;
  const ok = await prisma.order.count({ where: { id, ...ownerWhere(auth, claimToken, id) } });
  if (!ok) throw HttpError.conflict(CLAIM_CONFLICT);
}

/** Продление блокировки: BAS сообщает, что ещё работает с заданием (раз в 1-2 минуты) */
export async function heartbeat(
  id: number,
  claimToken: string | undefined,
  progress: { beforeSubmit?: boolean; step?: string; vars?: Record<string, unknown>; balance?: number | string } = {}
) {
  if (!claimToken) throw HttpError.badRequest('Нужен claimToken (заголовок X-Claim-Token)');
  if (progress.beforeSubmit) return checkBeforeSubmit(id, claimToken);
  const now = new Date();
  let { count } = await prisma.order.updateMany({
    where: { id, taskStatus: { in: ['PROCESSING', 'TTN_RECEIVED'] }, claimToken },
    data: { lockedAt: now, ...(progress.step && { basStep: progress.step, basStepAt: now }) }
  });
  // Исполнитель после placement сам ждёт ТТН (страница TTN шаблона) и продолжает heartbeat, как в RUNNER.md:
  // владельцу отвечаем ok. Блокировку и срок ожидания ТТН (ttnDeadline) heartbeat не продлевает.
  // Чужой или старый токен - по-прежнему 409.
  if (!count) {
    ({ count } = await prisma.order.updateMany({
      where: { id, taskStatus: 'WAITING_TTN', claimToken },
      data: { ...(progress.step && { basStep: progress.step, basStepAt: now }) }
    }));
    if (count) {
      if (progress.vars && Object.keys(progress.vars).length) await mergeBasVars(id, progress.vars);
      return { ok: true, lockedUntil: null, taskStatus: 'WAITING_TTN' as const };
    }
  }
  if (!count) throw HttpError.conflict(CLAIM_CONFLICT);
  if (progress.vars && Object.keys(progress.vars).length) await mergeBasVars(id, progress.vars);
  // Баланс кабинета, прочитанный по ходу работы (до оформления) - сразу виден на странице поставщиков
  const money = moneyFrom({ balance: progress.balance, vars: progress.vars });
  if (money.balance !== null) {
    await prisma.$transaction(async tx => {
      const [o] = await tx.$queryRaw<{supplier_id: number | null}[]>`
        SELECT supplier_id FROM orders WHERE id = ${id} AND claim_token = ${claimToken}
          AND task_status = 'PROCESSING' FOR UPDATE`;
      if (o) await applyMoney(id, o.supplier_id, { charged: null, balance: money.balance }, tx);
    });
  }
  return { ok: true, lockedUntil: new Date(now.getTime() + env.TASK_LOCK_TIMEOUT_MIN * 60_000) };
}

const release = { lockedBy: null, lockedAt: null, claimToken: null } as const;

/** Значения от BAS сливаются с присланными раньше (heartbeat по ходу работы, потом результат) */
async function mergeBasVars(id: number, vars: Record<string, unknown>) {
  await prisma.$executeRaw`UPDATE orders SET bas_vars = coalesce(bas_vars, '{}'::jsonb) || ${JSON.stringify(vars)}::jsonb WHERE id = ${id}`;
}

/** Оплата поставщику по реквизитам: заказ оформлен - напомнить оператору оплатить */
async function remindSupplierPayment(order: OrderWithRelations, vars: Record<string, unknown> | undefined) {
  if (order.supplier?.paymentMode !== 'REQUISITES') return;
  const details = vars?.paymentDetails ?? vars?.requisites;
  const amount = vars?.paymentAmount ?? vars?.amount;
  await tickets.raise({
    title: `Оплатить поставщику ${order.supplier.name ?? ''}: заказ CRM #${order.originalId}`.trim(),
    message: [
      'Заказ оформлен у поставщика, оплата по реквизитам.',
      amount !== undefined && amount !== null ? `Сумма: ${String(amount)}` : null,
      details ? `Реквизиты (прочитал исполнитель): ${String(details)}` : null,
      order.supplier.paymentNote ? `Из настроек поставщика: ${order.supplier.paymentNote}` : null
    ]
      .filter(Boolean)
      .join('\n'),
    source: 'BACKEND',
    severity: 'MEDIUM',
    orderId: order.id,
    dedupeKey: `order:${order.id}:supplier-payment`
  });
}

/** Результат размещения заказа у поставщика */
/**
 * Номер у поставщика уже записан в другой заявке этого поставщика («12345678» и «№ 12345678» - один номер):
 * скорее всего, шаблон прочитал не тот заказ. Тикет HIGH; мониторинг по API такой номер не применяет ни к одной заявке.
 * TODO(review): намеренно объединённые отправки (один заказ на несколько заявок) - отдельное правило, если понадобятся.
 */
async function flagDuplicateSupplierOrderId(orderId: number, supplierId: number | null, supplierOrderId: string) {
  if (!supplierId) return;
  const supplier = await prisma.supplier.findUnique({ where: { id: supplierId }, select: { name: true, apiProvider: true } });
  const adapter = getAdapter(supplier?.apiProvider);
  const norm = (v: string) => (adapter ? adapter.normalizeId(v) : v.replace(/\s+/g, '').toLowerCase());
  const key = norm(supplierOrderId);
  if (!key) return;
  const others = await prisma.order.findMany({
    where: { supplierId, id: { not: orderId }, supplierOrderId: { not: null }, taskStatus: { not: 'CANCELED' } },
    select: { id: true, originalId: true, supplierOrderId: true },
    orderBy: { id: 'desc' },
    take: 5000
  });
  const same = others.filter(o => norm(o.supplierOrderId!) === key);
  if (!same.length) return;
  const me = await prisma.order.findUnique({ where: { id: orderId }, select: { originalId: true } });
  await tickets.raise({
    title: `Номер у поставщика «${supplier?.name ?? supplierId}» уже есть в другой заявке: ${supplierOrderId}`,
    message:
      `Заявка CRM #${me?.originalId} получила номер ${supplierOrderId}, он же у ${same.map(o => `#${o.originalId}`).join(', ')}. ` +
      'Проверьте в кабинете поставщика, какой заказ чей, и исправьте номер. Пока номер общий, статус и ТТН по API не применяются.',
    source: 'BACKEND',
    severity: 'HIGH',
    orderId,
    dedupeKey: `supplier:${supplierId}:dup-order:${key}`
  });
}

/** Когда можно повторить после временной ошибки: TASK_RETRY_DELAY_SEC x номер попытки, не больше часа; 0 - сразу */
function retryAtFor(attempts: number): Date | null {
  if (!env.TASK_RETRY_DELAY_SEC) return null;
  const sec = Math.min(env.TASK_RETRY_DELAY_SEC * Math.max(1, attempts), 3600);
  return new Date(Date.now() + sec * 1000);
}

export async function reportPlacement(id: number, dto: PlacementResultDto, auth: AuthContext | undefined) {
  const order = await findOrThrow(id);
  const owner = ownerWhere(auth, dto.claimToken, id);

  if (dto.success) {
    // Отправка по нашей ТТН (номер/файл ввели при оформлении) - ждать ТТН от поставщика не нужно
    const ttnKnown = order.ttnMode === 'OWN_TTN' && Boolean(order.deliveryNumber);
    const next: TaskStatus = !ttnKnown ? 'WAITING_TTN' : order.setupTransportNumber ? 'TTN_RECEIVED' : 'COMPLETED';
    // Мониторинг у поставщика: первые проверки статуса и ТТН - через интервалы из карточки поставщика.
    // Если ТТН ищет шаблон «Ожидание ТТН», ждём её ttnWaitHours, иначе TTN_TIMEOUT_MIN
    const supplierId = dto.supplierId ?? order.supplierId;
    const placementMoney = moneyFrom(dto);
    const monitor = await monitorSettings(supplierId);
    const ttnWaitMs = monitor.hasTtnTemplate ? monitor.ttnWaitHours * 3_600_000 : env.TTN_TIMEOUT_MIN * 60_000;
    const now = Date.now();
    const placedStatus = await settings.ownStatusId('ON_PLACED');
    const { count } = await prisma.$transaction(async tx => {
      const result = await tx.order.updateMany({
        where: { id, taskStatus: 'PROCESSING', ...owner },
        data: {
          taskStatus: next,
          supplierOrderId: dto.supplierOrderId,
          supplierId: dto.supplierId ?? undefined,
          placedAt: new Date(now),
          ttnDeadline: ttnKnown ? null : new Date(now + ttnWaitMs),
          ttnWaitFrom: null,
          nextTtnCheckAt: ttnKnown ? null : new Date(now + monitor.ttnCheckIntervalMin * 60_000),
          nextStatusCheckAt: new Date(now + monitor.statusCheckIntervalMin * 60_000),
          statusMonitorDone: false,
          errorMessage: null,
          failReason: null,
          // TTN_RECEIVED - BAS дальше ставит ТТН на маркетплейс: отсчёт для alarmStaleMarketplace (heartbeat продлевает)
          lockedAt: next === 'TTN_RECEIVED' ? new Date() : null,
          // TODO(review): токен сохраняется в WAITING_TTN и TTN_RECEIVED - тот же поток BAS потом присылает ТТН
          // и результат маркетплейса. Иначе /ttn по API-ключу при CLAIM_TOKEN_REQUIRED стал бы невозможен.
          ...(next === 'COMPLETED' && release),
          status: ttnKnown ? 'DELIVERING' : 'CONFIRMED'
        }
      });
      if (result.count) {
        // A no-debit placement without a reading must not invalidate a still valid balance.
        const mayDebit = !order.balanceExempt || supplierId !== order.supplierId || Boolean(placementMoney.charged);
        await applyMoney(id, supplierId, placementMoney, tx, mayDebit);
        const refused = await tx.order.count({ where: { id, refusedAt: { not: null } } });
        if (!refused) await crm.enqueueStatus(order, placedStatus, 'placed', tx);
      }
      return result;
    });
    if (!count) {
      // Повтор того же отчёта (BAS переслал запрос после таймаута) - отвечаем текущим состоянием
      const fresh = await findOrThrow(id);
      const sameOrder = (fresh.supplierOrderId ?? null) === (dto.supplierOrderId ?? null);
      if (sameOrder && ['WAITING_TTN', 'TTN_RECEIVED', 'COMPLETED'].includes(fresh.taskStatus)) return getById(id, false, false, auth);
      throw HttpError.conflict(fresh.taskStatus === 'PROCESSING' ? CLAIM_CONFLICT : `Задание в статусе ${fresh.taskStatus}, ожидался PROCESSING`);
    }
    // A refusal may have arrived while the browser was submitting the order.
    if (dto.supplierOrderId && await prisma.order.count({ where: { id, refusalStage: 'DURING_PLACEMENT', refusedAt: { not: null } } })) {
      const { schedule } = await import('./cancellation.service');
      await schedule(id).catch(err => console.error('Не удалось запланировать отмену', id, err));
    }
    if (supplierId && placementMoney.balance !== null) await syncBalanceAlerts(supplierId);
    if (dto.vars) await mergeBasVars(id, dto.vars);
    await attachScreenshots(id, [dto.screenshotKey]);
    if (dto.supplierOrderId) await flagDuplicateSupplierOrderId(id, supplierId, dto.supplierOrderId);
    await supplierHealth.onPlacementSucceeded(supplierId);
    // По базе товара «нигде не было», а поставщик оформил - звонить не нужно
    await calls.resolveAfterPlacement(prisma, id);
    await remindSupplierPayment(order, { ...((order.basVars as Record<string, unknown> | null) ?? {}), ...dto.vars });
    return getById(id, false, false, auth);
  }

  // Кнопку оформления уже нажали, а результат неясен - заказ мог создаться: никакого автоповтора.
  // Прервано вручную (ABORTED) - тоже: оператор остановил не для того, чтобы задание тут же взяли снова
  const aborted = dto.reason === 'ABORTED';
  // При противоречивом отчёте приоритет у признаков фактического оформления.
  const money = moneyFrom(dto);
  const uncertain = Boolean(dto.submitted || dto.supplierOrderId?.trim() || money.charged);
  // Повтор того же задания без исправления способа оплаты или ТТН не поможет.
  const canRetry = dto.retryable && !uncertain && !aborted && dto.reason !== 'PAYMENT_METHOD_MISMATCH' && order.attempts < env.TASK_MAX_ATTEMPTS;
  const { count } = await prisma.order.updateMany({
    where: { id, taskStatus: 'PROCESSING', ...owner },
    data: {
      taskStatus: canRetry ? 'NEW' : 'FAILED',
      // Повтор не сразу: иначе следующий claim моментально выдаёт задание снова (и при постоянной ошибке - по кругу)
      retryAt: canRetry ? retryAtFor(order.attempts) : null,
      placementUncertain: uncertain,
      errorMessage: uncertain
        ? `Неизвестно, оформлен ли заказ у поставщика${dto.supplierOrderId ? ' (' + dto.supplierOrderId + ')' : ''}: ${dto.error}`
        : aborted
          ? `Прервано исполнителем: ${dto.error}`
          : dto.error,
      failReason: canRetry ? null : (dto.reason ?? 'OTHER'),
      supplierId: dto.supplierId ?? undefined,
      ...release
    }
  });
  if (!count) {
    const fresh = await findOrThrow(id);
    throw HttpError.conflict(fresh.taskStatus === 'PROCESSING' ? CLAIM_CONFLICT : `Задание в статусе ${fresh.taskStatus}, ожидался PROCESSING`);
  }
  if (dto.vars) await mergeBasVars(id, dto.vars);
  // Деньги могли списать и при неудаче (например, заказ создан, но номер не прочитан)
  const moneySupplierId = dto.supplierId ?? order.supplierId;
  await applyMoney(id, moneySupplierId, money);
  if (moneySupplierId && money.balance !== null) await syncBalanceAlerts(moneySupplierId);
  await attachScreenshots(id, [dto.screenshotKey]);

  if (!canRetry) {
    // Нет товара / другая цена - покупателю нужно позвонить
    if (dto.reason === 'OUT_OF_STOCK' || dto.reason === 'PRICE_CHANGED') await calls.markForCall(prisma, id, dto.reason);
    // Ошибки подряд - поставщик может встать на паузу (если задан лимит в карточке). Ручная остановка - не ошибка поставщика
    if (!aborted) await supplierHealth.onPlacementFailed(dto.supplierId ?? order.supplierId, {
      reason: dto.reason ?? 'OTHER',
      orderId: id,
      crmId: order.originalId,
      error: dto.error
    });
    await crm.enqueueStatus(order, await settings.ownStatusId('ON_FAILED'), 'placement-failed');
    await tickets.raise({
      title: aborted
        ? `Задание прервано исполнителем (CRM #${order.originalId})`
        : `Ошибка размещения заказа у поставщика (CRM #${order.originalId})`,
      message: dto.error,
      source: auth?.type === 'apiKey' ? 'BAS' : 'PANEL',
      severity: aborted ? 'MEDIUM' : 'HIGH',
      orderId: id,
      dedupeKey: `order:${id}:placement`,
      productIssue: dto.reason === 'OUT_OF_STOCK' || dto.reason === 'PRICE_CHANGED' ? dto.reason : undefined,
      screenshots: screenshotsFrom(dto)
    });
  }
  return getById(id, false, false, auth);
}

const ISSUE_LABEL = { OUT_OF_STOCK: 'нет в наличии', NOT_FOUND: 'не найден на сайте', PRICE_CHANGED: 'другая цена' } as const;

/**
 * BAS: товара из заказа нет у поставщика (или не найден / другая цена).
 * Задание -> FAILED, позиции помечаются, тикет HIGH -> уведомление в Telegram.
 */
export async function reportUnavailable(id: number, dto: UnavailableDto, auth: AuthContext | undefined) {
  const order = await findOrThrow(id);
  const owner = ownerWhere(auth, dto.claimToken, id);
  // Быстрая проверка статуса до разбора позиций (окончательная - атомарно в updateMany ниже)
  if (!['PROCESSING', 'NEW'].includes(order.taskStatus)) {
    throw HttpError.conflict(`Задание в статусе ${order.taskStatus}, ожидался PROCESSING`);
  }

  const lines: string[] = [];
  const updates: Array<{ itemId: number; issue: string; price?: number }> = [];
  for (const u of dto.items) {
    // По артикулу: как в CRM, из базы товаров или без приставки поставщика (так его видит BAS в плане)
    const skuOf = (i: (typeof order.items)[number]) =>
      [i.sku ?? i.product.article, i.baseSku, stripSkuSuffix(i.baseSku ?? i.sku ?? i.product.article, order.supplier?.skuSuffix)].filter(Boolean);
    const item = order.items.find(i => (u.itemId ? i.id === u.itemId : skuOf(i).includes(u.sku!)));
    if (!item) throw HttpError.badRequest(`Позиция ${u.itemId ?? u.sku} не найдена в задании`);
    updates.push({ itemId: item.id, issue: u.reason, price: u.supplierPrice });
    const price = u.reason === 'PRICE_CHANGED' && u.supplierPrice !== undefined ? `: у поставщика ${u.supplierPrice.toFixed(2)} вместо ${item.price}` : '';
    lines.push(
      `• ${item.name ?? item.product.name}${item.variant ? ` (${item.variant})` : ''}${item.sku ? ` [${item.sku}]` : ''} ×${item.quantity} - ${ISSUE_LABEL[u.reason]}${price}${u.comment ? ` (${u.comment})` : ''}`
    );
  }
  const onlyPrice = dto.items.every(i => i.reason === 'PRICE_CHANGED');
  const failReason = onlyPrice ? 'PRICE_CHANGED' : 'OUT_OF_STOCK';
  const supplierName = order.supplier?.name ?? 'поставщика';

  const count = await prisma.$transaction(async tx => {
    const res = await tx.order.updateMany({
      where: { id, taskStatus: { in: ['PROCESSING', 'NEW'] }, ...owner },
      data: {
        taskStatus: 'FAILED',
        failReason,
        errorMessage: `${onlyPrice ? 'Изменилась цена' : 'Нет товара'} у ${supplierName}:\n${lines.join('\n')}`.slice(0, 2000),
        ...release
      }
    });
    if (!res.count) return 0;
    for (const u of updates) {
      await tx.orderItem.update({ where: { id: u.itemId }, data: { supplierIssue: u.issue, supplierPrice: u.price } });
    }
    // Покупателю нужно сообщить: товара нет (или другая цена) - заказ попадает в обзвон
    await calls.markForCall(tx, id, failReason);
    return res.count;
  });
  if (!count) {
    const fresh = await findOrThrow(id);
    throw HttpError.conflict(
      ['PROCESSING', 'NEW'].includes(fresh.taskStatus) ? CLAIM_CONFLICT : `Задание в статусе ${fresh.taskStatus}, ожидался PROCESSING`
    );
  }

  await crm.enqueueStatus(order, await settings.ownStatusId('ON_FAILED'), onlyPrice ? 'price-changed' : 'out-of-stock');
  await tickets.raise({
    title: `${onlyPrice ? 'Изменилась цена у' : 'Нет товара у'} ${supplierName} для заказа CRM #${order.originalId}`,
    message: `Заказ не оформлен - ${onlyPrice ? 'цена у поставщика отличается' : 'отсутствует товар для оформления заказа'}:\n${lines.join('\n')}`,
    source: auth?.type === 'apiKey' ? 'BAS' : 'PANEL',
    severity: 'HIGH',
    orderId: id,
    dedupeKey: `order:${id}:unavailable`,
    productIssue: onlyPrice ? 'PRICE_CHANGED' : 'OUT_OF_STOCK',
    screenshots: screenshotsFrom(dto)
  });
  await attachScreenshots(id, [dto.screenshotKey]);
  return getById(id, false, false, auth);
}

/** ТТН получена от поставщика */
/**
 * Снимок задания, по которому мониторинг (шаблон «Ожидание ТТН» или API поставщика) нашёл ТТН.
 * Запись пройдёт, только если это та же попытка оформления: WAITING_TTN, тот же placedAt и номер у поставщика.
 * Задание успели снять и оформить заново - запись не изменит ни одной строки (устаревший результат).
 */
export type TtnAttemptGuard = { placedAt: Date | null; supplierOrderId: string | null };

export async function setTtn(id: number, rawDto: TtnDto, auth: AuthContext | undefined, attempt?: TtnAttemptGuard) {
  // Формат номера - для всех каналов (схема HTTP уже нормализовала; здесь - мониторинг и внутренние вызовы)
  const number = normalizeTtn(rawDto.deliveryNumber);
  if (!number) throw HttpError.badRequest(`${TTN_FORMAT_ERROR}. Получено: «${String(rawDto.deliveryNumber).slice(0, 40)}»`);
  const dto = { ...rawDto, deliveryNumber: number };
  const order = await findOrThrow(id);
  // BAS и мониторинг присылают ТТН только для размещённого заказа; из FAILED/PROCESSING - только вручную из панели
  const allowed: TaskStatus[] = auth?.type === 'apiKey' || attempt ? ['WAITING_TTN'] : ['WAITING_TTN', 'FAILED', 'PROCESSING'];
  const owner = {
    ...ownerWhere(auth, dto.claimToken, id),
    ...(attempt && { placedAt: attempt.placedAt, supplierOrderId: attempt.supplierOrderId })
  };

  if (dto.ttnFileKey) await files.getByKey(dto.ttnFileKey, 'TTN');
  const ttnChanged = order.deliveryNumber !== dto.deliveryNumber;

  // Ставить ТТН на маркетплейс нужно, только если отмечено в CRM
  const next: TaskStatus = order.setupTransportNumber ? 'TTN_RECEIVED' : 'COMPLETED';
  const pending = ttnChanged ? await crm.prepareTtn(order, dto.deliveryNumber, dto.carrier) : null;
  const { count } = await prisma.$transaction(async tx => {
    const result = await tx.order.updateMany({
      where: { id, taskStatus: { in: allowed }, deliveryNumber: order.deliveryNumber, ...owner },
      data: {
        deliveryNumber: dto.deliveryNumber,
        ...(ttnChanged && ttnPdf.resetForNumber),
        ...(dto.ttnFileUrl !== undefined && { ttnFileUrl: dto.ttnFileUrl }),
        ...(dto.ttnFileKey && { ttnFileKey: dto.ttnFileKey, ttnPdfLastError: null, ttnPdfNextAt: null }),
        taskStatus: next,
        ttnDeadline: null,
        errorMessage: null,
        status: 'DELIVERING',
        // TTN_RECEIVED - отсчёт для alarmStaleMarketplace (heartbeat продлевает)
        ...(next === 'TTN_RECEIVED' && { lockedAt: new Date() }),
        ...(next === 'COMPLETED' && release)
      }
    });
    if (result.count && pending) await crm.enqueue(pending, tx);
    return result;
  });
  if (!count) {
    const fresh = await findOrThrow(id);
    // Повтор того же отчёта
    if (fresh.deliveryNumber === dto.deliveryNumber && ['TTN_RECEIVED', 'COMPLETED'].includes(fresh.taskStatus)) return getById(id, false, false, auth);
    if (auth?.type === 'apiKey' && fresh.taskStatus === 'PROCESSING') {
      throw HttpError.conflict('Сначала отправьте результат размещения (POST /orders/:id/placement), затем ТТН');
    }
    throw HttpError.conflict(
      allowed.includes(fresh.taskStatus) ? CLAIM_CONFLICT : `Нельзя установить ТТН в статусе ${fresh.taskStatus}`
    );
  }
  // PDF ТТН забираем из SalesDrive, только если он нужен поставщику и BAS не прислал свой файл
  if (!dto.ttnFileKey && ttnChanged) {
    await ttnPdf.schedule(id);
  }
  return getById(id, false, false, auth);
}

/** Загрузка PDF ТТН в S3 и привязка к заданию (статус не меняется) */
export async function attachTtnFile(
  id: number,
  file: { buffer: Buffer; originalName: string },
  auth: AuthContext | undefined,
  claimToken?: string
) {
  const order = await findOrThrow(id);
  if (order.taskStatus === 'CANCELED') throw HttpError.conflict('Задание снято');
  const owner = ownerWhere(auth, claimToken, id);
  if (!(await prisma.order.count({ where: { id, ...owner } }))) throw HttpError.conflict(CLAIM_CONFLICT);
  const stored = await files.store({ ...file, kind: 'TTN', auth });
  const { count } = await prisma.order.updateMany({
    where: { id, taskStatus: { not: 'CANCELED' }, deliveryNumber: order.deliveryNumber, ...owner },
    data: { ttnFileKey: stored.key, ttnPdfNextAt: null, ttnPdfLastError: null }
  });
  if (!count) throw HttpError.conflict(CLAIM_CONFLICT);
  return { file: stored, order: await getById(id, false, false, auth) };
}

/** Результат установки ТТН на маркетплейс */
export async function reportMarketplace(id: number, dto: MarketplaceResultDto, auth: AuthContext | undefined) {
  const order = await findOrThrow(id);
  const owner = ownerWhere(auth, dto.claimToken, id);

  const { count } = await prisma.order.updateMany({
    where: { id, taskStatus: 'TTN_RECEIVED', ...owner },
    data: {
      taskStatus: dto.success ? 'COMPLETED' : 'FAILED',
      errorMessage: dto.success ? null : dto.error,
      failReason: dto.success ? null : 'MARKETPLACE_FAILED',
      ...release
    }
  });
  if (!count) {
    const fresh = await findOrThrow(id);
    const replay = dto.success
      ? fresh.taskStatus === 'COMPLETED'
      : fresh.taskStatus === 'FAILED' && fresh.failReason === 'MARKETPLACE_FAILED';
    if (replay) return getById(id, false, false, auth);
    throw HttpError.conflict(fresh.taskStatus === 'TTN_RECEIVED' ? CLAIM_CONFLICT : `Задание в статусе ${fresh.taskStatus}, ожидался TTN_RECEIVED`);
  }

  if (!dto.success) {
    await crm.enqueueStatus(order, await settings.ownStatusId('ON_FAILED'), 'marketplace-failed');
    await tickets.raise({
      title: `Ошибка установки ТТН на маркетплейс (CRM #${order.originalId})`,
      message: dto.error,
      source: auth?.type === 'apiKey' ? 'BAS' : 'PANEL',
      severity: 'HIGH',
      orderId: id,
      dedupeKey: `order:${id}:marketplace`,
      screenshots: screenshotsFrom(dto)
    });
    await attachScreenshots(id, [dto.screenshotKey]);
  }
  return getById(id, false, false, auth);
}

// ---------------------------------------------------------------------------
// Панель
// ---------------------------------------------------------------------------

/** Из каких статусов можно перевести задание вручную */
const MANUAL_TRANSITIONS: Record<'NEW' | 'CANCELED', TaskStatus[]> = {
  NEW: ['FAILED', 'CANCELED'],
  // Задание со склада / ждущее решения тоже можно снять (покупатель передумал и т.п.)
  CANCELED: ['NEW', 'FAILED', 'WAITING_TTN', 'AWAITING_DECISION', 'OWN_STOCK']
};

/** Пока BAS работает с заданием, данные для оформления (поставщик, ТТН, режим ТТН) менять нельзя */
const LOCKED_STATUSES: TaskStatus[] = ['PROCESSING', 'TTN_RECEIVED'];

/** Кто меняет задание из панели/бота: от роли зависит право на повтор с force */
export type OrderActor = { role: UserRole };

export async function update(id: number, dto: UpdateOrderDto, actor?: OrderActor) {
  // Повтор с риском второго заказа у поставщика - только администратор
  if (dto.force === true && actor?.role !== 'ADMIN') {
    throw HttpError.forbidden('Повтор с созданием второго заказа доступен только администратору');
  }
  const order = await findOrThrow(id);

  if (dto.taskStatus === 'NEW' && order.refusedAt) throw HttpError.conflict('Покупатель отказался. Повтор запрещён.');
  if (dto.taskStatus === 'NEW' && (order.supplierOrderId || order.placedAt) && !dto.force) {
    throw HttpError.conflict(
      `У поставщика уже есть заказ ${order.supplierOrderId ?? '(размещён)'}. Повтор создаст второй заказ. Передайте force=true, если уверены`
    );
  }
  // Неизвестно, оформлен ли заказ: сначала проверить кабинет поставщика (по времени попытки и телефону)
  if (dto.taskStatus === 'NEW' && order.placementUncertain && !dto.confirmNoOrder && !dto.force) {
    throw HttpError.conflict(
      'Неизвестно, оформлен ли заказ у поставщика: исполнитель не дошёл до результата. Проверьте кабинет поставщика; ' +
        'если заказа там нет - подтвердите (confirmNoOrder=true); если есть - не повторяйте, укажите ТТН вручную, когда она появится'
    );
  }
  // «Вернуть в очередь» у задания, ждущего паузы автоповтора: снять паузу - выдать сразу (статус и так NEW)
  const resumeNew = dto.taskStatus === 'NEW' && order.taskStatus === 'NEW';
  if (resumeNew) {
    const { taskStatus: _t, force: _f, confirmNoOrder: _c, ...rest } = dto;
    if (!Object.keys(rest).length && !order.retryAt && !order.placementUncertain) return getById(id);
    dto = rest;
  }
  const supplierChanged = dto.supplierId !== undefined && dto.supplierId !== order.supplierId;
  const ttnChanged = dto.deliveryNumber !== undefined && dto.deliveryNumber !== order.deliveryNumber;
  // Поля, которыми пользуется BAS при оформлении: у задания в работе их менять нельзя
  const touchesLocked =
    dto.supplierId !== undefined ||
    dto.deliveryNumber !== undefined ||
    dto.ttnMode !== undefined ||
    dto.ttnFileRequired !== undefined ||
    dto.ttnFileUrl !== undefined ||
    dto.skipTtnItemIds !== undefined;
  const pending = ttnChanged && dto.deliveryNumber ? await crm.prepareTtn(order, dto.deliveryNumber) : null;
  let fieldsApplied = false;

  await prisma.$transaction(async tx => {
    // После проверки риска дубля не допускаем смены попытки или ТТН до записи.
    const snapshot = {
      id, taskStatus: order.taskStatus, placedAt: order.placedAt, supplierOrderId: order.supplierOrderId,
      placementUncertain: order.placementUncertain, deliveryNumber: order.deliveryNumber, supplierId: order.supplierId,
      attempts: order.attempts, retryAt: order.retryAt, refusedAt: order.refusedAt
    };
    if (resumeNew && (order.retryAt || order.placementUncertain)) {
      const { count } = await tx.order.updateMany({
        where: snapshot, data: { retryAt: null, placementUncertain: false }
      });
      if (!count) throw HttpError.conflict('Задание уже изменилось - обновите страницу');
    }
    // Смена статуса - атомарно, только из разрешённых
    if (dto.taskStatus) {
      const { count } = await tx.order.updateMany({
        where: { ...snapshot, AND: { taskStatus: { in: MANUAL_TRANSITIONS[dto.taskStatus] } } },
        data: {
          taskStatus: dto.taskStatus,
          ...release,
          // Выданная проверка статуса / ТТН относится к прежней попытке: её отчёт получит 409 и ничего не изменит
          checkToken: null,
          checkKind: null,
          checkLockedAt: null,
          checkLockedBy: null,
          ...(dto.taskStatus === 'NEW' && {
            attempts: 0,
            errorMessage: null,
            failReason: null,
            canceledBy: null,
            decisionReasons: [],
            placementUncertain: false,
            // Вернули вручную - выдать сразу, без паузы автоповтора
            retryAt: null
          }),
          // Возврат в очередь: если оператор ещё не выбрал «от поставщика» - остатки склада проверяем заново
          ...(dto.taskStatus === 'NEW' &&
            stockCheck.isEnabled() &&
            order.fulfillment !== 'SUPPLIER' && { stockCheckedAt: null, stockCheckAttempts: 0, stockCheckNextAt: null, stockCheckError: null }),
          ...(dto.taskStatus === 'CANCELED' && { canceledBy: 'USER' })
        }
      });
      if (!count) {
        const fresh = await tx.order.findUniqueOrThrow({ where: { id }, select: { taskStatus: true } });
        throw HttpError.conflict(`Нельзя перевести задание из ${fresh.taskStatus} в ${dto.taskStatus}`);
      }
      if (dto.taskStatus === 'NEW') {
        await tx.orderItem.updateMany({ where: { orderId: id }, data: { supplierIssue: null, supplierPrice: null } });
      }
    }

    if (touchesLocked) {
      // Сменили поставщика - режим ТТН берём у нового поставщика (если не задан явно).
      // У поставщика с двумя вариантами режим зависит от ТТН: её добавили или убрали - пересчитываем
      const hasTtn = Boolean(dto.deliveryNumber !== undefined ? dto.deliveryNumber : order.deliveryNumber);
      const ttnPresenceChanged = hasTtn !== Boolean(order.deliveryNumber);
      const policy =
        supplierChanged || (ttnPresenceChanged && (await dependsOnTtn(order.supplierId, tx)))
          ? await policyForSupplierId(supplierChanged ? dto.supplierId : order.supplierId, tx, hasTtn)
          : null;
      // Проверка статуса - уже после возможной смены статуса выше (в том же запросе)
      const { count } = await tx.order.updateMany({
        where: { id, supplierId: order.supplierId, deliveryNumber: order.deliveryNumber, taskStatus: { notIn: LOCKED_STATUSES } },
        data: {
          ...(policy && policy),
          ...(dto.ttnMode !== undefined && { ttnMode: dto.ttnMode }),
          ...(dto.ttnFileRequired !== undefined && { ttnFileRequired: dto.ttnFileRequired }),
          // Конкретный поставщик вручную - синхронизация его больше не меняет;
          // отвязка (null) возвращает выбор поставщика синхронизации
          ...(supplierChanged && { supplierId: dto.supplierId, supplierManual: dto.supplierId !== null }),
          deliveryNumber: dto.deliveryNumber,
          // Новая ТТН - старый PDF больше не актуален
          ...(ttnChanged && ttnPdf.resetForNumber),
          ...(dto.ttnFileUrl !== undefined && { ttnFileUrl: dto.ttnFileUrl })
        }
      });
      if (!count) {
        throw HttpError.conflict(
          'Задание сейчас в работе у исполнителя - изменить поставщика/ТТН нельзя. Дождитесь результата или снимите задание после него'
        );
      }
      if (pending) await crm.enqueue(pending, tx);
      fieldsApplied = true;
      if (dto.skipTtnItemIds) {
        await tx.orderItem.updateMany({ where: { orderId: id }, data: { skipTtn: false } });
        await tx.orderItem.updateMany({
          where: { orderId: id, id: { in: dto.skipTtnItemIds } },
          data: { skipTtn: true }
        });
      }
    }

    // Вернуть автоматический выбор поставщика: из базы товаров (если включена) - проверка по базе пройдёт заново,
    // иначе из CRM - пересчитает следующая синхронизация
    if (dto.supplierAuto && !(supplierChanged && dto.supplierId !== null)) {
      await tx.order.update({ where: { id }, data: { supplierManual: false } });
      if (stockCheck.isEnabled()) {
        await tx.order.updateMany({
          where: { id, taskStatus: { in: ['NEW', 'AWAITING_DECISION'] } },
          data: { stockCheckedAt: null, stockCheckAttempts: 0, stockCheckNextAt: null, stockCheckError: null }
        });
      }
    }
  });
  // Оператор назначил поставщика, а задание ждало выбора (товары у разных поставщиков) - выбор сделан
  if (supplierChanged && dto.supplierId !== null && order.decisionReasons.includes('SUPPLIER_CHOICE')) {
    await dropReason(prisma, id, 'SUPPLIER_CHOICE');
    await tickets.resolveByKey(reasonTicketKey(id, 'SUPPLIER_CHOICE'));
  }
  if (fieldsApplied) {
    if (supplierChanged || ttnChanged || dto.ttnMode !== undefined || dto.ttnFileRequired !== undefined) {
      // Мог стать нужен PDF ТТН
      await ttnPdf.schedule(id);
    }
  }
  return getById(id);
}

/**
 * «Снова ждать ТТН»: задание, у которого истёк срок ожидания ТТН (FAILED / TTN_TIMEOUT), снова ждёт её от поставщика.
 * Заказ у поставщика уже есть, поэтому в очередь оформления не возвращается: только WAITING_TTN, новый срок и проверка ТТН
 * (шаблоном или через API) сразу. hours - сколько ждать; по умолчанию ttnWaitHours поставщика, если ТТН ищет шаблон или API,
 * иначе TTN_TIMEOUT_MIN. CRM получает статус «оформлен» обратно (вместо «ошибка»).
 */
export async function resumeTtnWait(id: number, hours?: number) {
  const order = await findOrThrow(id);
  if (order.taskStatus !== 'FAILED' || order.failReason !== 'TTN_TIMEOUT') {
    throw HttpError.conflict('Снова ждать ТТН можно только у задания с ошибкой «ТТН не пришла вовремя»');
  }
  const monitor = await monitorSettings(order.supplierId);
  const waitMs = hours ? hours * 3_600_000 : monitor.hasTtnTemplate ? monitor.ttnWaitHours * 3_600_000 : env.TTN_TIMEOUT_MIN * 60_000;
  const now = new Date();
  // Атомарно: только если задание всё ещё в этой ошибке
  const { count } = await prisma.order.updateMany({
    where: { id, taskStatus: 'FAILED', failReason: 'TTN_TIMEOUT', refusedAt: null },
    data: {
      taskStatus: 'WAITING_TTN',
      failReason: null,
      errorMessage: null,
      ttnWaitFrom: now,
      ttnDeadline: new Date(now.getTime() + waitMs),
      // Первая проверка - сразу
      nextTtnCheckAt: now
    }
  });
  if (!count) throw HttpError.conflict('Задание уже изменилось - обновите страницу');
  await tickets.resolveByKey(`order:${id}:ttn-timeout`);
  await crm.enqueueStatus(order, await settings.ownStatusId('ON_PLACED'), 'ttn-wait-resumed');
  return getById(id);
}

/** Вернуть в очередь: только FAILED / CANCELED; если заказ уже был у поставщика - только с force (только ADMIN) */
export async function retry(id: number, force = false, actor?: OrderActor, confirmNoOrder = false) {
  return update(id, { taskStatus: 'NEW', force, confirmNoOrder }, actor);
}

// ---------------------------------------------------------------------------
// Watchdog
// ---------------------------------------------------------------------------

/**
 * BAS взял задание и не присылает ни отчётов, ни heartbeat дольше TASK_LOCK_TIMEOUT_MIN.
 * По умолчанию - FAILED и ручная проверка: BAS мог успеть оформить заказ, повтор создал бы второй.
 * Вернуть в очередь можно только явно (STALE_LOCK_REQUEUE=true) и только если заказ точно не размещён.
 */
export async function releaseStaleLocks() {
  const threshold = new Date(Date.now() - env.TASK_LOCK_TIMEOUT_MIN * 60_000);
  const stale = await prisma.order.findMany({
    where: { taskStatus: 'PROCESSING', lockedAt: { lt: threshold } },
    select: { id: true, attempts: true, originalId: true, lockedBy: true, placedAt: true, supplierOrderId: true, supplierId: true }
  });

  for (const o of stale) {
    const requeue =
      env.STALE_LOCK_REQUEUE && !o.placedAt && !o.supplierOrderId && o.attempts < env.TASK_MAX_ATTEMPTS;
    // lockedAt в условии: если BAS успел прислать heartbeat - не трогаем
    const { count } = await prisma.order.updateMany({
      where: { id: o.id, taskStatus: 'PROCESSING', lockedAt: { lt: threshold } },
      data: {
        taskStatus: requeue ? 'NEW' : 'FAILED',
        retryAt: requeue ? retryAtFor(o.attempts) : null,
        failReason: requeue ? null : 'NO_RESPONSE',
        // Исполнитель пропал посреди работы: заказ у поставщика мог создаться
        placementUncertain: !requeue,
        ...release,
        errorMessage: `Исполнитель ${o.lockedBy ?? ''} не ответил за ${env.TASK_LOCK_TIMEOUT_MIN} мин`
      }
    });
    if (count && !requeue) {
      await supplierHealth.onPlacementFailed(o.supplierId, {
        reason: 'NO_RESPONSE',
        orderId: o.id,
        crmId: o.originalId,
        error: `Исполнитель не ответил за ${env.TASK_LOCK_TIMEOUT_MIN} мин`
      });
      await crm.enqueueStatus(o, await settings.ownStatusId('ON_FAILED'), 'stale');
      await tickets.raise({
        title: `Исполнитель не ответил по заданию (CRM #${o.originalId})`,
        message:
          'Исполнитель не ответил. Проверьте вручную в кабинете поставщика, оформлен ли заказ, прежде чем повторять.',
        source: 'BACKEND',
        severity: 'HIGH',
        orderId: o.id,
        dedupeKey: `order:${o.id}:stale`
      });
    }
  }
  return stale.length;
}

/**
 * BAS получил ТТН (TTN_RECEIVED) и должен поставить её на маркетплейс, но не отчитался и не слал heartbeat
 * дольше TASK_LOCK_TIMEOUT_MIN. Статус не меняем: заказ у поставщика и ТТН уже есть - только тикет.
 */
export async function alarmStaleMarketplace() {
  const threshold = new Date(Date.now() - env.TASK_LOCK_TIMEOUT_MIN * 60_000);
  const stale = await prisma.order.findMany({
    where: { taskStatus: 'TTN_RECEIVED', lockedAt: { lt: threshold } },
    select: { id: true, originalId: true, deliveryNumber: true }
  });
  for (const o of stale) {
    await tickets.raise({
      title: `ТТН не поставлена на маркетплейс (CRM #${o.originalId})`,
      message: `Исполнитель не поставил ТТН ${o.deliveryNumber ?? ''} на маркетплейс за ${env.TASK_LOCK_TIMEOUT_MIN} мин. Поставьте вручную или верните задание исполнитель.`,
      source: 'BACKEND',
      severity: 'HIGH',
      orderId: o.id,
      dedupeKey: `order:${o.id}:marketplace-stale`
    });
  }
  return stale.length;
}

/**
 * Задание стоит в NEW и не выдаётся BAS дольше TTN_TIMEOUT_MIN, потому что поставщику
 * нужен файл ТТН, а в заявке CRM ТТН нет - алярм (один тикет на задание).
 */
export async function alarmMissingCrmTtn() {
  const stuck = await prisma.order.findMany({
    where: {
      taskStatus: 'NEW',
      autoOrder: true,
      deliveryNumber: null,
      ttnMode: 'OWN_TTN',
      createdAt: { lt: new Date(Date.now() - env.TTN_TIMEOUT_MIN * 60_000) }
    },
    select: { id: true, originalId: true, supplier: { select: { name: true } } }
  });
  for (const o of stuck) {
    await tickets.raise({
      title: `Нет ТТН в заявке CRM #${o.originalId}`,
      message: `Поставщик «${o.supplier?.name}» отправляет по нашей ТТН, но в заявке нет ТТН дольше ${env.TTN_TIMEOUT_MIN} мин. Создайте ТТН в SalesDrive - задание уйдёт в работу автоматически.`,
      source: 'BACKEND',
      severity: 'MEDIUM',
      orderId: o.id,
      dedupeKey: `order:${o.id}:no-crm-ttn`
    });
  }
  return stuck.length;
}

/** Сколько ждали ТТН: «30 мин», «72 ч», «1 ч 30 мин» */
export function waitText(from: Date | null, to: Date | null) {
  if (!from || !to) return `${env.TTN_TIMEOUT_MIN} мин`;
  const min = Math.max(1, Math.round((to.getTime() - from.getTime()) / 60_000));
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? (m ? `${h} ч ${m} мин` : `${h} ч`) : `${m} мин`;
}

/** ТТН не пришла к сроку ttnDeadline (ttnWaitHours поставщика или TTN_TIMEOUT_MIN) - алярм */
export async function failTtnTimeouts() {
  const expired = await prisma.order.findMany({
    where: { taskStatus: 'WAITING_TTN', ttnDeadline: { lt: new Date() } },
    select: { id: true, originalId: true, supplierOrderId: true, placedAt: true, ttnWaitFrom: true, ttnDeadline: true }
  });

  for (const o of expired) {
    // Срок - с момента оформления или с последнего «Снова ждать ТТН»
    const waited = waitText(o.ttnWaitFrom ?? o.placedAt, o.ttnDeadline);
    const { count } = await prisma.order.updateMany({
      where: { id: o.id, taskStatus: 'WAITING_TTN', ttnDeadline: o.ttnDeadline, placedAt: o.placedAt },
      data: {
        taskStatus: 'FAILED',
        failReason: 'TTN_TIMEOUT',
        lockedBy: null,
        lockedAt: null,
        claimToken: null,
        errorMessage: `ТТН от поставщика не получена за ${waited}`
      }
    });
    if (count) {
      await crm.enqueueStatus(o, await settings.ownStatusId('ON_FAILED'), 'ttn-timeout');
      await tickets.raise({
        title: `Нет ТТН от поставщика (CRM #${o.originalId})`,
        message: `Заказ у поставщика: ${o.supplierOrderId ?? '-'}. ТТН не получена за ${waited}. Если поставщик ещё отправит - в карточке задания «Снова ждать ТТН».`,
        source: 'BACKEND',
        severity: 'MEDIUM',
        orderId: o.id,
        dedupeKey: `order:${o.id}:ttn-timeout`
      });
    }
  }
  return expired.length;
}
