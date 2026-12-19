import { env } from '@/config/env';
import type { Prisma } from '@/generated/prisma/client';
import type { FailReason, TaskStatus, TtnMode } from '@/generated/prisma/enums';
import { prisma } from '@/lib/prisma';
import { enqueue, isWritebackEnabled } from './crm-writeback.service';
import * as settings from '@/modules/settings/settings.service';
import { PROVIDER } from './crm-sync.service';

// Статус выполнения задания для колонки «Статус автозамовлення» в SalesDrive.
// label - значение (опция списка) в CRM, description - пояснение.
export const CRM_TASK_STATUSES = {
  QUEUED: { label: 'В черзі', description: 'Задание принято, ждёт исполнителя' },
  NO_SUPPLIER: { label: 'Не визначено постачальника', description: 'У товаров нет поставщика или их несколько' },
  WAITING_CRM_TTN: { label: 'Очікує ТТН у CRM', description: 'Отправка по нашей ТТН, а ТТН в заявке ещё нет' },
  WAITING_TTN_PDF: { label: 'Очікує PDF ТТН', description: 'Поставщику нужен PDF ТТН, он ещё скачивается' },
  PROCESSING: { label: 'Оформлюється у постачальника', description: 'Исполнитель оформляет заказ на сайте поставщика' },
  WAITING_SUPPLIER_TTN: { label: 'Розміщено, очікує ТТН постачальника', description: 'Заказ размещён, ждём ТТН от поставщика' },
  SETTING_MARKETPLACE_TTN: { label: 'ТТН отримано, встановлюється на маркетплейс', description: 'ТТН есть, исполнитель ставит её на маркетплейс' },
  PLACED: { label: 'Успішно розміщено', description: 'Заказ размещён у поставщика, всё готово' },
  OUT_OF_STOCK: { label: 'Немає товару у постачальника', description: 'Товара нет в наличии или он не найден' },
  PRICE_CHANGED: { label: 'Змінилась ціна у постачальника', description: 'Цена у поставщика отличается' },
  AUTH_FAILED: { label: 'Помилка авторизації у постачальника', description: 'Не удалось войти в кабинет поставщика' },
  CART_MISMATCH: {
    label: 'Кошик у постачальника не збігся із замовленням',
    description: 'Исполнитель сверил корзину: другие товары или количество - заказ не оформлен'
  },
  SITE_CHANGED: { label: 'Змінився сайт постачальника', description: 'На сайте поставщика не найдены поля - нужно поправить шаблон' },
  TTN_TIMEOUT: { label: 'Не отримано ТТН від постачальника', description: 'Поставщик не дал ТТН вовремя' },
  MARKETPLACE_FAILED: { label: 'Помилка встановлення ТТН на маркетплейс', description: 'ТТН не удалось поставить на маркетплейс' },
  FAILED: { label: 'Помилка розміщення', description: 'Другая ошибка размещения (подробности - в поле ошибки / тикете)' },
  REFUSED: { label: 'Відмова покупця', description: 'Покупатель отказался (мониторинг отказов)' },
  AWAITING_DECISION: { label: 'Є на власному складі - очікує рішення', description: 'Товар есть на нашем складе: оператор решает, откуда отправка' },
  BUYER_RISK: {
    label: 'Покупець у чорному списку - очікує рішення',
    description: 'Покупатель найден в BlackBox (не забирал наложенный платёж): оператор решает, отправлять ли'
  },
  SUPPLIER_CHOICE: {
    label: 'Різні постачальники - очікує рішення',
    description: 'Товары по базе товаров от разных поставщиков: оператор выбирает поставщика'
  },
  OWN_STOCK: { label: 'Відправка з власного складу', description: 'Отправка со своего склада, поставщику заказ не передаётся' },
  CANCELED: { label: 'Скасовано', description: 'Задание снято (галочку «Автозамовлення» сняли или вручную)' }
} as const;

export type CrmTaskStatus = keyof typeof CRM_TASK_STATUSES;

type OrderForStatus = {
  taskStatus: TaskStatus;
  failReason: FailReason | null;
  supplierId: number | null;
  ttnMode: TtnMode | null;
  ttnFileRequired: boolean;
  deliveryNumber: string | null;
  ttnFileKey: string | null;
  refusedAt?: Date | null;
  decisionReasons?: string[];
};

