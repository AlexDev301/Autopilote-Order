import { rememberStatusLabels, shippedInCrm } from './order-status';
import { env } from '@/config/env';
import { Prisma } from '@/generated/prisma/client';
import * as stockCheck from '@/modules/product-lookup/stock-check.service';
import * as buyerCheck from '@/modules/blackbox/buyer-check.service';
import { dropReason } from '@/modules/orders/decision-reasons';
import type { TaskStatus } from '@/generated/prisma/enums';
import { blindIndex, encryptJson, encryptOpt } from '@/lib/crypto';
import { prisma } from '@/lib/prisma';
import * as tickets from '@/modules/tickets/tickets.service';
import { HttpError } from '@/shared/errors/http-error';
import { enqueueTaskId } from './crm-writeback.service';
import * as sd from './salesdrive/salesdrive.client';
import { mapOrder, type NormalizedOrder } from './salesdrive/salesdrive.mapper';
import * as ttnPdf from '@/modules/orders/ttn-pdf.service';
import { dependsOnTtn, policyForSupplierId } from '@/modules/orders/ttn-policy';
import * as refusals from './refusal-monitor.service';
import * as outcomes from './outcome-tracker.service';
import * as limiter from './salesdrive/salesdrive.rate-limiter';
import { CrmRateLimitError } from './salesdrive/salesdrive.rate-limiter';
import { toCrmTime } from './salesdrive/salesdrive.time';
import { sdOrderSchema } from './salesdrive/salesdrive.types';

export const PROVIDER = 'salesdrive';
// Перекрытие окна опроса: заявки, изменённые во время прошлого прогона, и рассинхрон часов
const OVERLAP_MS = 2 * 60_000;
// Если прогон «завис» (процесс упал), через сколько считать блокировку протухшей
const STALE_RUN_MS = 10 * 60_000;
// Предохранитель от бесконечной пагинации

export type SyncResult = {
  status: 'ok' | 'skipped' | 'rate_limited' | 'error';
  reason?: string;
  fetched: number;
  created: number;
  updated: number;
  unchanged: number;
  ignored: number;
  pages: number;
  retryAt?: string;
};

export async function getState() {
  return prisma.crmSyncState.upsert({
    where: { id: PROVIDER },
    create: { id: PROVIDER, intervalSec: env.SALESDRIVE_POLL_INTERVAL_SEC },
    update: {}
  });
}

export async function getStatus() {
  const state = await getState();
  return {
    provider: PROVIDER,
    configured: sd.isConfigured(),
    pollerEnabledByEnv: env.CRM_POLLER_ENABLED,
    fields: {
      autoOrder: env.SALESDRIVE_FIELD_AUTO_ORDER,
      setupTransportNumber: env.SALESDRIVE_FIELD_SETUP_TTN,
      supplierTtn: env.SALESDRIVE_FIELD_SUPPLIER_TTN,
      taskId: env.SALESDRIVE_FIELD_TASK_ID,
      supplierComment: env.SALESDRIVE_FIELD_SUPPLIER_COMMENT ?? null
    },
    writeback: { enabled: env.SALESDRIVE_WRITEBACK_ENABLED, mode: env.SALESDRIVE_UPDATE_MODE },
    ...state,
    rateLimit: await limiter.usage()
  };
}

export async function updateSettings(dto: {
  taskStatusValues?: Record<string, string | number> | null;
  enabled?: boolean;
  intervalSec?: number;
  extraFilters?: Record<string, unknown> | null;
  resetCursor?: Date | null;
}) {
  await getState();
  return prisma.crmSyncState.update({
    where: { id: PROVIDER },
    data: {
      enabled: dto.enabled,
      intervalSec: dto.intervalSec,
      ...(dto.extraFilters !== undefined && {
        extraFilters: dto.extraFilters === null ? Prisma.DbNull : (dto.extraFilters as Prisma.InputJsonValue)
      }),
      ...(dto.resetCursor !== undefined && { cursor: dto.resetCursor }),
      ...(dto.taskStatusValues !== undefined && {
        taskStatusValues: dto.taskStatusValues === null ? Prisma.DbNull : (dto.taskStatusValues as Prisma.InputJsonValue)
      })
    }
  });
}

