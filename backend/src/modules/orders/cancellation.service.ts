import { randomUUID } from 'node:crypto';
import type { SupplierCancellation, SupplierStatus } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { decrypt } from '@/lib/crypto';
import * as sd from '@/modules/crm/salesdrive/salesdrive.client';
import * as settings from '@/modules/settings/settings.service';
import { getAdapter } from '@/modules/suppliers/api/registry';
import { blockedStatus, statusKey } from '@/modules/suppliers/supplier-statuses.service';
import { buildPlan } from '@/modules/templates/plan.service';
import * as tickets from '@/modules/tickets/tickets.service';
import { HttpError } from '@/shared/errors/http-error';
import type { AuthContext } from '@/shared/types/express';

const lifetime = 15 * 60_000;
const cutoff = () => new Date(Date.now() - lifetime);
const active = ['PENDING', 'CLAIMED', 'AUTHORIZED'];
const excluded = ['DELIVERED', 'RETURNING', 'RETURNED', 'CANCELED'] as const;
const placed = ['WAITING_TTN', 'TTN_RECEIVED', 'COMPLETED'] as const;
function owner(a?: AuthContext) {
  if (!a) throw HttpError.conflict('Нет исполнителя');
  return a.type === 'apiKey' ? 'key:' + a.apiKeyId : 'user:' + a.userId;
}

// Only invoked for a newly recorded refusal, including a concurrent placement that just finished.
export async function schedule(orderId: number) {
  const o = await prisma.order.findUnique({ where: { id: orderId } });
  const cfg = await settings.get('refusalMonitoring');
  if (
    !o?.supplierId ||
    !cfg.enabled || o.createdAt.getTime() < Date.now() - cfg.windowHours * 3600000 ||
    o.refusalShipment === 'AFTER' || o.shipmentConfirmedAt || o.outcome ||
    !o.supplierOrderId ||
    !o.placedAt ||
    o.supplierCanceledAt ||
    o.statusMonitorDone ||
    excluded.some(v => v === o.status) ||
    blockedStatus(o.supplierStatusCode ?? '') ||
    !o.refusedAt ||
    o.refusedAt < cutoff() ||
    !o.crmStatusId ||
    !placed.some(v => v === o.taskStatus) ||
    !(await settings.refusalStatusIds()).includes(o.crmStatusId)
  )
    return false;
  const supplierId = o.supplierId;
  const tpl = await prisma.supplierTemplate.findFirst({ where: { supplierId, kind: 'CANCEL', isActive: true } });
  if (!tpl || tpl.createdAt > o.refusedAt) return false;
  const statuses = await prisma.supplierStatus.findMany({ where: { supplierId } });
  if (
    !statuses.some(s => s.canCancel && !s.isCancel && !s.isFinal && !blockedStatus(s.code)) ||
    !statuses.some(s => s.isCancel)
  )
    return false;
  const created = await prisma.supplierCancellation.createMany({
    data: [
      {
        orderId,
        supplierId,
        supplierOrderId: o.supplierOrderId,
        placedAt: o.placedAt,
        templateId: tpl.id
      }
    ],
    skipDuplicates: true
  });
  return created.count === 1;
}

function sameOrder(j: SupplierCancellation) {
  return {
    id: j.orderId,
    supplierId: j.supplierId,
    supplierOrderId: j.supplierOrderId,
    placedAt: j.placedAt,
    taskStatus: { in: [...placed] },
    status: { notIn: [...excluded] },
    refusedAt: { not: null },
    shipmentConfirmedAt: null, outcome: null,
    OR: [{refusalShipment:null}, {refusalShipment:{not:'AFTER'}}],
    supplierCanceledAt: null
  };
}