export function computeCrmTaskStatus(o: OrderForStatus): CrmTaskStatus {
  if (o.refusedAt) return 'REFUSED';
  switch (o.taskStatus) {
    case 'NEW':
      // TODO(review): задание с проблемой данных (dataIssue) показывается в CRM как «В черзі» -
      // отдельного статуса нет; причина видна в колонке ошибки и в тикете
      if (!o.supplierId || !o.ttnMode) return 'NO_SUPPLIER';
      if (o.ttnMode === 'OWN_TTN' && !o.deliveryNumber) return 'WAITING_CRM_TTN';
      if (o.ttnMode === 'OWN_TTN' && o.ttnFileRequired && !o.ttnFileKey) return 'WAITING_TTN_PDF';
      return 'QUEUED';
    case 'PROCESSING':
      return 'PROCESSING';
    case 'WAITING_TTN':
      return 'WAITING_SUPPLIER_TTN';
    case 'TTN_RECEIVED':
      return 'SETTING_MARKETPLACE_TTN';
    case 'COMPLETED':
      return 'PLACED';
    case 'CANCELED':
      return 'CANCELED';
    case 'AWAITING_DECISION':
      // Покупатель в BlackBox важнее склада: сначала решают, отправлять ли вообще
      if (o.decisionReasons?.includes('BUYER_RISK')) return 'BUYER_RISK';
      // Ждёт только выбора поставщика (склад не мешает) - свой статус
      if (o.decisionReasons?.length && o.decisionReasons.every(r => r === 'SUPPLIER_CHOICE')) return 'SUPPLIER_CHOICE';
      return 'AWAITING_DECISION';
    case 'OWN_STOCK':
      return 'OWN_STOCK';
    case 'FAILED':
      switch (o.failReason) {
        case 'OUT_OF_STOCK':
        case 'PRICE_CHANGED':
        case 'AUTH_FAILED':
        case 'SITE_CHANGED':
        case 'TTN_TIMEOUT':
        case 'MARKETPLACE_FAILED':
        case 'CART_MISMATCH':
          return o.failReason;
        default:
          return 'FAILED';
      }
  }
}

export function isTaskStatusFieldEnabled() {
  return Boolean(env.SALESDRIVE_FIELD_TASK_STATUS) && isWritebackEnabled();
}

async function valueMap(): Promise<Record<string, string | number>> {
  // Старое место хранения (crm_sync_state) + настройки (приоритет)
  const state = await prisma.crmSyncState.findUnique({ where: { id: PROVIDER }, select: { taskStatusValues: true } });
  const legacy = (state?.taskStatusValues as Record<string, string | number> | null) ?? {};
  const { values } = await settings.get('crmTaskStatusValues');
  const merged: Record<string, string | number> = { ...legacy };
  for (const [k, v] of Object.entries(values)) {
    if (v === null) delete merged[k];
    else merged[k] = v;
  }
  return merged;
}

/** Что писать в колонку: ID опции списка (если сопоставлено) или текст статуса */
export function crmValue(code: CrmTaskStatus, map: Record<string, string | number>) {
  // BUYER_RISK появился позже: если для него не сопоставлена опция, а для «очікує рішення» есть -
  // пишем её (в поле-список текст не примется)
  // Коды, появившиеся позже: без своей опции пишем опцию «общего» кода (в поле-список текст не примется)
  const fallback =
    code === 'BUYER_RISK' || code === 'SUPPLIER_CHOICE' ? map.AWAITING_DECISION : code === 'CART_MISMATCH' ? map.FAILED : undefined;
  return map[code] ?? fallback ?? CRM_TASK_STATUSES[code].label;
}

/**
 * Находит задания, у которых статус для CRM изменился, и ставит запись в очередь.
 * Несколько смен статуса подряд схлопываются в одну запись (обновляем ещё не отправленную).
 */