/** Атомарно захватываем прогон (безопасно и при нескольких инстансах сервиса) */
async function acquireRun(): Promise<boolean> {
  await getState();
  const { count } = await prisma.crmSyncState.updateMany({
    where: {
      id: PROVIDER,
      OR: [{ isRunning: false }, { lastRunAt: { lt: new Date(Date.now() - STALE_RUN_MS) } }]
    },
    data: { isRunning: true, lastRunAt: new Date() }
  });
  return count === 1;
}

/**
 * Один прогон синхронизации:
 * берём заявки, изменённые с момента прошлого успешного прогона (filter[updateAt][from]),
 * с фильтром filter[<поле автозаказа>][]=1, постранично, и upsert'им их как задания.
 */
export async function runSync(trigger: 'poller' | 'manual' = 'poller'): Promise<SyncResult> {
  const result: SyncResult = { status: 'ok', fetched: 0, created: 0, updated: 0, unchanged: 0, ignored: 0, pages: 0 };

  if (!sd.isConfigured()) return { ...result, status: 'skipped', reason: 'SALESDRIVE_API_KEY is not set' };
  if (!(await acquireRun())) return { ...result, status: 'skipped', reason: 'sync already running' };

  const runStartedAt = new Date();
  const state = await getState();
  const from = state.cursor
    ? new Date(state.cursor.getTime() - OVERLAP_MS)
    : new Date(Date.now() - env.SALESDRIVE_INITIAL_LOOKBACK_HOURS * 3_600_000);

  const filter: sd.ListOrdersParams['filter'] = {
    ...((state.extraFilters as Record<string, sd.FilterValue> | null) ?? {}),
    updateAt: { from: toCrmTime(from, env.SALESDRIVE_TIMEZONE) },
    // Поле-чекбокс фильтруется массивом: filter[avtozamovlenna_2][]=1 (как в документации SalesDrive)
    ...(env.SALESDRIVE_FILTER_AUTO_ORDER && { [env.SALESDRIVE_FIELD_AUTO_ORDER]: [1] })
  };

  try {
    let done = false;
    const maxPages = env.SALESDRIVE_MAX_PAGES_PER_RUN;
    for (let page = 1; page <= maxPages; page++) {
      const res = await sd.listOrders({ page, limit: env.SALESDRIVE_PAGE_LIMIT, filter }, { manual: trigger === 'manual' });
      if (page === 1) await rememberStatusLabels(res.meta);
      result.pages = page;
      result.fetched += res.data.length;

      for (const rawOrder of res.data) {
        const parsed = sdOrderSchema.safeParse(rawOrder);
        if (!parsed.success) {
          result.ignored++;
          console.warn('[crm-sync] unparsable order skipped', z_err(parsed.error));
          continue;
        }
        const mapped = mapOrder(parsed.data);
        try {
          const { outcome } = await upsertOrder(mapped, rawOrder);
          result[outcome]++;
        } catch (err) {
          // Одна «битая» заявка не должна останавливать синхронизацию остальных
          if (err instanceof CrmRateLimitError) throw err;
          result.ignored++;
          const message = err instanceof Error ? err.message : String(err);
          console.error(`[crm-sync] заявка ${mapped.crmId} не обработана:`, message);
          await tickets.raise({
            title: `Не удалось обработать заявку CRM #${mapped.crmId}`,
            message: `${message.slice(0, 1700)}\n\nЗаявка будет обработана заново при следующем изменении в CRM или при сбросе курсора (PATCH /api/crm/sync/settings { resetCursor }).`,
            source: 'BACKEND',
            severity: 'MEDIUM',
            dedupeKey: `crm:order-failed:${mapped.crmId}`
          });
        }
      }

      const pageCount = res.pagination?.pageCount;
      done = pageCount ? page >= pageCount : res.data.length < env.SALESDRIVE_PAGE_LIMIT;
      if (done) break;
    }

    // Сортировку SalesDrive /api/order/list/ задать нельзя (в документации нет параметра), поэтому
    // продвигать курсор по максимальному updateAt обработанных заявок небезопасно: при сортировке
    // «новые сначала» заявки со следующих страниц остались бы позади курсора и потерялись.
    // Неполный прогон курсор не двигает - следующий пройдёт то же окно заново (upsertOrder
    // идемпотентен и пропускает неизменённые заявки по crmUpdatedAt).
    // TODO(review): уточнить сортировку SalesDrive и вернуть продвижение курсора по maxUpdateAt
    const cursor = done ? runStartedAt : state.cursor;
    if (!done) {
      console.warn(`[crm-sync] неполный прогон: ${maxPages} страниц, курсор не сдвинут`);
      await tickets.raise({
        title: 'Синхронизация CRM не успевает за один прогон',
        message: `За один прогон не удалось получить все заявки (> ${maxPages * env.SALESDRIVE_PAGE_LIMIT}). Увеличьте SALESDRIVE_MAX_PAGES_PER_RUN или проверьте фильтры. Курсор не сдвигается, пока прогон не дойдёт до конца.`,
        source: 'BACKEND',
        severity: 'HIGH',
        dedupeKey: 'crm:sync:incomplete'
      });
    }

    await prisma.crmSyncState.update({
      where: { id: PROVIDER },
      data: {
        isRunning: false,
        cursor,
        lastSuccessAt: new Date(),
        lastError: null,
        lastFetched: result.fetched,
        lastCreated: result.created,
        lastUpdated: result.updated
      }
    });
    if (result.created || result.updated) {
      console.log(`[crm-sync:${trigger}] fetched=${result.fetched} created=${result.created} updated=${result.updated}`);
    }
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await prisma.crmSyncState.update({
      where: { id: PROVIDER },
      data: { isRunning: false, lastError: message.slice(0, 2000) }
    });

    if (err instanceof CrmRateLimitError) {
      return { ...result, status: 'rate_limited', reason: message, retryAt: err.retryAt.toISOString() };
    }

    await tickets.raise({
      title: 'Ошибка получения заказов из CRM (SalesDrive)',
      message: `${message}\n${err instanceof sd.SalesDriveError && err.body ? `Ответ: ${err.body}` : ''}`,
      source: 'BACKEND',
      severity: err instanceof sd.SalesDriveError && (err.statusCode === 401 || err.statusCode === 403) ? 'CRITICAL' : 'HIGH',
      dedupeKey: 'crm:salesdrive:fetch'
    });
    console.error(`[crm-sync:${trigger}] failed:`, message);
    return { ...result, status: 'error', reason: message };
  }
}