export async function claim(supplierId: number | undefined, auth?: AuthContext) {
  const token = randomUUID();
  const job = await prisma.$transaction(async tx => {
    const row = await tx.supplierCancellation.findFirst({
      where: { state: 'PENDING', supplierId, createdAt: { gte: cutoff() } },
      orderBy: { createdAt: 'asc' }
    });
    if (!row) return null;
    const res = await tx.supplierCancellation.updateMany({
      where: { orderId: row.orderId, state: 'PENDING' },
      data: { state: 'CLAIMED', token, owner: owner(auth) }
    });
    return res.count ? row : null;
  });
  if (!job) return null;
  const { orderId, supplierOrderId } = job;
  try {
    const order = await prisma.order.findFirst({
      where: sameOrder(job),
      select: { id: true, originalId: true, supplierId: true, supplierOrderId: true }
    });
    if (!order || !/^[\p{L}\d_-]{1,128}$/u.test(supplierOrderId)) throw Error('Проверьте номер заказа и его состояние');
    const plan = await buildPlan(orderId, auth, { kind: 'CANCEL' });
    if (plan.template?.id !== job.templateId || plan.supplierOrderId !== supplierOrderId)
      throw Error('Шаблон или заказ изменился');
    return { checkId: orderId, orderId, order, crmId: order.originalId, checkToken: token, kind: 'CANCEL', plan };
  } catch (err) {
    await fail(job, err instanceof Error ? err.message : 'Ошибка плана отмены');
    return null;
  }
}

type Request = { checkToken: string; supplierOrderId: string; supplierStatus: string };
type Status = Pick<SupplierStatus, 'key' | 'canCancel' | 'isCancel' | 'isFinal'>;
export function matchStatus(rows: Status[], text: string, provider?: string | null) {
  const key = statusKey(text);
  const codes =
    getAdapter(provider)
      ?.knownStatuses.filter(s => statusKey(s.label) === key)
      .map(s => statusKey(s.code)) ?? [];
  const matched = rows.filter(s => s.key === key || codes.includes(s.key));
  return matched.length === 1 ? matched[0] : undefined;
}

async function permitted(j: SupplierCancellation, dto: Request) {
  const o = await prisma.order.findFirst({ where: sameOrder(j), include: { supplier: true } });
  const s = o?.supplier;
  if (
    !o ||
    !s ||
    o.statusMonitorDone ||
    j.supplierOrderId !== dto.supplierOrderId ||
    blockedStatus(o.supplierStatusCode ?? '') ||
    blockedStatus(dto.supplierStatus)
  )
    return false;
  const cfg = await settings.get('refusalMonitoring');
  if (!cfg.enabled || o.createdAt.getTime() < Date.now() - cfg.windowHours * 3600000) return false;
  const id = o.originalId;
  const crm = await sd.listOrders({ page: 1, limit: 5, filter: { id: { from: id, to: id } } }, { operation: 'cancellation' });
  const found = (crm.data as { id?: unknown; statusId?: unknown }[]).filter(r => String(r.id) === id);
  if (found.length !== 1 || !(await settings.refusalStatusIds()).includes(Number(found[0]?.statusId))) return false;

  let code: string | undefined;
  if (s.apiMonitor) {
    const adapter = getAdapter(s.apiProvider);
    if (!adapter || !s.apiToken || adapter.normalizeId(j.supplierOrderId) !== j.supplierOrderId) return false;
    const r = await adapter.fetchOrders(decrypt(s.apiToken), [j.supplierOrderId]);
    const current = r.orders[0];
    if (
      r.orders.length !== 1 ||
      r.notFound.length ||
      !current?.statusCode ||
      current.id !== j.supplierOrderId ||
      current.statusHints?.isCancel ||
      current.statusHints?.isFinal ||
      blockedStatus(current.statusCode)
    )
      return false;
    code = statusKey(current.statusCode);
  }
  const statuses = await prisma.supplierStatus.findMany({ where: { supplierId: s.id } });
  const row = matchStatus(statuses, dto.supplierStatus, s.apiProvider);
  if (
    !row?.canCancel ||
    row.isCancel ||
    row.isFinal ||
    blockedStatus(row.key) ||
    (code && row.key !== code) ||
    !statuses.some(r => r.isCancel)
  )
    return false;
  const others = await prisma.$queryRaw<{ id: number }[]>`SELECT id FROM orders
    WHERE supplier_id = ${s.id} AND id <> ${j.orderId} AND supplier_order_id IS NOT NULL
      AND lower(regexp_replace(supplier_order_id, '[[:space:]№#]', '', 'g')) = lower(${j.supplierOrderId})
    LIMIT 1`;
  return (
    !others.length &&
    !!(await prisma.supplierTemplate.findFirst({
      where: { id: j.templateId, supplierId: s.id, isActive: true, kind: 'CANCEL' }
    }))
  );
}

