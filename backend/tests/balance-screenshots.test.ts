import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAS_TEST_DB } from './setup';

// S3 в тестах нет: удаление объекта - заглушка, считаем вызовы
const deleted: string[] = [];
vi.mock('@/lib/s3', async orig => ({
  ...(await orig<typeof import('@/lib/s3')>()),
  isS3Configured: () => true,
  deleteObject: async (key: string) => {
    deleted.push(key);
  }
}));

const { prisma } = await import('@/lib/prisma');
const orders = await import('@/modules/orders/orders.service');
const suppliers = await import('@/modules/suppliers/suppliers.service');
const settings = await import('@/modules/settings/settings.service');
const rotation = await import('@/modules/files/screenshot-rotation.service');
const { parseAmount, moneyFrom } = await import('@/modules/orders/bas-report');

describe('Суммы с сайта поставщика', () => {
  it('разбирает разные форматы', () => {
    expect(parseAmount('1 250,50 грн')).toBe(1250.5);
    expect(parseAmount('1.250,50')).toBe(1250.5);
    expect(parseAmount('1,250.50 ₴')).toBe(1250.5);
    expect(parseAmount('-250.00')).toBe(-250);
    expect(parseAmount('Баланс: 12 000 грн.')).toBe(12000);
    expect(parseAmount(99.999)).toBe(100);
    expect(parseAmount('нет')).toBeNull();
    expect(parseAmount(null)).toBeNull();
  });
  it('поля отчёта важнее переменных; списание - по модулю', () => {
    expect(moneyFrom({ vars: { charged: '-1 200,00', balance: '3 800' } })).toEqual({ charged: 1200, balance: 3800 });
    expect(moneyFrom({ charged: 50, vars: { charged: 10 } })).toEqual({ charged: 50, balance: null });
  });
});