function z_err(e: { issues: Array<{ path: PropertyKey[]; message: string }> }) {
  return e.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ');
}

// ---------------------------------------------------------------------------
// Upsert заявки -> задание
// ---------------------------------------------------------------------------

type Outcome = 'created' | 'updated' | 'unchanged' | 'ignored';

type UpsertResult = {
  itemsUpdated?: boolean;
  outcome: Outcome;
  dataIssue?: string | null;
  orderId?: number;
  originalId?: string;
  fetchTtnPdf?: boolean;
  supplierIssue?: string;
};

/** Upsert заявки CRM в задание (экспорт - для тестов) */
/**
 * Повторно загрузить одну заявку из CRM (кнопка «Обновить из CRM»): запрос по ID, без курсора синхронизации,
 * даже если в CRM она не менялась. Задание в работе у исполнителя не меняется - как при обычной синхронизации.
 */
export async function resyncOne(crmId: string) {
  // SalesDrive фильтрует номер заявки только диапазоном: filter[id][from] / filter[id][to].
  // Простой filter[id]=N он молча игнорирует и отдаёт последние заявки - нужной среди них нет («не найдена»)
  const res = await sd.listOrders({ page: 1, limit: 5, filter: { id: { from: crmId, to: crmId } } }, { manual: true });
  const raw = res.data.find(r => String((r as { id?: unknown }).id) === String(crmId));
  if (!raw) throw HttpError.notFound(`Заявка #${crmId} не найдена в CRM`);
  const parsed = sdOrderSchema.safeParse(raw);
  if (!parsed.success) throw HttpError.badRequest(`Заявка #${crmId}: неожиданный формат данных CRM (${z_err(parsed.error)})`);
  await rememberStatusLabels(res.meta);
  return upsertOrder(mapOrder(parsed.data), raw, { force: true });
}

