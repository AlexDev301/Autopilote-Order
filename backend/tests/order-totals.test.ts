import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { HAS_TEST_DB } from './setup';
const { prisma } = await import('@/lib/prisma');
const { blindIndex } = await import('@/lib/crypto');
const { list } = await import('@/modules/orders/orders.service');
const { listOrdersQuerySchema } = await import('@/modules/orders/orders.schema');
import type { Prisma } from '@/generated/prisma/client';

const read = (query: Record<string, string> = {}) => list(listOrdersQuerySchema.parse({ includeTotals: 'true', ...query }));
let seq = 0;
async function add(prices: (string | null)[], data: Partial<Prisma.OrderUncheckedCreateInput> = {}) {
  return prisma.order.create({
    data: {
      customerId: 1,
      supplierId: 1,
      originalId: String(++seq),
      paymentAmount: 200,
      autoOrder: true,
      ttnMode: 'SUPPLIER_TTN',
      ...data,
      items: { create: prices.map(purchasePrice => ({ quantity: 2, price: 100, purchasePrice, productId: 1 })) }
    }
  });
}
describe.skipIf(!HAS_TEST_DB)('Итоги заданий', () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE supplies, orders, customers, products, payment_methods, delivery_methods RESTART IDENTITY CASCADE'
    );
    await prisma.customer.create({ data: { first_name: 'QA' } });
    await prisma.product.create({ data: { name: 'SKU', price: 100 } });
    await prisma.supplier.create({ data: { name: 'Opt', paymentMode: 'BALANCE' } });
  });
  afterAll(() => prisma.$disconnect());
  it('ожидание пополнения совпадает с меткой в карточке и работает с другими фильтрами', async () => {
    const id = 1;
    await prisma.supplier.update({ where: { id }, data: { trackBalance: true, balance: 80, balanceAt: new Date() } });
    const low = await add(['45']);
    await add(['40']);
    await add([null]);
    await add(['50'], { autoOrder: false });
    await add(['60'], { retryAt: new Date(Date.now() + 300_000) });
    const failed = await add(['70'], { taskStatus: 'FAILED' });
    await prisma.orderItem.updateMany({ data: { purchaseCheckedAt: new Date() } });
    const q = { taskStatus: 'WAITING_TOP_UP' };
    const filtered = await read(q);
    expect(filtered.items).toMatchObject([{ id: low.id, taskStatus: 'NEW', balanceWait: 'Ожидание пополнения' }]);
    expect(filtered.total).toBe(1);
    expect(Number(filtered.totals?.payable)).toBe(90);
    expect((await read({ ...q, includeTotals: 'false' })).items.map(o => o.id)).toEqual([low.id]);
    expect((await read({ ...q, supplierId: '2' })).total).toBe(0);
    expect((await read({ taskStatus: 'FAILED,WAITING_TOP_UP' })).items.map(o => o.id)).toEqual([failed.id, low.id]);
    expect((await read({ taskStatus: 'NEW,WAITING_TOP_UP' })).total).toBe(5);
    await prisma.supplier.update({ where: { id }, data: { balanceAt: null } });
    expect((await read(q)).total).toBe(0);
    await prisma.supplier.update({ where: { id }, data: { balance: 90, balanceAt: new Date() } });
    expect((await read(q)).total).toBe(0);
  });

  it('фильтры объединяются, итоги не зависят от страницы и количества позиций', async () => {
    for (const id of [1, 2, 3]) {
      await prisma.paymentMethod.create({ data: { name: 'Pay', crmId: 10 + id } });
      await prisma.deliveryMethod.create({ data: { name: 'Ship', crmId: 20 + id } });
    }
    const base = { deliveryMethodId: 1, paymentMethodId: 1, createdAt: new Date('2026-12-25T18:00:00Z') };
    const a = await add(['50.001', '20.001'], {
      ...base,
      recipientPhoneHash: blindIndex('380501234567'),
      deliveryNumber: 'TTN-1'
    });
    const b = await add(['25'], { ...base, paymentMethodId: 2, taskStatus: 'FAILED', supplierCharged: 20 });
    await add(['10'], { ...base, deliveryMethodId: 2 });
    await add(['10'], { ...base, paymentMethodId: 3 });
    await add(['10'], { ...base, taskStatus: 'CANCELED' });
    const q = {
      deliveryMethodIds: '1,3',
      paymentMethodIds: '1,2',
      taskStatus: 'new,failed',
      supplierId: '1',
      autoOrder: 'true',
      createdFrom: '2026-12-25T20:00:00+02:00',
      createdTo: '2026-12-25T18:00:00Z',
      limit: '1'
    };
    const first = await read(q);
    expect(first.items.map(r => r.id)).toEqual([b.id]);
    expect(first.total).toBe(2);
    const t = first.totals!;
    expect([t.sales, t.purchase, t.profit, t.payable].map(Number)).toEqual([400, 190.01, 209.99, 170.01]);
    const second = await read({ ...q, page: '2' });
    expect(second.totals).toEqual(t);
    expect(second.items[0]?.id).toBe(a.id);
    expect((await read({ ...q, page: '3' })).totals).toEqual(t);
    for (const search of ['0501234567', 'TN-1', a.originalId]) expect((await read({ ...q, search })).total).toBe(1);
    expect((await read({ ...q, search: '%' })).total).toBe(0);
    expect((await read({ ...q, includeTotals: 'false' })).totals).toBeUndefined();
  });
  it('неизвестные цены не становятся нулём, прибыль может быть отрицательной', async () => {
    await add(['20', null]);
    await add([]);
    const invalid = (await read()).totals!;
    expect(invalid).toMatchObject({
      purchase: null,
      profit: null,
      payable: null,
      missingPurchase: 2,
      missingProfit: 2,
      missingPayment: 2
    });
    await add(['120']);
    await add(['30'], { paymentAmount: null });
    const t = (await read()).totals!;
    expect([t.sales, t.purchase, t.profit, t.payable].map(Number)).toEqual([600, 300, -40, 300]);
    expect(t).toMatchObject({ missingSales: 1, missingPurchase: 2, missingProfit: 3 });
    const empty = await read({ supplierId: '99' });
    expect(empty.total).toBe(0);
    expect(empty.totals).toMatchObject({ profit: '0', purchase: '0', sales: '0', payable: '0', unconfirmed: '0' });
  });
  it('отделяет неподтверждённые оплаты, не компенсирует долг переплатой по другому заказу', async () => {
    await add(['50'], { taskStatus: 'WAITING_TTN', placedAt: new Date() });
    await add(['25'], { taskStatus: 'COMPLETED', supplierOrderId: 'XX' });
    await add(['20'], { placementUncertain: true });
    await add(['50'], { supplierCharged: 120 });
    await add(['50'], { supplierCharged: 40 });
    await add(['50'], { taskStatus: 'CANCELED' });
    await add(['50'], { refusedAt: new Date() });
    await add(['50'], { supplierCanceledAt: new Date() });
    await add(['50'], { outcome: 'RETURNED' });
    await add(['50'], { taskStatus: 'OWN_STOCK' });
    const t = (await read()).totals!;
    expect(t.unconfirmedCount).toBe(3);
    expect([t.sales, t.purchase, t.profit, t.payable, t.unconfirmed].map(Number)).toEqual([2000, 890, 1110, 60, 190]);
  });
  it('учитывает способ расчёта с поставщиком и исключение наложки', async () => {
    await prisma.paymentMethod.create({ data: { name: 'Наложка', crmId: 40 } });
    await prisma.supplier.update({ where: { id: 1 }, data: { codBalanceRequired: false, codPaymentCrmIds: [40] } });
    await prisma.supplier.create({ data: { name: 'B', paymentMode: 'NONE' } });
    await prisma.supplier.create({ data: { name: 'C', paymentMode: 'REQUISITES' } });
    await add(['45'], { paymentMethodId: 1 });
    await add(['45'], { supplierId: 2 });
    await add(['45'], { supplierId: 3 });
    await add(['45'], { supplierId: null });
    const t = (await read()).totals!;
    expect([Number(t.payable), t.missingPayment, Number(t.purchase)]).toEqual([90, 1, 360]);
  });
});