export async function pushTaskStatuses(limit = 200) {
  if (!isTaskStatusFieldEnabled()) return 0;
  // Выключено в панели (Настройки → Колонка «Статус автозаказа») - ничего не пишем; включат - отправятся актуальные статусы
  const cfg = await settings.get('crmTaskStatusValues');
  if (!cfg.enabled) return 0;
  const skip = new Set(cfg.skip);
  const map = await valueMap();
  const candidates = await prisma.order.findMany({
    where: {
      OR: [{ crmTaskStatus: null, autoOrder: true }, { updatedAt: { gt: new Date(Date.now() - 3 * 86_400_000) } }]
    },
    select: {
      id: true,
      originalId: true,
      taskStatus: true,
      failReason: true,
      supplierId: true,
      ttnMode: true,
      ttnFileRequired: true,
      deliveryNumber: true,
      ttnFileKey: true,
      refusedAt: true,
      decisionReasons: true,
      errorMessage: true,
      supplierOrderId: true,
      crmTaskStatus: true
    },
    orderBy: { updatedAt: 'desc' },
    take: 2000
  });

  let pushed = 0;
  for (const o of candidates) {
    if (pushed >= limit) break;
    const code = computeCrmTaskStatus(o);
    if (code === o.crmTaskStatus) continue;

    // Статус не передаётся (выбран в панели): запоминаем, что он обработан, - без запроса к CRM.
    // В CRM остаётся последний переданный статус
    if (skip.has(code)) {
      await prisma.order.updateMany({ where: { id: o.id, crmTaskStatus: o.crmTaskStatus }, data: { crmTaskStatus: code } });
      continue;
    }

    const data: Record<string, unknown> = { [env.SALESDRIVE_FIELD_TASK_STATUS!]: crmValue(code, map) };
    if (env.SALESDRIVE_FIELD_TASK_ERROR) {
      const isProblem = ['NO_SUPPLIER', 'WAITING_CRM_TTN'].includes(code) || o.taskStatus === 'FAILED';
      data[env.SALESDRIVE_FIELD_TASK_ERROR] = isProblem ? (o.errorMessage ?? CRM_TASK_STATUSES[code].description).slice(0, 500) : '';
    }
    // Номер заказа у поставщика пишется отдельно (pushSupplierOrderIds) - не зависит от этой колонки

    // Защита от гонки: фиксируем, только если статус не поменяли параллельно
    const { count } = await prisma.order.updateMany({
      where: { id: o.id, crmTaskStatus: o.crmTaskStatus },
      data: { crmTaskStatus: code }
    });
    if (!count) continue;

    const pending = await prisma.crmOutbox.findFirst({
      where: { orderId: o.id, kind: 'TASK_STATUS', status: 'PENDING' },
      orderBy: { id: 'desc' }
    });
    if (pending) {
      await prisma.crmOutbox.update({
        where: { id: pending.id },
        data: { data: { ...(pending.data as object), ...data } as Prisma.InputJsonValue }
      });
    } else {
      await enqueue({ orderId: o.id, crmId: o.originalId, kind: 'TASK_STATUS', data });
    }
    pushed++;
  }
  return pushed;
}

/**
 * Номер заказа у поставщика -> колонка CRM SALESDRIVE_FIELD_SUPPLIER_ORDER (если указана).
 * Пишется, как только номер появился или изменился (чтение шаблоном после оформления, правка в панели),
 * независимо от колонки «Статус автозамовлення». Уже записанный номер - в crmSupplierOrderId, повторно не шлём.
 * Смотрим задания, изменённые за последние 3 дня (как статусы), чтобы не переписывать всю историю.
 */
export async function pushSupplierOrderIds(limit = 200) {
  const field = env.SALESDRIVE_FIELD_SUPPLIER_ORDER;
  if (!field) return 0;
  const candidates = await prisma.order.findMany({
    where: { supplierOrderId: { not: null }, updatedAt: { gt: new Date(Date.now() - 3 * 86_400_000) } },
    select: { id: true, originalId: true, supplierOrderId: true, crmSupplierOrderId: true },
    orderBy: { updatedAt: 'desc' },
    take: 2000
  });

  let pushed = 0;
  for (const o of candidates) {
    if (pushed >= limit) break;
    if (o.supplierOrderId === o.crmSupplierOrderId) continue;
    // Защита от гонки: фиксируем, только если параллельно не записали другой номер
    const { count } = await prisma.order.updateMany({
      where: { id: o.id, crmSupplierOrderId: o.crmSupplierOrderId },
      data: { crmSupplierOrderId: o.supplierOrderId }
    });
    if (!count) continue;
    const data = { [field]: o.supplierOrderId };
    // Ещё не отправленная запись - обновляем её (номер поменяли до отправки)
    const pending = await prisma.crmOutbox.findFirst({
      where: { orderId: o.id, kind: 'SUPPLIER_ORDER', status: 'PENDING' },
      orderBy: { id: 'desc' }
    });
    if (pending) {
      await prisma.crmOutbox.update({ where: { id: pending.id }, data: { data: data as Prisma.InputJsonValue } });
    } else {
      await enqueue({ orderId: o.id, crmId: o.originalId, kind: 'SUPPLIER_ORDER', data });
    }
    pushed++;
  }
  return pushed;
}

/** Список для настройки колонки в CRM */
export async function listForSetup() {
  const map = await valueMap();
  return {
    field: env.SALESDRIVE_FIELD_TASK_STATUS ?? null,
    errorField: env.SALESDRIVE_FIELD_TASK_ERROR ?? null,
    supplierOrderField: env.SALESDRIVE_FIELD_SUPPLIER_ORDER ?? null,
    // Колонка, которую сервис читает: комментарий для поставщика (вместо вариантов и шаблона)
    supplierCommentField: env.SALESDRIVE_FIELD_SUPPLIER_COMMENT ?? null,
    enabled: isTaskStatusFieldEnabled(),
    statuses: Object.entries(CRM_TASK_STATUSES).map(([code, s]) => ({
      code,
      label: s.label,
      description: s.description,
      crmValue: map[code] ?? null
    }))
  };
}