export async function upsertOrder(
  o: NormalizedOrder,
  raw: unknown,
  /** force - обновить, даже если в CRM заявка не менялась (повторная загрузка вручную) */
  opts: { force?: boolean } = {}
): Promise<UpsertResult> {
  const existing = await prisma.order.findUnique({
    where: { originalId: o.crmId },
    select: { id: true, crmUpdatedAt: true, shipmentConfirmedAt: true, crmStatusId: true }
  });

  // Новая заявка без галочки «Автозамовлення» нам не нужна
  if (!existing && !o.autoOrder) return { outcome: 'ignored' };

  if (!opts.force && existing && o.updateAt && existing.crmUpdatedAt?.getTime() === o.updateAt.getTime()) {
    return { outcome: 'unchanged' };
  }

  const shipped = !existing?.shipmentConfirmedAt && (await shippedInCrm(o.crmStatusId) || await shippedInCrm(existing?.crmStatusId));
  const result = await prisma.$transaction(async tx => {
    const [paymentMethod, deliveryMethod] = await Promise.all([
      o.paymentMethodCrmId
        ? tx.paymentMethod.findUnique({ where: { crmId: o.paymentMethodCrmId }, select: { id: true } })
        : null,
      o.deliveryMethodCrmId
        ? tx.deliveryMethod.findUnique({ where: { crmId: o.deliveryMethodCrmId }, select: { id: true } })
        : null
    ]);

    const crmData = {
      crmStatusId: o.crmStatusId,
      ...(shipped && { shipmentConfirmedAt: new Date() }),
      autoOrder: o.autoOrder,
      setupTransportNumber: o.setupTransportNumber,
      // ПДн - шифруем (AES-256-GCM), телефон дополнительно - слепой индекс для поиска
      recipientName: encryptOpt(o.recipientName),
      recipientPhone: encryptOpt(o.recipientPhone),
      recipientPhoneHash: blindIndex(o.recipientPhone),
      deliveryCity: o.delivery.city,
      deliveryAddress: encryptOpt(o.delivery.address),
      deliveryBranch: o.delivery.branch,
      deliveryKind: o.delivery.kind,
      deliveryStreet: encryptOpt(o.delivery.street),
      deliveryHouse: encryptOpt(o.delivery.house),
      deliveryFlat: encryptOpt(o.delivery.flat),
      deliveryCityRef: o.delivery.cityRef,
      deliveryBranchRef: o.delivery.branchRef,
      deliveryPostIndex: o.delivery.postIndex,
      deliveryProvider: o.delivery.provider,
      paymentAmount: o.paymentAmount,
      prepaymentAmount: o.prepaymentAmount,
      comment: encryptOpt(o.comment),
      supplierComment: encryptOpt(o.supplierComment),
      crmOrderTime: o.orderTime,
      crmUpdatedAt: o.updateAt,
      crmPayload: encryptJson(raw),
      syncedAt: new Date(),
      paymentMethodId: paymentMethod?.id ?? null,
      deliveryMethodId: deliveryMethod?.id ?? null
    };

    const crmTtn = o.delivery.trackingNumber;

    if (!existing) {
      const customerId = await upsertCustomer(tx, o);
      const order = await tx.order.create({
        data: { originalId: o.crmId, customerId, taskStatus: 'NEW', deliveryNumber: crmTtn, crmSupplierTtn: o.supplierTtn, ...crmData }
      });
      // Поставщика из CRM не берём: его назначит проверка по базе товаров (supplier_id) или оператор вручную
      await replaceItems(tx, order.id, o);
      const supplier = { id: null as number | null, issue: undefined as string | undefined };
      await tx.order.update({
        where: { id: order.id },
        data: {
          supplierId: supplier.id,
          errorMessage: supplier.issue ?? (o.dataIssue ? `Проблема с данными заявки: ${o.dataIssue}` : null),
          dataIssue: o.dataIssue,
          // Режим ТТН - от поставщика; если он принимает оба варианта - по наличию ТТН в заявке
          ...(await policyForSupplierId(supplier.id, tx, Boolean(crmTtn)))
        }
      });
      // Пишем в CRM «ID Автозамовлення» - заявка принята сервисом
      await enqueueTaskId(order, tx);
      return {
        outcome: 'created' as const,
        orderId: order.id,
        fetchTtnPdf: Boolean(crmTtn && supplier.id),
        supplierIssue: supplier.issue,
        dataIssue: o.dataIssue
      };
    }

    // Свежее состояние задания под блокировкой строки: BAS мог взять его после чтения выше.
    // claimNext берёт строки через FOR UPDATE SKIP LOCKED - пока мы держим блокировку, он это задание пропустит.
    const [fresh] = await tx.$queryRaw<
      Array<{
        task_status: string;
        can_refresh_failed: boolean;
        crm_updated_at: Date | null;
        canceled_by: string | null;
        delivery_number: string | null;
        supplier_id: number | null;
        ttn_file_key: string | null;
        supplier_manual: boolean;
        crm_supplier_ttn: boolean;
        recipient_phone_hash: string | null;
      }>
    >`SELECT task_status::text AS task_status,
             (placed_at IS NULL AND supplier_order_id IS NULL AND NOT placement_uncertain
              AND claim_token IS NULL AND COALESCE(supplier_charged, 0) = 0) AS can_refresh_failed,
             crm_updated_at, canceled_by, delivery_number, supplier_id, ttn_file_key, supplier_manual, crm_supplier_ttn,
             recipient_phone_hash
        FROM orders WHERE id = ${existing.id} FOR UPDATE`;
    // Запросы ручного обновления и фонового опроса могут завершиться в обратном порядке.
    // force позволяет перечитать ту же версию, но не откатиться к более ранней.
    if (o.updateAt && fresh?.crm_updated_at) {
      const delta = o.updateAt.getTime() - fresh.crm_updated_at.getTime();
      if (delta < 0 || (delta === 0 && !opts.force)) return { outcome: 'unchanged' as const };
    }
    const current = fresh!.task_status as TaskStatus;

    // Самовосстановление: если в CRM нет нашего ID (запись потерялась/стёрли вручную) - пишем снова
    const healTaskId = async () => {
      if (o.taskIdInCrm === String(existing.id)) return;
      // Не чаще раза в 6 ч: если CRM не принимает поле (неверное имя), не жжём лимиты на каждом опросе
      const pendingTaskId = await tx.crmOutbox.count({
        where: {
          orderId: existing.id,
          kind: 'TASK_ID',
          OR: [{ status: 'PENDING' }, { createdAt: { gt: new Date(Date.now() - 6 * 3_600_000) } }]
        }
      });
      if (!pendingTaskId) await enqueueTaskId({ id: existing.id, originalId: o.crmId }, tx);
    };

    // Задание уже в работе / размещено / закрыто / отправляется с нашего склада - синхронизация меняет только данные CRM.
    // AWAITING_DECISION (ждёт решения по складу) ведёт себя как NEW: его можно снять из CRM и пересчитать товары
    // По явному запросу оператора обновляем неразмещённую заявку, не переводя её в очередь.
    const refreshFailed = current === 'FAILED' && opts.force && fresh!.can_refresh_failed;
    if (!refreshFailed && current !== 'NEW' && current !== 'CANCELED' && current !== 'AWAITING_DECISION') {
      await tx.order.update({ where: { id: existing.id }, data: crmData });
      await healTaskId();
      return { outcome: 'updated' as const, orderId: existing.id };
    }

    let taskStatus: TaskStatus = current;
    let canceledBy: string | null | undefined;
    if ((current === 'NEW' || current === 'AWAITING_DECISION') && !o.autoOrder) {
      taskStatus = 'CANCELED';
      canceledBy = 'CRM';
    }
    // Вернуть в очередь можно только то, что сняли из CRM (не вручную и не по отказу покупателя)
    if (current === 'CANCELED' && o.autoOrder && fresh!.canceled_by === 'CRM') {
      taskStatus = 'NEW';
      canceledBy = null;
    }
    const editable = refreshFailed || taskStatus === 'NEW' || taskStatus === 'AWAITING_DECISION';
    const ttnChanged = editable && Boolean(crmTtn) && crmTtn !== fresh!.delivery_number;
    // В CRM поменяли телефон получателя - проверка BlackBox относилась к старому номеру
    const bbActive = await buyerCheck.isActive();
    const phoneChanged = editable && bbActive && blindIndex(o.recipientPhone) !== fresh!.recipient_phone_hash;
    const returnedFromCrm = current === 'CANCELED' && taskStatus === 'NEW';

    await tx.order.update({
      where: { id: existing.id },
      data: {
        ...crmData,
        taskStatus,
        ...(canceledBy !== undefined && { canceledBy }),
        // Вернули в очередь из CRM - остатки на складе могли измениться: проверить по базе заново.
        // Старые причины ожидания решения недействительны - проверки пройдут заново
        ...(returnedFromCrm && { decisionReasons: [] }),
        ...(returnedFromCrm && stockCheck.isEnabled() && STOCK_RECHECK),
        ...((returnedFromCrm || phoneChanged) && bbActive && buyerCheck.BUYER_RECHECK),
        // Новая ТТН в CRM - старый PDF больше не актуален
        ...(ttnChanged && { deliveryNumber: crmTtn, ...ttnPdf.resetForNumber })
      }
    });
    await healTaskId();
    // Ждало решения из-за BlackBox, а телефон сменился - причина снята (если других нет - обратно в очередь)
    if (phoneChanged) await dropReason(tx, existing.id, 'BUYER_RISK');

    if (!editable) return { outcome: 'updated' as const, orderId: existing.id, stockTicketObsolete: current === 'AWAITING_DECISION' };

    // Некорректный ответ CRM не должен стереть позиции при ручном обновлении.
    if (opts.force && !o.items.length) throw HttpError.badRequest('CRM не вернула товары. Проверьте состав заявки в SalesDrive. Изменения не сохранены.');
    const items = await replaceItems(tx, existing.id, o);
    // Поставщик задания из CRM не меняется (его назначает проверка по базе или оператор)
    const supplier = { ...items, id: fresh!.supplier_id, issue: undefined as string | undefined };
    // Состав заявки изменился - проверка по базе и остаткам склада недействительна: проверяем заново.
    // Ждавшее решения задание возвращается в очередь на проверку (решение принимается по новому составу)
    const recheckStock = supplier.changed && stockCheck.isEnabled();
    if (recheckStock) {
      await tx.order.update({ where: { id: existing.id }, data: STOCK_RECHECK });
      // Причина «склад» снята; если задание ждало решения только из-за неё - возвращается в очередь
      await dropReason(tx, existing.id, 'OWN_STOCK');
    }
    // Поставщик, назначенный вручную, синхронизация не меняет
    const manual = fresh!.supplier_manual;
    const supplierId = manual ? fresh!.supplier_id : (supplier.id ?? (supplier.issue ? null : fresh!.supplier_id));
    const supplierChanged = supplierId !== fresh!.supplier_id;
    const supplierIssue = manual ? undefined : supplier.issue;
    // В заявке появилась ТТН: у поставщика с двумя вариантами задание переходит на отправку по нашей ТТН.
    // Пересчитываем только у такого поставщика, иначе ручная настройка режима задания сохраняется
    const ttnAppeared = Boolean(crmTtn) && !fresh!.delivery_number;
    const variantChanged = ttnAppeared && !supplierChanged && (await dependsOnTtn(supplierId, tx));
    const hasTtn = Boolean(crmTtn ?? fresh!.delivery_number);
    await tx.order.update({
      where: { id: existing.id },
      data: {
        supplierId,
        crmSupplierTtn: o.supplierTtn,
        errorMessage: refreshFailed ? undefined : supplierIssue ?? (o.dataIssue ? `Проблема с данными заявки: ${o.dataIssue}` : null),
        dataIssue: o.dataIssue,
        // Режим ТТН пересчитываем только при смене поставщика или появлении ТТН у поставщика с двумя вариантами
        // (иначе ручная настройка задания сохраняется)
        ...((supplierChanged || variantChanged) && (await policyForSupplierId(supplierId, tx, hasTtn)))
      }
    });
    return {
      outcome: 'updated' as const,
      orderId: existing.id,
      itemsUpdated: true,
      fetchTtnPdf: Boolean(supplierId) && hasTtn && (ttnChanged || ((supplierChanged || variantChanged) && !fresh!.ttn_file_key)),
      supplierIssue,
      dataIssue: o.dataIssue,
      stockTicketObsolete: recheckStock && taskStatus === 'AWAITING_DECISION',
      buyerTicketObsolete: phoneChanged
    };
  });

  // Задание, ждавшее решения по складу, снято из CRM или его состав изменился - старый тикет больше не актуален
  if (result.orderId && 'stockTicketObsolete' in result && result.stockTicketObsolete) {
    await tickets.resolveByKey(`order:${result.orderId}:stock`);
    // Снято из CRM - тикет BlackBox тоже больше не требует решения
    if (!('buyerTicketObsolete' in result)) await tickets.resolveByKey(`order:${result.orderId}:buyer`);
  }
  if (result.orderId && 'buyerTicketObsolete' in result && result.buyerTicketObsolete) {
    await tickets.resolveByKey(`order:${result.orderId}:buyer`);
  }

  // Побочные действия - после коммита
  if (result.orderId && result.supplierIssue) {
    await tickets.raise({
      title: `Не удалось определить поставщика (CRM #${o.crmId})`,
      message: result.supplierIssue,
      source: 'BACKEND',
      severity: 'MEDIUM',
      orderId: result.orderId,
      dedupeKey: `order:${result.orderId}:supplier`
    });
  }
  if (result.orderId && result.dataIssue) {
    await tickets.raise({
      title: `Проблема с данными заявки CRM #${o.crmId}`,
      message: `${result.dataIssue}. Задание не будет выдано исполнителю, пока данные в CRM не исправят.`,
      source: 'BACKEND',
      severity: 'MEDIUM',
      orderId: result.orderId,
      dedupeKey: `order:${result.orderId}:data`
    });
  }
  // Мониторинг отказов: статус отказа / причина отказа в заявке
  if (result.orderId) {
    await refusals.checkFromSync(result.orderId, o.crmStatusId, o.rejectionReasonId);
    // Исход заказа для аналитики: статус «забрал» / «возврат»
    await outcomes.checkFromSync(result.orderId, o.crmStatusId);
  }
  if (result.orderId && result.fetchTtnPdf) {
    // Качаем PDF только если поставщику он нужен (проверка внутри)
    await ttnPdf.schedule(result.orderId);
  }
  return result;
}

