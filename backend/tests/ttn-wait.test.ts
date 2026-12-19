import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { HAS_TEST_DB } from './setup';

const { prisma } = await import('@/lib/prisma');
const { encrypt } = await import('@/lib/crypto');
const orders = await import('@/modules/orders/orders.service');

describe('Текст срока ожидания ТТН (без БД)', () => {
  it('минуты, часы, часы и минуты', () => {
    const t = new Date('2026-12-18T10:00:00Z');
    expect(orders.waitText(t, new Date(t.getTime() + 30 * 60_000))).toBe('30 мин');
    expect(orders.waitText(t, new Date(t.getTime() + 72 * 3_600_000))).toBe('72 ч');
    expect(orders.waitText(t, new Date(t.getTime() + 90 * 60_000))).toBe('1 ч 30 мин');
  });
});

describe.skipIf(!HAS_TEST_DB)('Снова ждать ТТН', () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE orders, order_items, customers, supplies, suppliers_templates, tickets, crm_outbox, app_settings RESTART IDENTITY CASCADE'
    );
  });
  afterAll(() => prisma.$disconnect());

  const expiredOrder = async (supplierExtra: Record<string, unknown> = {}) => {
    const s = await prisma.supplier.create({ data: { name: 'Opt-Drop', ttnWaitHours: 48, ...supplierExtra } });
    const c = await prisma.customer.create({ data: { first_name: 'x' } });
    const placedAt = new Date(Date.now() - 2 * 3_600_000);
    return prisma.order.create({
      data: {
        originalId: '501',
        customerId: c.id,
        autoOrder: true,
        supplierId: s.id,
        ttnMode: 'SUPPLIER_TTN',
        taskStatus: 'WAITING_TTN',
        supplierOrderId: '48665367',
        placedAt,
        ttnDeadline: new Date(placedAt.getTime() + 90 * 60_000)
      }
    });
  };

  it('истёк срок: ошибка с реальным сроком; «Снова ждать» - WAITING_TTN, срок поставщика, проверка сразу, тикет закрыт, CRM «оформлен»', async () => {
    const o = await expiredOrder({ apiProvider: 'opt-drop', apiToken: encrypt('t'), apiMonitor: true });
    expect(await orders.failTtnTimeouts()).toBe(1);
    let fresh = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(fresh).toMatchObject({ taskStatus: 'FAILED', failReason: 'TTN_TIMEOUT', errorMessage: 'ТТН от поставщика не получена за 1 ч 30 мин' });
    expect(await prisma.ticket.count({ where: { dedupeKey: `order:${o.id}:ttn-timeout`, status: 'OPEN' } })).toBe(1);

    const before = Date.now();
    await orders.resumeTtnWait(o.id);
    fresh = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(fresh).toMatchObject({ taskStatus: 'WAITING_TTN', failReason: null, errorMessage: null, supplierOrderId: '48665367' });
    // API включён - ждём ttnWaitHours поставщика (48 ч)
    expect(fresh.ttnDeadline!.getTime() - fresh.ttnWaitFrom!.getTime()).toBe(48 * 3_600_000);
    expect(fresh.nextTtnCheckAt!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(fresh.ttnWaitFrom!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(await prisma.ticket.count({ where: { dedupeKey: `order:${o.id}:ttn-timeout`, status: 'OPEN' } })).toBe(0);

    // Повторно истёк - в тексте срок от «Снова ждать», а не от оформления
    await prisma.order.update({ where: { id: o.id }, data: { ttnDeadline: new Date(Date.now() - 1000), ttnWaitFrom: new Date(Date.now() - 1000 - 3 * 3_600_000) } });
    await orders.failTtnTimeouts();
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).errorMessage).toBe('ТТН от поставщика не получена за 3 ч');
  });

  it('свой срок в часах; без шаблона и API по умолчанию - TTN_TIMEOUT_MIN', async () => {
    const o = await expiredOrder();
    await orders.failTtnTimeouts();
    await orders.resumeTtnWait(o.id, 5);
    let fresh = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(fresh.ttnDeadline!.getTime() - fresh.ttnWaitFrom!.getTime()).toBe(5 * 3_600_000);
    await prisma.order.update({ where: { id: o.id }, data: { ttnDeadline: new Date(Date.now() - 1000) } });
    await orders.failTtnTimeouts();
    await orders.resumeTtnWait(o.id);
    fresh = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    const { env } = await import('@/config/env');
    expect(fresh.ttnDeadline!.getTime() - fresh.ttnWaitFrom!.getTime()).toBe(env.TTN_TIMEOUT_MIN * 60_000);
  });

  it('только для ошибки «ТТН не пришла вовремя»', async () => {
    const o = await expiredOrder();
    await expect(orders.resumeTtnWait(o.id)).rejects.toThrow(/только у задания/);
    await prisma.order.update({ where: { id: o.id }, data: { taskStatus: 'FAILED', failReason: 'NO_RESPONSE' } });
    await expect(orders.resumeTtnWait(o.id)).rejects.toThrow(/только у задания/);
  });
});
