import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { HAS_TEST_DB } from './setup';

const { prisma } = await import('@/lib/prisma');
const orders = await import('@/modules/orders/orders.service');
const { normalizeTtn } = await import('@/modules/orders/ttn-format');
const { ttnSchema, updateOrderSchema } = await import('@/modules/orders/orders.schema');

describe('Формат ТТН (без БД)', () => {
  it('номера проходят и нормализуются, текст - нет', () => {
    expect(normalizeTtn('20450000001234')).toBe('20450000001234');
    expect(normalizeTtn('20 4500 0000 1234')).toBe('20450000001234');
    expect(normalizeTtn('0503\u00a0812345678')).toBe('0503812345678');
    expect(normalizeTtn('rr123456789ua')).toBe('RR123456789UA');
    for (const bad of ['Не готова', 'Неготова', 'Очікує', '-', '', 'MEEST12', '12345']) expect(normalizeTtn(bad)).toBeNull();
  });
  it('схемы HTTP: неверный номер - ошибка, верный - нормализован', () => {
    expect(ttnSchema.safeParse({ deliveryNumber: 'Неготова' }).success).toBe(false);
    expect(ttnSchema.parse({ deliveryNumber: '20 4500 0000 1234' }).deliveryNumber).toBe('20450000001234');
    expect(updateOrderSchema.safeParse({ deliveryNumber: 'Очікує' }).success).toBe(false);
    expect(updateOrderSchema.parse({ deliveryNumber: null }).deliveryNumber).toBeNull();
  });
});

describe.skipIf(!HAS_TEST_DB)('Исправления по аудиту', () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE orders, order_items, customers, supplies, suppliers_templates, tickets, crm_outbox, app_settings RESTART IDENTITY CASCADE'
    );
  });
  afterAll(() => prisma.$disconnect());

  const make = async (data: Record<string, unknown>) => {
    const s = await prisma.supplier.create({ data: { name: 'Opt-Drop', apiProvider: 'opt-drop' } });
    const c = await prisma.customer.create({ data: { first_name: 'x' } });
    return prisma.order.create({
      data: { originalId: String(700 + Math.floor(Math.random() * 1e6)), customerId: c.id, autoOrder: true, supplierId: s.id, ttnMode: 'SUPPLIER_TTN', ...data }
    });
  };
  const apiKey = { type: 'apiKey', apiKeyId: 1, scopes: ['orders:work'] } as never;

  it('heartbeat владельца в WAITING_TTN - ok без продления; чужой токен - 409', async () => {
    const token = randomUUID();
    const o = await make({ taskStatus: 'WAITING_TTN', claimToken: token, placedAt: new Date(), supplierOrderId: '48665367' });
    const r = await orders.heartbeat(o.id, token, { step: 'ТТН → Ждём' });
    expect(r).toMatchObject({ ok: true, lockedUntil: null, taskStatus: 'WAITING_TTN' });
    expect(await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ basStep: 'ТТН → Ждём', lockedAt: null });
    expect(await orders.heartbeat(o.id, token)).toMatchObject({ ok: true });
    await expect(orders.heartbeat(o.id, randomUUID())).rejects.toMatchObject({ status: 409 });
  });

  it('«Неизвестно, оформлен ли заказ»: исполнитель нажал «Оформить» без результата - нет автоповтора, возврат только с подтверждением', async () => {
    const token = randomUUID();
    const o = await make({ taskStatus: 'PROCESSING', claimToken: token, lockedAt: new Date() });
    await orders.reportPlacement(o.id, { success: false, submitted: true, retryable: true, error: 'нет страницы успеха', claimToken: token } as never, apiKey);
    let fresh = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(fresh).toMatchObject({ taskStatus: 'FAILED', placementUncertain: true });
    expect(fresh.errorMessage).toMatch(/^Неизвестно, оформлен ли заказ/);

    await expect(orders.retry(o.id, false, { role: 'OPERATOR' })).rejects.toMatchObject({ status: 409 });
    await orders.retry(o.id, false, { role: 'OPERATOR' }, true);
    fresh = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(fresh).toMatchObject({ taskStatus: 'NEW', placementUncertain: false });
  });

  it('исполнитель пропал посреди оформления (watchdog) - тоже «неизвестно», возврат с подтверждением', async () => {
    const o = await make({ taskStatus: 'PROCESSING', claimToken: randomUUID(), lockedAt: new Date(Date.now() - 24 * 3_600_000) });
    await orders.releaseStaleLocks();
    expect(await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({
      taskStatus: 'FAILED',
      failReason: 'NO_RESPONSE',
      placementUncertain: true
    });
    await expect(orders.update(o.id, { taskStatus: 'NEW' }, { role: 'OPERATOR' })).rejects.toMatchObject({ status: 409 });
    // Обычная ошибка до оформления (без признака) - возврат как раньше
    const p = await make({ taskStatus: 'FAILED', failReason: 'OUT_OF_STOCK' });
    expect((await orders.update(p.id, { taskStatus: 'NEW' }, { role: 'OPERATOR' })).taskStatus).toBe('NEW');
  });

  it('снятие / возврат закрывает выданную проверку: отчёт по ней - 409', async () => {
    const checkToken = randomUUID();
    const o = await make({ taskStatus: 'WAITING_TTN', placedAt: new Date(), supplierOrderId: '1', checkToken, checkKind: 'TTN', checkLockedAt: new Date() });
    await orders.update(o.id, { taskStatus: 'CANCELED' }, { role: 'ADMIN' });
    const checks = await import('@/modules/orders/checks.service');
    await expect(checks.report(o.id, { checkToken, success: true, fields: { ttnNumber: '20450000001234' } } as never)).rejects.toMatchObject({ status: 409 });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).deliveryNumber).toBeNull();
  });

  it('ТТН текстом через setTtn (любой канал) - 400, задание не закрывается', async () => {
    const token = randomUUID();
    const o = await make({ taskStatus: 'WAITING_TTN', claimToken: token, placedAt: new Date(), supplierOrderId: '1' });
    await expect(orders.setTtn(o.id, { deliveryNumber: 'Неготова', claimToken: token } as never, apiKey)).rejects.toMatchObject({ status: 400 });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).taskStatus).toBe('WAITING_TTN');
    expect(await prisma.crmOutbox.count({ where: { orderId: o.id } })).toBe(0);
  });

  it('номер у поставщика уже в другой заявке - тикет HIGH при оформлении', async () => {
    const first = await make({ taskStatus: 'COMPLETED', supplierOrderId: '12345678', placedAt: new Date() });
    const token = randomUUID();
    const c = await prisma.customer.create({ data: { first_name: 'y' } });
    const o = await prisma.order.create({
      data: { originalId: '9911', customerId: c.id, autoOrder: true, supplierId: first.supplierId, ttnMode: 'SUPPLIER_TTN', taskStatus: 'PROCESSING', claimToken: token, lockedAt: new Date() }
    });
    await orders.reportPlacement(o.id, { success: true, supplierOrderId: '№ 12345678', claimToken: token, retryable: false, submitted: false } as never, apiKey);
    const t = await prisma.ticket.findFirst({ where: { dedupeKey: `supplier:${first.supplierId}:dup-order:12345678` } });
    expect(t).toMatchObject({ severity: 'HIGH', orderId: o.id });
  });
});