// One-shot authorization. No retries after a timeout or an ambiguous browser response.
export async function authorize(orderId: number, dto: Request, auth?: AuthContext) {
  const where = { orderId, token: dto.checkToken, owner: owner(auth), state: 'CLAIMED', createdAt: { gte: cutoff() } };
  const job = await prisma.supplierCancellation.findFirst({ where });
  if (!job) return { allowed: false };
  try {
    if (await permitted(job, dto)) {
      const result = await prisma.supplierCancellation.updateMany({
        where: { ...where, createdAt: { gte: cutoff() }, order: { ...sameOrder(job), statusMonitorDone: false } },
        data: { state: 'AUTHORIZED' }
      });
      return { allowed: result.count === 1 };
    }
  } catch {
    return { allowed: false, reason: 'Не удалось проверить отказ в CRM или статус у поставщика' };
  }
  return { allowed: false, reason: 'Проверьте отказ в CRM, статус, номер заказа и разрешение на отмену' };
}

async function fail(j: SupplierCancellation, message: string) {
  const res = await prisma.supplierCancellation.updateMany({
    where: { orderId: j.orderId, state: { in: active } },
    data: { state: 'MANUAL', token: null }
  });
  if (res.count)
    await tickets.raise({
      orderId: j.orderId,
      source: 'BACKEND',
      severity: 'HIGH',
      dedupeKey: 'cancel:manual:' + j.orderId,
      title: 'Проверьте отмену заказа у поставщика №' + j.supplierOrderId,
      message: message + '. Проверьте заказ и ТТН вручную. Повторного нажатия не будет.'
    });
}

export async function expire() {
  const stale = await prisma.supplierCancellation.findMany({
    where: { state: { in: active }, createdAt: { lt: cutoff() } },
    take: 50
  });
  for (const j of stale) await fail(j, 'Нет подтверждения за 15 минут');
}

export async function report(
  orderId: number,
  dto: { checkToken: string; success: boolean; fields?: { supplierStatus?: string }; error?: string },
  auth?: AuthContext
) {
  const where = { orderId, token: dto.checkToken, owner: owner(auth) };
  const j = await prisma.supplierCancellation.findFirst({ where });
  if (!j) throw HttpError.conflict('Отмена уже закрыта или принадлежит другому исполнителю');
  const rows = await prisma.supplierStatus.findMany({ where: { supplierId: j.supplierId } });
  const supplier = await prisma.supplier.findUnique({ where: { id: j.supplierId }, select: { apiProvider: true } });
  const row = matchStatus(rows, dto.fields?.supplierStatus ?? '', supplier?.apiProvider);
  const confirmed = rows.find(s => s.key === row?.key && s.isCancel && !s.canCancel);
  if (!dto.success || !confirmed || j.state !== 'AUTHORIZED') {
    await fail(j, dto.error || 'Итоговый статус не подтверждает отмену');
    return { applied: [] };
  }
  const done = await prisma.$transaction(async tx => {
    const res = await tx.supplierCancellation.updateMany({
      where: { ...where, state: 'AUTHORIZED', order: sameOrder(j) },
      data: { state: 'DONE', token: null }
    });
    if (!res.count) return false;
    const now = new Date();
    await tx.order.update({
      where: sameOrder(j),
      data: {
        taskStatus: 'CANCELED',
        status: 'CANCELED',
        canceledBy: 'REFUSAL',
        supplierCanceledAt: now,
        statusMonitorDone: true,
        supplierStatusCode: confirmed.key,
        supplierStatus: confirmed.name,
        supplierStatusAt: now,
        lockedAt: null,
        lockedBy: null,
        claimToken: null,
        checkToken: null,
        checkKind: null,
        checkLockedAt: null,
        checkLockedBy: null
      }
    });
    return true;
  });
  if (!done) throw HttpError.conflict('Заказ изменился, проверьте вручную');
  await tickets.raise({
    orderId,
    source: 'BACKEND',
    severity: 'LOW',
    dedupeKey: 'cancel:done:' + orderId,
    title: 'Отмена подтверждена у поставщика №' + j.supplierOrderId,
    message: 'Статус «' + confirmed.name + '». Если создана ТТН, проверьте её отдельно.'
  });
  return { applied: ['canceled'] };
}