type Tx = Prisma.TransactionClient;

/** Сбросить проверку по базе товаров: задание будет проверено заново до выдачи BAS */
const STOCK_RECHECK = { stockCheckedAt: null, stockCheckAttempts: 0, stockCheckNextAt: null, stockCheckError: null, fulfillment: null };

async function upsertCustomer(tx: Tx, o: NormalizedOrder) {
  const data = {
    first_name: encryptOpt(o.customer.firstName) ?? '',
    last_name: encryptOpt(o.customer.lastName)
  };
  const phoneHash = blindIndex(o.customer.phone);
  if (!phoneHash) {
    return (await tx.customer.create({ data })).id;
  }
  const c = await tx.customer.upsert({
    where: { phoneHash },
    create: { ...data, phone: encryptOpt(o.customer.phone), phoneHash },
    update: data
  });
  return c.id;
}

/**
 * Позиции заявки: сопоставляем с имеющимися (сохраняются id, skipTtn, данные проверки по базе).
 * Поставщика из CRM («Постачальник») не берём - только база товаров. changed - изменился состав позиций
 * (товар, артикул, вариант или количество): нужна новая проверка по базе товаров.
 */
async function replaceItems(tx: Tx, orderId: number, o: NormalizedOrder): Promise<{ changed: boolean }> {
  let changed = false;
  const existingItems = await tx.orderItem.findMany({
    where: { orderId },
    include: { product: { select: { crmId: true } } },
    orderBy: { id: 'asc' }
  });
  const keyOf = (crmProductId: string | null | undefined, variant: string | null, sku: string | null) =>
    `${crmProductId ?? ''}|${variant ?? ''}|${sku ?? ''}`;
  const pool = new Map<string, typeof existingItems>();
  for (const it of existingItems) {
    const k = keyOf(it.product.crmId, it.variant, it.sku);
    pool.set(k, [...(pool.get(k) ?? []), it]);
  }

  for (const item of o.items) {
    const product = await tx.product.upsert({
      where: { crmId: item.crmProductId },
      create: { crmId: item.crmProductId, name: item.name.slice(0, 250), article: item.sku, price: item.price },
      update: {},
      select: { id: true }
    });
    const match = pool.get(keyOf(item.crmProductId, item.variant, item.sku))?.shift();
    if (match) {
      if (match.quantity !== item.quantity) changed = true;
      await tx.orderItem.update({
        where: { id: match.id },
        data: { quantity: item.quantity, price: item.price, discount: item.discount, lineTotal: item.lineTotal, name: item.name, productId: product.id }
      });
    } else {
      changed = true;
      await tx.orderItem.create({
        data: {
          orderId,
          productId: product.id,
          quantity: item.quantity,
          price: item.price,
          discount: item.discount,
          lineTotal: item.lineTotal,
          name: item.name,
          sku: item.sku,
          variant: item.variant
        }
      });
    }
  }
  // Позиции, которых больше нет в заявке
  const leftover = [...pool.values()].flat().map(i => i.id);
  if (leftover.length) {
    changed = true;
    await tx.orderItem.deleteMany({ where: { id: { in: leftover } } });
  }
  return { changed };
}
