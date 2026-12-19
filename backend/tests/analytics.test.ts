import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAS_TEST_DB } from './setup';

// База товаров включена: проверяем пометку «нет нигде» (env читается при импорте модулей)
Object.assign(process.env, {
  PRODUCT_LOOKUP_URL: 'https://base.test/index.php?route=extension/module/product_lookup_api',
  PRODUCT_LOOKUP_TOKEN: 'test-token-123'
});

const { prisma } = await import('@/lib/prisma');
const { encryptOpt, blindIndex } = await import('@/lib/crypto');
const stock = await import('@/modules/product-lookup/stock-check.service');
const orders = await import('@/modules/orders/orders.service');
const calls = await import('@/modules/calls/call-list.service');
const analytics = await import('@/modules/analytics/analytics.service');
const outcomes = await import('@/modules/crm/outcome-tracker.service');
const settings = await import('@/modules/settings/settings.service');

/** База товаров: артикул -> [наш склад, у поставщика] */
let base: Record<string, [number, number]> = {};

function mockBase() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init!.body)) as { q: string[] };
      const results = body.q.map(q => ({
        query: q,
        found: q in base,
        products:
          q in base
            ? [{ product_id: 1, sku: q, model: q, status: true, name: { 'ru-ru': q }, own_stock_qty: base[q]![0], quantity: String(base[q]![1]) }]
            : []
      }));
      return new Response(JSON.stringify({ success: true, results }), { status: 200 });
    })
  );
}

