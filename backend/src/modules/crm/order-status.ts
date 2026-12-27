import type { Order } from '@/generated/prisma/client';
import { CRM_TASK_STATUSES, computeCrmTaskStatus } from './crm-task-status';
import { prisma } from '@/lib/prisma';
import * as settings from '@/modules/settings/settings.service';

const key = 'crm:order-status-labels';

// Справочник из того же ответа, что и заявки. Роли и настройки пользователя не перезаписываем.
export async function rememberStatusLabels(meta: unknown) {
  const options = (meta as { fields?: { statusId?: { options?: unknown } } } | null)?.fields?.statusId?.options;
  if (!Array.isArray(options)) return;
  const names: Record<string, string> = {};
  for (const item of options) {
    if (!item || !/^[1-9]\d{0,9}$/.test(String(item.value)) || typeof item.text !== 'string') continue;
    const text = item.text.trim();
    if (text && text.length <= 250) names[String(item.value)] = text;
  }
  if (!Object.keys(names).length) return;
  const previous = (await prisma.appSetting.findUnique({ where: { key } }))?.value as
    Record<string, string> | undefined;
  if (Object.entries(names).every(([id, name]) => previous?.[id] === name)) return;
  const value = { ...previous, ...names };
  await prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

export async function statusIndex() {
  const [catalog, configured, refusal] = await Promise.all([
    prisma.appSetting.findUnique({ where: { key } }),
    settings.get('crmStatuses'),
    settings.get('refusalMonitoring')
  ]);
  const names = new Map<number, string>();
  const refused = new Set(refusal.statusIds);
  const shipped = new Set<number>();
  for (const item of configured.items) {
    if (!item.id) continue;
    if (!names.has(item.id)) names.set(item.id, item.name);
    if (item.roles.includes('REFUSAL')) refused.add(item.id);
    if (item.roles.includes('SHIPPED')) shipped.add(item.id);
  }
  for (const [id, name] of Object.entries(catalog?.value ?? {})) {
    if (typeof name === 'string') names.set(Number(id), name);
  }
  return { names, refused, shipped };
}

export async function shippedInCrm(id: number | null | undefined) {
  return Boolean(
    id && (await settings.get('crmStatuses')).items.some(item => item.id === id && item.roles.includes('SHIPPED'))
  );
}

export function supplierSent(code: string | null) {
  return (
    /^(sent|shipped|delivered|returned|accepted:data_gave|передано на (почту|пошту)|відправлен[аиіоий]*|отправлен[аоы]*|доставлен[аиіоый]*|повернен[аиіоий]*)(?:$|\s*·)/iu.test(
      code?.trim() ?? ''
    ) || /·\s*передано на (почту|пошту)$/iu.test(code ?? '')
  );
}

type Snapshot = Pick<
  Order,
  | 'shipmentConfirmedAt'
  | 'supplierStatusAt'
  | 'supplierStatusCode'
  | 'supplierStatus'
  | 'refusedAt'
  | 'refusalStage'
  | 'outcome'
  | 'outcomeAt'
  | 'placementUncertain'
  | 'supplierOrderId'
  | 'placedAt'
  | 'deliveryNumber'
>;

export function shipmentAtRefusal(o: Snapshot, stage = o.refusalStage, at = o.refusedAt ?? new Date()) {
  if (
    (o.shipmentConfirmedAt && o.shipmentConfirmedAt <= at) ||
    (o.outcome && o.outcomeAt && o.outcomeAt <= at) ||
    (o.supplierStatusAt && o.supplierStatusAt <= at && supplierSent(o.supplierStatusCode ?? o.supplierStatus))
  )
    return 'AFTER';
  if (stage === 'BEFORE_SUPPLIER' && !o.placementUncertain && !o.supplierOrderId && !o.placedAt) return 'BEFORE';
  // Печать, упаковка и принятие заказа предшествуют передаче перевозчику.
  if (
    o.supplierStatusAt &&
    o.supplierStatusAt <= at &&
    /^(new|waiting_confirmation|accepted(?::(?:print|data_scan|f8))?|новий|прийнятий|принят)$/iu.test(
      o.supplierStatusCode ?? ''
    )
  )
    return 'BEFORE';
  return 'UNKNOWN';
}

export function displayStatus(o: Order, index: Awaited<ReturnType<typeof statusIndex>>) {
  const crmRefusal = o.crmStatusId !== null && index.refused.has(o.crmStatusId);
  const shipment = o.refusedAt
    ? (o.refusalShipment ?? shipmentAtRefusal(o))
    : crmRefusal
      ? index.shipped.has(o.crmStatusId!)
        ? 'AFTER'
        : shipmentAtRefusal(o, null, o.crmUpdatedAt ?? o.syncedAt ?? new Date())
      : null;
  const autoCode = computeCrmTaskStatus(o);
  return {
    autoOrderStatusCode: autoCode,
    autoOrderStatusText: CRM_TASK_STATUSES[autoCode].label,
    shipmentKnown:
      !!o.shipmentConfirmedAt ||
      !!(o.crmStatusId && index.shipped.has(o.crmStatusId)) ||
      shipmentAtRefusal(o, null, new Date()) === 'AFTER',
    crmStatusName: o.crmStatusId ? (index.names.get(o.crmStatusId) ?? null) : null,
    crmRefusal,
    refusalShipment: shipment
  };
}