describe.skipIf(!HAS_TEST_DB)('Баланс поставщика и скриншоты задания', () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE orders, order_items, customers, supplies, tickets, files, app_settings RESTART IDENTITY CASCADE'
    );
    settings.invalidateCache();
    deleted.length = 0;
  });
  afterAll(() => prisma.$disconnect());

  async function setup(trackBalance = true) {
    const supplier = await prisma.supplier.create({ data: { name: 'Фортуна', code: 'F1', trackBalance, paymentMode: 'BALANCE', ...(trackBalance && { balance: 5000, balanceAt: new Date() }) } });
    const customer = await prisma.customer.create({ data: { first_name: 'x' } });
    const order = await prisma.order.create({
      data: { originalId: '777', items: { create: { quantity: 1, price: 1500, purchasePrice: 1250.5, purchaseCheckedAt: new Date(), product: {create: {name:'test',price:1500}} } }, customerId: customer.id, supplierId: supplier.id, ttnMode: 'SUPPLIER_TTN', autoOrder: true }
    });
    const claimed = await orders.claimNext({}, undefined);
    const token = (claimed as unknown as { claimToken: string }).claimToken;
    return { supplier, order, token };
  }

  const file = (key: string, data: Record<string, unknown> = {}) =>
    prisma.storedFile.create({
      data: { key, bucket: 'b', kind: 'SCREENSHOT', originalName: 'a.png', mimeType: 'image/png', size: 1000, sha256: 'x', ...data }
    });

  it('списание и баланс: из heartbeat и отчёта о размещении; баланс поставщика - только с включённым учётом', async () => {
    const { supplier, order, token } = await setup();
    await orders.heartbeat(order.id, token, { vars: { balance: '5 000 грн' } });
    expect(Number((await prisma.supplier.findUniqueOrThrow({ where: { id: supplier.id } })).balance)).toBe(5000);
    await orders.reportPlacement(
      order.id,
      { success: true, claimToken: token, supplierOrderId: 'S-1', retryable: false, charged: '1 250,50', balance: '3 749,50' },
      undefined
    );
    const o = await orders.getById(order.id);
    expect(Number(o.supplierCharged)).toBe(1250.5);
    expect(Number(o.supplierBalance)).toBe(3749.5);
    const s = await prisma.supplier.findUniqueOrThrow({ where: { id: supplier.id } });
    expect(Number(s.balance)).toBe(3749.5);
    expect(s.balanceAt).toBeInstanceOf(Date);
    const listed = (await suppliers.list({})).find(x => x.id === supplier.id);
    expect(listed?.charged30d).toMatchObject({ orders: 1 });
    expect(Number(listed?.charged30d?.amount)).toBe(1250.5);
    // Вручную / BAS вне задания
    expect(Number((await suppliers.setBalance(supplier.id, '10000')).balance)).toBe(10000);
  });

  it('учёт выключен: списание в задании пишется, баланс поставщика не трогается, ручной ввод - 409', async () => {
    const { supplier, order, token } = await setup(false);
    await orders.reportPlacement(order.id, { success: true, claimToken: token, supplierOrderId: 'S-2', retryable: false, vars: { charged: 300, balance: 700 } }, undefined);
    expect(Number((await orders.getById(order.id)).supplierCharged)).toBe(300);
    expect((await prisma.supplier.findUniqueOrThrow({ where: { id: supplier.id } })).balance).toBeNull();
    await expect(suppliers.setBalance(supplier.id, 10)).rejects.toMatchObject({ status: 409 });
  });

  it('скриншоты: счётчик в задании, скриншот ошибки привязывается к заданию', async () => {
    const { order, token } = await setup();
    await file('s/1.png', { orderId: order.id, phase: 'BEFORE', stepName: 'Корзина → Сверка' });
    await file('s/2.png', { orderId: order.id, phase: 'AFTER' });
    await file('s/err.png');
    expect((await orders.getById(order.id)).screenshotCount).toBe(2);
    await orders.reportPlacement(order.id, { success: false, claimToken: token, error: 'нет кнопки', reason: 'SITE_CHANGED', retryable: false, screenshotKey: 's/err.png' }, undefined);
    expect((await orders.getById(order.id)).screenshotCount).toBe(3);
    const shots = await orders.screenshots(order.id);
    expect(shots.map(s => s.phase)).toEqual(['BEFORE', 'AFTER', 'ERROR']);
    expect(shots[0]?.step).toBe('Корзина → Сверка');
  });

  it('ротация: по статусу и возрасту, кроме скриншотов тикетов и (по желанию) ошибок; выключена - ничего', async () => {
    const { order } = await setup();
    await prisma.order.update({ where: { id: order.id }, data: { taskStatus: 'COMPLETED' } });
    const old = new Date(Date.now() - 10 * 86_400_000);
    await file('old/1.png', { orderId: order.id, createdAt: old, phase: 'AFTER' });
    await file('old/err.png', { orderId: order.id, createdAt: old, phase: 'ERROR' });
    await file('old/ticket.png', { orderId: order.id, createdAt: old });
    await file('new/1.png', { orderId: order.id });
    await file('orphan/old.png', { createdAt: new Date(Date.now() - 40 * 86_400_000) });
    const t = await prisma.ticket.create({ data: { title: 't', massage: 'm', source: 'BAS', severity: 'LOW' } });
    await prisma.ticketScreenshot.create({ data: { originalName: 'a', name: 'a', url: '', storageKey: 'old/ticket.png', ticketId: t.id } });

    expect(await rotation.run()).toMatchObject({ deleted: 0, skipped: 'disabled' });
    await settings.update('screenshotRotation', { enabled: true, keepErrorShots: true });
    expect(await rotation.preview()).toMatchObject({ total: { count: 5 }, toDelete: { count: 2 }, keptForTickets: 1 });
    expect(await rotation.run()).toMatchObject({ deleted: 2 });
    expect(deleted.sort()).toEqual(['old/1.png', 'orphan/old.png']);
    const left = (await prisma.storedFile.findMany({ orderBy: { key: 'asc' } })).map(f => f.key);
    expect(left).toEqual(['new/1.png', 'old/err.png', 'old/ticket.png']);
    // Без «хранить ошибки» удалится и скриншот ошибки; задание в другом статусе - не трогаем
    await settings.update('screenshotRotation', { keepErrorShots: false, rules: [{ statuses: ['FAILED'], afterDays: 1 }] });
    expect((await rotation.preview()).toDelete.count).toBe(0);
    await settings.update('screenshotRotation', { rules: [{ statuses: ['COMPLETED'], afterDays: 5 }] });
    expect(await rotation.run()).toMatchObject({ deleted: 1 });
  });
});