describe.skipIf(!HAS_TEST_DB)('Обзвон и аналитика', () => {
  beforeEach(async () => {
    base = {};
    mockBase();
    await prisma.$executeRawUnsafe(
      'TRUNCATE orders, order_items, products, customers, supplies, suppliers_templates, tickets, crm_outbox, app_settings RESTART IDENTITY CASCADE'
    );
    settings.invalidateCache();
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(() => prisma.$disconnect());

  let seq = 0;
  async function makeOrder(sku: string, opts: { createdAt?: Date; supplier?: string; amount?: number } = {}) {
    const name = opts.supplier ?? 'Фортуна';
    const supplier =
      (await prisma.supplier.findFirst({ where: { name } })) ??
      (await prisma.supplier.create({ data: { name, crmId: 500 + ++seq, ttnMode: 'SUPPLIER_TTN' } }));
    const crmId = String(7000 + ++seq);
    const customer = await prisma.customer.create({
      data: { first_name: encryptOpt('Іван')!, last_name: encryptOpt('Петренко'), phone: encryptOpt('380501112233'), phoneHash: blindIndex(`c-${crmId}`) }
    });
    const order = await prisma.order.create({
      data: {
        originalId: crmId,
        customerId: customer.id,
        supplierId: supplier.id,
        ttnMode: 'SUPPLIER_TTN',
        autoOrder: true,
        recipientName: encryptOpt('Петренко Іван'),
        recipientPhone: encryptOpt('380671234567'),
        recipientPhoneHash: blindIndex('380671234567'),
        paymentAmount: opts.amount ?? 1000,
        ...(opts.createdAt && { createdAt: opts.createdAt })
      }
    });
    const p = await prisma.product.create({ data: { name: `Намет ${sku}`, article: sku, price: 100 } });
    await prisma.orderItem.create({ data: { orderId: order.id, productId: p.id, quantity: 1, price: 1000, sku, name: `Намет ${sku}` } });
    return order;
  }

  it('по базе нет ни у нас, ни у поставщика: задание уходит BAS, но заказ в обзвоне; есть у нас - ждёт решения', async () => {
    base = { 'NONE-1': [0, 0], 'OWN-1': [3, 0], 'SUP-1': [0, 100] };
    const none = await makeOrder('NONE-1');
    const own = await makeOrder('OWN-1');
    const sup = await makeOrder('SUP-1');
    await stock.runDue();

    expect(await orders.getById(none.id)).toMatchObject({ taskStatus: 'NEW', callReason: 'NO_STOCK', callStatus: 'TO_CALL' });
    // У поставщика уже нет, но есть у нас - ждём решения оператора (как и раньше), звонить не нужно
    expect(await orders.getById(own.id)).toMatchObject({ taskStatus: 'AWAITING_DECISION', callStatus: null });
    expect(await orders.getById(sup.id)).toMatchObject({ taskStatus: 'NEW', callStatus: null });
    expect((await orders.getById(sup.id)).items[0]).toMatchObject({ ownStockQty: 0, supplierStockQty: 100 });
  });

  it('BAS сообщил «нет товара» - обзвон; оформили у поставщика после пометки «нет по базе» - закрывается само', async () => {
    const a = await makeOrder('A-1');
    await prisma.order.update({ where: { id: a.id }, data: { taskStatus: 'PROCESSING' } });
    await orders.reportUnavailable(a.id, { items: [{ sku: 'A-1', reason: 'OUT_OF_STOCK' }] } as never, undefined);
    expect(await orders.getById(a.id)).toMatchObject({ taskStatus: 'FAILED', callReason: 'OUT_OF_STOCK', callStatus: 'TO_CALL' });

    base = { 'B-1': [0, 0] };
    const b = await makeOrder('B-1');
    await stock.runDue();
    await prisma.order.update({ where: { id: b.id }, data: { taskStatus: 'PROCESSING' } });
    await orders.reportPlacement(b.id, { success: true, supplierOrderId: 'S-1' } as never, undefined);
    expect(await orders.getById(b.id)).toMatchObject({ callStatus: 'DONE', callNote: 'Заказ оформлен у поставщика', callUpdatedBy: 'system' });
  });

  it('оператор ведёт статус звонка; любой заказ можно отметить вручную и убрать из обзвона', async () => {
    const o = await makeOrder('M-1');
    await calls.setCall(o.id, { callStatus: 'TO_CALL', callNote: 'спросить про цвет' }, { username: 'oper' });
    expect(await orders.getById(o.id)).toMatchObject({ callReason: 'MANUAL', callStatus: 'TO_CALL', callUpdatedBy: 'user:oper' });
    await calls.setCall(o.id, { callStatus: 'WAIT' }, { username: 'oper' });
    expect(await orders.getById(o.id)).toMatchObject({ callStatus: 'WAIT', callNote: 'спросить про цвет' });
    // Повторная пометка сервисом не сбрасывает «подождёт»
    await calls.markForCall(prisma, o.id, 'OUT_OF_STOCK');
    expect(await orders.getById(o.id)).toMatchObject({ callStatus: 'WAIT', callReason: 'OUT_OF_STOCK' });
    await calls.setCall(o.id, { callStatus: null }, { username: 'oper' });
    expect(await orders.getById(o.id)).toMatchObject({ callStatus: null, callReason: null });
  });

  it('сводка за период: по дням в часовом поясе, по поставщикам, чего нет чаще всего, обзвон', async () => {
    // 2026-12-14 23:30 по Киеву = 21:30 UTC - это ещё 14-е
    const late = await makeOrder('X-1', { createdAt: new Date('2026-12-14T21:30:00Z'), amount: 500 });
    const next = await makeOrder('X-1', { createdAt: new Date('2026-12-15T08:00:00Z'), supplier: 'Опт-Дроп', amount: 700 });
    await makeOrder('Y-1', { createdAt: new Date('2026-12-15T09:00:00Z') });
    await makeOrder('Z-1', { createdAt: new Date('2026-12-20T09:00:00Z') }); // вне периода
    for (const o of [late, next]) {
      await prisma.order.update({ where: { id: o.id }, data: { taskStatus: 'PROCESSING' } });
      await orders.reportUnavailable(o.id, { items: [{ sku: 'X-1', reason: 'OUT_OF_STOCK' }] } as never, undefined);
    }
    await prisma.order.update({ where: { id: next.id }, data: { callMarkedAt: new Date('2026-12-15T08:10:00Z') } });
    await prisma.order.update({ where: { id: late.id }, data: { callMarkedAt: new Date('2026-12-14T21:40:00Z') } });
    await calls.setCall(late.id, { callStatus: 'INFORMED' }, { username: 'oper' });

    const s = await analytics.summary({ from: '2026-12-13T22:00:00Z', to: '2026-12-15T22:00:00Z', tz: 'Europe/Kyiv' });
    expect(s.totals).toMatchObject({ received: 3, noStock: 2, failed: 2, amountNoStock: 1200 });
    expect(s.byDay).toEqual([
      { day: '2026-12-14', received: 1, shipped: 0, noStock: 1, failedOther: 0 },
      { day: '2026-12-15', received: 2, shipped: 0, noStock: 1, failedOther: 0 }
    ]);
    expect(s.bySupplier.map(r => [r.name, r.received, r.noStock])).toEqual([
      ['Фортуна', 2, 1],
      ['Опт-Дроп', 1, 1]
    ]);
    expect(s.topMissing[0]).toMatchObject({ sku: 'X-1', orders: 2 });
    expect(s.calls.byStatus).toMatchObject({ TO_CALL: 1, INFORMED: 1 });
    expect(s.calls.openTotal).toBe(1);

    // Фильтр по поставщику
    const sup = await prisma.supplier.findFirst({ where: { name: 'Опт-Дроп' } });
    const s2 = await analytics.summary({ from: '2026-12-13T22:00:00Z', to: '2026-12-15T22:00:00Z', tz: 'Europe/Kyiv', supplierId: sup!.id });
    expect(s2.totals.received).toBe(1);

    // Список обзвона: телефон и ФИО расшифрованы, сначала «позвонить»
    const list = await analytics.callList({ from: '2026-12-13T22:00:00Z', to: '2026-12-15T22:00:00Z', page: 1, pageSize: 50 });
    expect(list.total).toBe(2);
    expect(list.items[0]).toMatchObject({ callStatus: 'TO_CALL', phone: '380671234567', buyerName: 'Петренко Іван' });
    expect(list.items[0]!.items[0]).toMatchObject({ missing: true, sku: 'X-1' });
    const onlyOpen = await analytics.callList({ from: '', to: '', allTime: true, callStatus: ['TO_CALL', 'NO_ANSWER'], page: 1, pageSize: 50 });
    expect(onlyOpen.items.map(i => i.id)).toEqual([next.id]);

    const csv = await analytics.callListCsv({ from: '', to: '', allTime: true });
    expect(csv.startsWith('﻿Заказ CRM;')).toBe(true);
    expect(csv).toContain('380671234567');
    expect(csv).toContain('Нет у поставщика');
  });

  it('часовой пояс: Postgres не знает «Europe/Kiev» - берём «Europe/Kyiv»; не знает ни одного - сдвиг от UTC', async () => {
    const at = new Date('2026-12-15T10:00:00Z');
    const onlyKyiv = async (n: string) => n === 'Europe/Kyiv';
    expect(await analytics.planTz('Europe/Kiev', at, onlyKyiv)).toMatchObject({ pgTz: 'Europe/Kyiv' });
    const onlyKiev = async (n: string) => n === 'Europe/Kiev';
    expect(await analytics.planTz('Europe/Kyiv', at, onlyKiev)).toMatchObject({ pgTz: 'Europe/Kiev' });
    expect(await analytics.planTz('Europe/Kiev', at, async () => false)).toEqual({ tz: 'Europe/Kiev', pgTz: null, offsetMin: 120 });
    expect(analytics.offsetMinutes('Europe/Kyiv', new Date('2026-07-01T10:00:00Z'))).toBe(180);
    // Сводка работает с любым из имён
    const r = await analytics.summary({ from: '2026-12-13T22:00:00Z', to: '2026-12-15T22:00:00Z', tz: 'Europe/Kiev' });
    expect(r.byDay.map(d => d.day)).toEqual(['2026-12-14', '2026-12-15']);
  });

  it('исход по статусу CRM: «забрал» / «возврат» из справочника; воронка в сводке', async () => {
    await settings.update('crmStatuses', {
      items: [
        { name: 'Відмова', id: 31, roles: ['REFUSAL'] },
        { name: 'Виконано', id: 21, roles: ['DELIVERED'] },
        { name: 'Повернення', id: 22, roles: ['RETURNED'] }
      ]
    });
    await expect(settings.update('crmStatuses', { items: [{ name: 'X', id: 5, roles: ['DELIVERED', 'RETURNED'] }] })).rejects.toMatchObject({
      status: 400
    });
    const at = new Date('2026-12-15T08:00:00Z');
    const a = await makeOrder('S-1', { createdAt: at, amount: 1500 });
    const b = await makeOrder('S-2', { createdAt: at });
    const c = await makeOrder('S-3', { createdAt: at });
    for (const o of [a, b, c]) {
      await prisma.order.update({ where: { id: o.id }, data: { taskStatus: 'COMPLETED', placedAt: at, deliveryNumber: `2045${o.id}` } });
    }
    expect(await outcomes.applyOutcome(a.id, 21)).toBe(true);
    expect(await outcomes.applyOutcome(a.id, 21)).toBe(false); // повтор не пишет заново
    expect(await outcomes.applyOutcome(b.id, 22)).toBe(true);
    expect(await outcomes.applyOutcome(c.id, 31)).toBe(false); // отказ - не исход доставки
    expect(await orders.getById(a.id)).toMatchObject({ outcome: 'DELIVERED', status: 'DELIVERED' });

    const s = await analytics.summary({ from: '2026-12-14T22:00:00Z', to: '2026-12-15T22:00:00Z', tz: 'Europe/Kyiv' });
    expect(s.totals).toMatchObject({ received: 3, placed: 3, sent: 3, inTransit: 1, delivered: 1, returned: 1, amountDelivered: 1500 });
    expect(s.bySupplier[0]).toMatchObject({ sent: 3, delivered: 1, returned: 1 });
    expect(s.outcomeTracking).toMatchObject({ deliveredConfigured: true, returnedConfigured: true });
  });

  it('неверный период или часовой пояс - 400', async () => {
    await expect(analytics.summary({ from: '2026-12-15T00:00:00Z', to: '2026-12-14T00:00:00Z' })).rejects.toMatchObject({ status: 400 });
    await expect(analytics.summary({ from: '2026-12-14T00:00:00Z', to: '2026-12-15T00:00:00Z', tz: 'Mars/Olympus' })).rejects.toMatchObject({
      status: 400
    });
  });
});
