import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAS_TEST_DB } from './setup';

// База товаров включена только в этом файле (env читается при импорте модулей - поэтому до импорта)
Object.assign(process.env, {
  PRODUCT_LOOKUP_URL: 'https://base.test/index.php?route=extension/module/product_lookup_api',
  PRODUCT_LOOKUP_TOKEN: 'test-token-123',
  PRODUCT_LOOKUP_BATCH: '2',
  PRODUCT_LOOKUP_ALERT_AFTER: '2'
});

const { prisma } = await import('@/lib/prisma');
const client = await import('@/modules/product-lookup/product-lookup.client');
const stock = await import('@/modules/product-lookup/stock-check.service');
const orders = await import('@/modules/orders/orders.service');
const { computeCrmTaskStatus } = await import('@/modules/crm/crm-task-status');
const suppliersSvc = await import('@/modules/suppliers/suppliers.service');

type P = Record<string, unknown>;
const product = (id: number, sku: string, model: string, own: number | string | null, extra: P = {}): P => ({
  product_id: id,
  sku,
  model,
  status: true,
  name: { 'uk-ua': `Товар ${sku}`, 'ru-ru': `Товар ${sku}` },
  price: 1000,
  special: 900,
  dropprice: 750,
  // Поставщик товара в базе (сопоставлен с «Фортуна» - lookupSupplierId 1)
  supplier_id: 1,
  ...(own !== null && { own_stock_qty: own }),
  ...extra
});

/** База: что вернёт плагин на каждое значение */
let base: Record<string, P[]> = {};
let failWith: { status: number; body: unknown } | Error | null = null;
const calls: { headers: Record<string, string>; body: { by: string; q: string[] } }[] = [];

function mockFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { by: string; q: string[] };
      calls.push({ headers: init.headers as Record<string, string>, body });
      if (failWith instanceof Error) throw failWith;
      if (failWith) return new Response(JSON.stringify(failWith.body), { status: failWith.status });
      // Как плагин: by=sku - совпадение артикула, by=model - модели (в base по значению могут лежать товары с совпадением в любом поле)
      const field = body.by === 'model' ? 'model' : body.by === 'sku' ? 'sku' : null;
      const results = body.q.map(q => {
        const products = (base[q] ?? []).filter(p => !field || (p as Record<string, unknown>)[field] === q);
        return { query: q, found: products.length > 0, products };
      });
      return new Response(JSON.stringify({ success: true, by: body.by, currency: 'UAH', results }), { status: 200 });
    })
  );
}

describe('База товаров: клиент и сопоставление', () => {
  beforeEach(() => {
    base = {};
    failWith = null;
    calls.length = 0;
    mockFetch();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('токен - в заголовке X-Api-Token, запрос пачками по PRODUCT_LOOKUP_BATCH, дубликаты схлопываются', async () => {
    base = { 'ART-1': [product(1, 'ART-1', 'M-1', 0)] };
    const res = await client.lookup(['ART-1', 'ART-2', 'ART-1', 'ART-3']);
    // Пачка 1 по артикулу, не найденное (ART-2) - по модели; пачка 2 (ART-3) - так же
    expect(calls.map(c => c.body)).toEqual([
      { by: 'sku', q: ['ART-1', 'ART-2'] },
      { by: 'model', q: ['ART-2'] },
      { by: 'sku', q: ['ART-3'] },
      { by: 'model', q: ['ART-3'] }
    ]);
    expect(calls[0]!.headers['X-Api-Token']).toBe('test-token-123');
    expect(res.get('ART-1')?.[0]).toMatchObject({ productId: 1, sku: 'ART-1', ownStock: 0, name: 'Товар ART-1', price: 900 });
    expect(res.get('ART-2')).toEqual([]);
  });

  it('сначала артикул: товар с этой моделью в артикуле другого товара не мешает; не нашли по артикулу - нашли по модели', async () => {
    // «ZX-9»: у товара 1 это артикул, у товара 2 - модель. По артикулу - только товар 1, без неоднозначности
    base = {
      'ZX-9': [product(1, 'ZX-9', 'M-1', 0), product(2, 'OTHER-2', 'ZX-9', 0)],
      'MOD-7': [product(3, 'REAL-SKU-3', 'MOD-7', 0)]
    };
    const res = await client.lookup(['ZX-9', 'MOD-7']);
    expect(res.get('ZX-9')!.map(p => p.productId)).toEqual([1]);
    // В CRM в артикуле модель - по артикулу не нашли, по модели нашли: верный артикул REAL-SKU-3
    expect(res.get('MOD-7')!.map(p => p.sku)).toEqual(['REAL-SKU-3']);
    expect(calls.map(c => c.body)).toEqual([
      { by: 'sku', q: ['ZX-9', 'MOD-7'] },
      { by: 'model', q: ['MOD-7'] }
    ]);
  });

  it('значения с запятой / точкой с запятой не отправляются (плагин режет по ним список)', async () => {
    expect(client.isSearchable('002 (OD)')).toBe(true);
    expect(client.isSearchable('A,B')).toBe(false);
    expect(client.isSearchable('A;B')).toBe(false);
    await client.lookup(['A,B', 'OK-1']);
    expect(calls[0]!.body.q).toEqual(['OK-1']);
  });

  it('ошибки плагина - ProductLookupError с кодом', async () => {
    failWith = { status: 401, body: { success: false, error: 'token_invalid', message: 'Invalid API token' } };
    await expect(client.lookup(['X'])).rejects.toMatchObject({ name: 'ProductLookupError', code: 'token_invalid' });
    failWith = new Error('ECONNREFUSED');
    await expect(client.lookup(['X'])).rejects.toMatchObject({ code: 'network' });
  });

  it('остаток строкой и дробью приводится к целому; нет поля - null', () => {
    expect(client.normalizeProduct(product(1, 'A', 'M', '11') as never).ownStock).toBe(11);
    expect(client.normalizeProduct(product(1, 'A', 'M', 2.7) as never).ownStock).toBe(2);
    expect(client.normalizeProduct(product(1, 'A', 'M', null) as never).ownStock).toBeNull();
  });

  it('наличие у поставщика - поле quantity (строкой); нет поля - null; на решение не влияет', () => {
    const p = client.normalizeProduct(product(86650, '003 (OD)', '14606 (OD)', 0, { quantity: '100' }) as never);
    expect(p).toMatchObject({ ownStock: 0, supplierStock: 100 });
    expect(client.normalizeProduct(product(1, 'A', 'M', 0) as never).supplierStock).toBeNull();
    const m = stock.matchItem('003 (OD)', [p]);
    expect(m).toMatchObject({ status: 'FOUND', ownStock: 0, supplierStock: 100 });
    expect(stock.needsDecision([{ quantity: 1, ownStock: m.ownStock }])).toBe(false);
  });

  it('matchItem: точный артикул важнее совпадения по модели; несколько - AMBIGUOUS с максимальным остатком', () => {
    const bySku = client.normalizeProduct(product(1, 'Q', 'M1', 0) as never);
    const byModel = client.normalizeProduct(product(2, 'OTHER', 'Q', 5) as never);
    expect(stock.matchItem('Q', [byModel, bySku])).toMatchObject({ status: 'FOUND', product: { productId: 1 } });
    // В CRM в артикуле модель: нашёлся единственный товар по модели - берём его артикул
    expect(stock.matchItem('Q', [byModel])).toMatchObject({ status: 'FOUND', product: { sku: 'OTHER' }, ownStock: 5 });
    const a = client.normalizeProduct(product(3, 'A1', 'Q', 0) as never);
    const b = client.normalizeProduct(product(4, 'A2', 'Q', 3) as never);
    expect(stock.matchItem('Q', [a, b])).toMatchObject({ status: 'AMBIGUOUS', product: null, ownStock: 3 });
    expect(stock.matchItem('Q', [])).toMatchObject({ status: 'NOT_FOUND' });
  });

  it('needsDecision: правило any - хоть 1 шт. на складе', () => {
    expect(stock.needsDecision([{ quantity: 3, ownStock: 1 }])).toBe(true);
    expect(stock.needsDecision([{ quantity: 1, ownStock: 0 }, { quantity: 1, ownStock: null }])).toBe(false);
  });

  it('статусы для колонки CRM', () => {
    const o = { failReason: null, supplierId: 1, ttnMode: 'SUPPLIER_TTN' as const, ttnFileRequired: false, deliveryNumber: null, ttnFileKey: null };
    expect(computeCrmTaskStatus({ ...o, taskStatus: 'AWAITING_DECISION' })).toBe('AWAITING_DECISION');
    expect(computeCrmTaskStatus({ ...o, taskStatus: 'OWN_STOCK' })).toBe('OWN_STOCK');
  });
});

describe.skipIf(!HAS_TEST_DB)('База товаров: проверка заданий и решение оператора', () => {
  beforeEach(async () => {
    base = {};
    failWith = null;
    calls.length = 0;
    mockFetch();
    await prisma.$executeRawUnsafe(
      'TRUNCATE orders, order_items, products, customers, supplies, suppliers_templates, tickets, crm_outbox RESTART IDENTITY CASCADE'
    );
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(() => prisma.$disconnect());

  async function makeOrder(crmId: string, items: { sku: string; qty?: number }[]) {
    const supplier =
      (await prisma.supplier.findFirst({ where: { crmId: 501 } })) ??
      (await prisma.supplier.create({ data: { name: 'Фортуна', crmId: 501, lookupSupplierId: 1, ttnMode: 'SUPPLIER_TTN' } }));
    const customer = await prisma.customer.create({ data: { first_name: 'Іван' } });
    const order = await prisma.order.create({
      data: {
        originalId: crmId,
        customerId: customer.id,
        supplierId: supplier.id,
        ttnMode: 'SUPPLIER_TTN',
        autoOrder: true,
        recipientName: 'Петренко Іван',
        deliveryProvider: 'novaposhta'
      }
    });
    for (const it of items) {
      const p = await prisma.product.create({ data: { name: `Товар ${it.sku}`, article: it.sku, price: 100 } });
      await prisma.orderItem.create({ data: { orderId: order.id, productId: p.id, quantity: it.qty ?? 1, price: 1250, sku: it.sku } });
    }
    return order;
  }

  it('проверка при ошибке обновляет остатки и стоимость без смены статуса, поставщика или решения', async () => {
    const o = await makeOrder('810', [{ sku: 'BB' }]);
    await prisma.order.update({ where: { id: o.id }, data: { taskStatus: 'FAILED', failReason: 'OUT_OF_STOCK',
      errorMessage: 'Нет товара', fulfillment: 'SUPPLIER', attempts: 2 } });
    base.BB = [product(77, 'BB', 'BB', 5, { price_cost: 222, supplier_id: 9 })];
    expect(await stock.checkOrders([o.id])).toBe(0);
    await stock.recheck(o.id);
    const result = await orders.getById(o.id);
    expect(result).toMatchObject({ taskStatus: 'FAILED', attempts: 2, supplierId: o.supplierId, fulfillment: 'SUPPLIER',
      errorMessage: 'Нет товара', failReason: 'OUT_OF_STOCK', autoOrderStatusCode: 'OUT_OF_STOCK',
      autoOrderStatusText: 'Немає товару у постачальника' });
    expect(result.items[0]).toMatchObject({ baseStatus: 'FOUND', ownStockQty: 5 });
    expect(result.items[0].purchasePrice?.toString()).toBe('222');
    expect(await prisma.ticket.count()).toBe(0);
    expect(await prisma.crmOutbox.count()).toBe(0);
    expect(await orders.claimNext({}, undefined)).toBeNull();
  });

  it('после размещения сохраняет старую стоимость, при сбое базы сохраняет прежний результат', async () => {
    const o = await makeOrder('811', [{ sku: 'BB' }]);
    await prisma.order.update({ where: { id: o.id }, data: { taskStatus: 'FAILED', supplierOrderId: 'abc' } });
    await prisma.orderItem.updateMany({ where: { orderId: o.id }, data: { purchasePrice: 123 } });
    base.BB = [product(77, 'BB', 'BB', 8, { price_cost: 222 })];
    await stock.recheck(o.id);
    failWith = new Error('Offline');
    await expect(stock.recheck(o.id)).rejects.toThrow();
    const result = await orders.getById(o.id);
    expect(result.items[0].purchasePrice?.toString()).toBe('123');
    expect(result.items[0].ownStockQty).toBe(8);
    expect(result.taskStatus).toBe('FAILED');
  });

  it('отбрасывает результат после смены статуса во время поиска', async () => {
    const o = await makeOrder('812', [{ sku: 'BC' }]);
    await prisma.order.update({ where: { id: o.id }, data: { taskStatus: 'FAILED' } });
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      await prisma.order.update({ where: { id: o.id }, data: { taskStatus: 'CANCELED' } });
      return original(...args);
    });
    await expect(stock.recheck(o.id)).rejects.toThrow(/изменилось/);
    expect((await orders.getById(o.id)).items[0].baseCheckedAt).toBeNull();
  });

  it('шаблон без списания не требует повторного запроса закупочных цен', async () => {
    const o = await makeOrder('5802', [{ sku: 'COD' }]);
    await prisma.supplier.update({ where: { id: o.supplierId! }, data: { paymentMode: 'BALANCE', trackBalance: true } });
    await prisma.supplierTemplate.create({ data: { supplierId: o.supplierId!, name: 'COD', appliesTo: 'SUPPLIER_TTN', requiresBalance: false } });
    await prisma.order.update({ where: { id: o.id }, data: { stockCheckedAt: new Date() } });
    await stock.refreshPurchasePrices();
    expect(calls).toHaveLength(0);
    expect((await orders.claimNext({}, undefined))?.id).toBe(o.id);
  });

  it('баланс: приоритет полей каждой строки, количество и автоматическое получение отсутствующей цены',async()=>{
    const o = await makeOrder('5801',[{sku:'A',qty:2},{sku:'B'},{sku:'C'},{sku:'D'}]);
    await prisma.supplier.update({where:{id:o.supplierId!},data:{paymentMode:'BALANCE',trackBalance:true,balance:1283.49,balanceAt:new Date()}});
    base = {
      A:[product(1,'A','A',0,{price_cost:441.75,price_rrc:500})],
      B:[product(2,'B','B',0,{price_cost:'0.00',price_rrc:'100,00'})],
      C:[product(3,'C','C',0,{price_cost:null,price_rrc:'error',price:'200.0000',special:1})],
      D:[product(4,'D','D',0,{price:null,price_rrc:0,price_cost:-3})]
    };
    await stock.runDue();
    const waiting=await orders.getById(o.id);
    expect(waiting.items.map(i=>i.purchasePrice?.toString() ?? null)).toEqual(['441.75','100','200',null]);
    expect(waiting.balanceWait).toBe('Ожидание цены');
    expect(await orders.claimNext({},undefined)).toBeNull();
    await prisma.orderItem.updateMany({where:{orderId:o.id,sku:'D'},data:{purchaseCheckedAt:null}});
    base.D=[product(4,'D','D',0,{price_cost:'100.0000'})];
    await stock.refreshPurchasePrices();
    expect((await orders.getById(o.id)).blockedReason).toContain('1283.50');
    expect(await orders.claimNext({},undefined)).toBeNull();
    await suppliersSvc.setBalance(o.supplierId!,1283.50);
    expect((await orders.claimNext({},undefined))?.id).toBe(o.id);
  });

  it('непроверенное задание BAS не получает; без остатков - уходит BAS, артикул уточнён по базе', async () => {
    // В CRM в артикуле модель «MODEL-1», верный артикул в базе - «ART-100»
    base = { 'MODEL-1': [product(42, 'ART-100', 'MODEL-1', 0, { quantity: '7' })] };
    const o = await makeOrder('5001', [{ sku: 'MODEL-1' }]);

    expect(await orders.claimNext({}, undefined)).toBeNull();
    expect((await orders.getById(o.id)).blockedReason).toMatch(/Проверяем товары по базе/);

    expect(await stock.runDue()).toBe(1);
    const checked = await orders.getById(o.id);
    expect(checked.taskStatus).toBe('NEW');
    expect(checked.stockCheckedAt).not.toBeNull();
    expect(checked.items[0]).toMatchObject({ baseStatus: 'FOUND', baseSku: 'ART-100', baseProductId: 42, ownStockQty: 0, supplierStockQty: 7 });

    const claimed = await orders.claimNext({}, undefined);
    expect(claimed?.id).toBe(o.id);
  });

  it('товар есть на складе → ждёт решения (тикет); «от поставщика» - уходит BAS, тикет закрыт', async () => {
    base = { 'ART-1': [product(1, 'ART-1', 'M-1', 0)], '002 (OD)': [product(86643, '002 (OD)', '14599 (OD)', 11)] };
    const o = await makeOrder('5002', [{ sku: 'ART-1' }, { sku: '002 (OD)', qty: 2 }]);

    await stock.runDue();
    const awaiting = await orders.getById(o.id);
    expect(awaiting.taskStatus).toBe('AWAITING_DECISION');
    expect(awaiting.items.map(i => i.ownStockQty)).toEqual([0, 11]);
    expect(await orders.claimNext({}, undefined)).toBeNull();
    const ticket = await prisma.ticket.findFirst({ where: { dedupeKey: `order:${o.id}:stock`, status: 'OPEN' } });
    expect(ticket?.massage).toContain('на складе 11 шт.');

    await stock.decide(o.id, { source: 'SUPPLIER' }, { username: 'oper' });
    const decided = await orders.getById(o.id);
    expect(decided).toMatchObject({ taskStatus: 'NEW', fulfillment: 'SUPPLIER', decidedBy: 'user:oper' });
    expect(await prisma.ticket.count({ where: { dedupeKey: `order:${o.id}:stock`, status: 'OPEN' } })).toBe(0);
    expect((await orders.claimNext({}, undefined))?.id).toBe(o.id);
  });

  it('«со своего склада» с ТТН - OWN_STOCK, ТТН в очередь записи в CRM, BAS не получает', async () => {
    base = { 'ART-5': [product(5, 'ART-5', 'M-5', 3)] };
    const o = await makeOrder('5003', [{ sku: 'ART-5' }]);
    await stock.runDue();

    await stock.decide(o.id, { source: 'OWN_STOCK', deliveryNumber: '20450000000099' }, { username: 'oper' });
    const own = await orders.getById(o.id);
    expect(own).toMatchObject({ taskStatus: 'OWN_STOCK', fulfillment: 'OWN_STOCK', deliveryNumber: '20450000000099' });
    expect(own.blockedReason).toMatch(/со своего склада/);
    expect(await prisma.crmOutbox.count({ where: { orderId: o.id, kind: 'TTN' } })).toBe(1);
    expect(await orders.claimNext({}, undefined)).toBeNull();

    // Передумали - можно вернуть поставщику
    await stock.decide(o.id, { source: 'SUPPLIER' }, undefined);
    expect((await orders.getById(o.id)).taskStatus).toBe('NEW');
  });

  it('со склада нельзя, если заказ уже размещён у поставщика', async () => {
    const o = await makeOrder('5004', [{ sku: 'X' }]);
    await prisma.order.update({ where: { id: o.id }, data: { taskStatus: 'FAILED', supplierOrderId: 'SUP-1' } });
    await expect(stock.decide(o.id, { source: 'OWN_STOCK' }, undefined)).rejects.toThrow(/уже есть заказ SUP-1/);
  });

  it('несколько товаров по артикулу - AMBIGUOUS: артикул не меняется, кандидаты сохраняются', async () => {
    base = { Q: [product(1, 'A1', 'Q', 0), product(2, 'A2', 'Q', 0)] };
    const o = await makeOrder('5005', [{ sku: 'Q' }]);
    await stock.runDue();
    const item = (await orders.getById(o.id)).items[0]!;
    expect(item).toMatchObject({ baseStatus: 'AMBIGUOUS', baseSku: null });
    expect(item.baseCandidates).toHaveLength(2);
  });

  it('база недоступна - задание ждёт с паузой; после N неудач тикет; восстановилась - тикет закрыт', async () => {
    const o = await makeOrder('5006', [{ sku: 'ART-9' }]);
    failWith = new Error('ECONNREFUSED');
    await stock.checkOrders([o.id]);
    let fresh = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(fresh).toMatchObject({ stockCheckAttempts: 1, stockCheckedAt: null });
    expect(fresh.stockCheckNextAt!.getTime()).toBeGreaterThan(Date.now());
    expect(fresh.stockCheckError).toMatch(/Нет связи/);
    // Повтор ещё не наступил - runDue задание не берёт
    expect(await stock.runDue()).toBe(0);

    await stock.checkOrders([o.id]);
    expect(await prisma.ticket.count({ where: { dedupeKey: 'product-lookup:down', status: 'OPEN' } })).toBe(1);

    failWith = null;
    await stock.checkOrders([o.id]);
    fresh = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(fresh.stockCheckedAt).not.toBeNull();
    expect(fresh.stockCheckError).toBeNull();
    expect(await prisma.ticket.count({ where: { dedupeKey: 'product-lookup:down', status: 'OPEN' } })).toBe(0);
  });

  it('пропустить проверку вручную и перепроверить', async () => {
    const o = await makeOrder('5007', [{ sku: 'ART-7' }]);
    await stock.skip(o.id, { username: 'admin' });
    expect((await orders.claimNext({}, undefined))?.id).toBe(o.id);

    const o2 = await makeOrder('5008', [{ sku: 'ART-8' }]);
    base = { 'ART-8': [product(8, 'ART-8', 'M', 0)] };
    await stock.runDue();
    expect((await orders.getById(o2.id)).taskStatus).toBe('NEW');
    // Товар появился на складе - перепроверка переводит в ожидание решения
    base = { 'ART-8': [product(8, 'ART-8', 'M', 4)] };
    await stock.recheck(o2.id);
    expect((await orders.getById(o2.id)).taskStatus).toBe('AWAITING_DECISION');
  });

  it('снятие из панели работает и для ждущих решения', async () => {
    base = { 'ART-3': [product(3, 'ART-3', 'M', 2)] };
    const o = await makeOrder('5009', [{ sku: 'ART-3' }]);
    await stock.runDue();
    await orders.update(o.id, { taskStatus: 'CANCELED' }, { role: 'OPERATOR' });
    expect((await orders.getById(o.id)).taskStatus).toBe('CANCELED');
  });

  describe('Поставщик - из базы товаров (supplier_id)', () => {
    const niagara = () => prisma.supplier.create({ data: { name: 'Ниягара', crmId: 502, lookupSupplierId: 2, ttnMode: 'OWN_TTN' } });

    it('один поставщик по базе - назначается, даже если в задании был другой (из CRM); режим ТТН - его', async () => {
      const n = await niagara();
      base = { 'A-1': [product(1, 'A-1', 'A-1', 0, { supplier_id: 2 })], 'A-2': [product(2, 'A-2', 'A-2', 0, { supplier_id: 2 })] };
      const o = await makeOrder('6001', [{ sku: 'A-1' }, { sku: 'A-2' }]);
      await stock.runDue();
      const r = await orders.getById(o.id);
      expect(r).toMatchObject({ taskStatus: 'NEW', supplierId: n.id, ttnMode: 'OWN_TTN', errorMessage: null });
      expect(r.items.map(i => i.baseSupplierId)).toEqual([2, 2]);
    });

    it('разные поставщики - ждёт выбора оператора (тикет, кандидаты); выбор - в очередь, тикет закрыт', async () => {
      const n = await niagara();
      base = { 'A-1': [product(1, 'A-1', 'A-1', 0, { supplier_id: 1 })], 'B-1': [product(2, 'B-1', 'B-1', 0, { supplier_id: 2 })] };
      const o = await makeOrder('6002', [{ sku: 'A-1' }, { sku: 'B-1' }]);
      await stock.runDue();
      let r = await orders.getById(o.id);
      expect(r).toMatchObject({ taskStatus: 'AWAITING_DECISION', supplierId: null, decisionReasons: ['SUPPLIER_CHOICE'] });
      expect(r.blockedReason).toMatch(/разных поставщиков/);
      expect(r.supplierCandidates?.map(c => c.name).sort()).toEqual(['Ниягара', 'Фортуна']);
      expect(await prisma.ticket.count({ where: { dedupeKey: `order:${o.id}:supplier-choice`, status: 'OPEN' } })).toBe(1);
      expect(await orders.claimNext({}, undefined)).toBeNull();
      expect(computeCrmTaskStatus(r)).toBe('SUPPLIER_CHOICE');

      r = await orders.update(o.id, { supplierId: n.id }, { role: 'ADMIN' });
      expect(r).toMatchObject({ taskStatus: 'NEW', supplierId: n.id, supplierManual: true, decisionReasons: [] });
      expect(await prisma.ticket.count({ where: { dedupeKey: `order:${o.id}:supplier-choice`, status: 'OPEN' } })).toBe(0);
    });

    it('склад и разные поставщики: «от поставщика» снимает склад, но задание ждёт выбора поставщика', async () => {
      await niagara();
      base = { 'A-1': [product(1, 'A-1', 'A-1', 3, { supplier_id: 1 })], 'B-1': [product(2, 'B-1', 'B-1', 0, { supplier_id: 2 })] };
      const o = await makeOrder('6003', [{ sku: 'A-1' }, { sku: 'B-1' }]);
      await stock.runDue();
      const both = await orders.getById(o.id);
      expect(both.decisionReasons.sort()).toEqual(['OWN_STOCK', 'SUPPLIER_CHOICE']);
      expect(computeCrmTaskStatus(both)).toBe('AWAITING_DECISION');
      await stock.decide(o.id, { source: 'SUPPLIER' }, undefined);
      expect(await orders.getById(o.id)).toMatchObject({ taskStatus: 'AWAITING_DECISION', decisionReasons: ['SUPPLIER_CHOICE'] });
    });

    it('поставщик базы не сопоставлен или не указан - поставщик снят, тикеты', async () => {
      base = { 'A-1': [product(1, 'A-1', 'A-1', 0, { supplier_id: 9 })], 'C-1': [product(3, 'C-1', 'C-1', 0, { supplier_id: null })] };
      const o = await makeOrder('6004', [{ sku: 'A-1' }, { sku: 'C-1' }]);
      await stock.runDue();
      const r = await orders.getById(o.id);
      expect(r).toMatchObject({ taskStatus: 'NEW', supplierId: null });
      expect(r.errorMessage).toMatch(/не сопоставлен \(ID 9\)/);
      expect(r.errorMessage).toMatch(/не указан поставщик: Товар C-1/);
      expect(r.blockedReason).toBe('Не назначен поставщик');
      expect(await prisma.ticket.count({ where: { dedupeKey: `order:${o.id}:supplier`, status: 'OPEN' } })).toBe(1);
      expect(await prisma.ticket.count({ where: { dedupeKey: 'base-supplier:9:unmapped' } })).toBe(1);
    });

    it('указали «ID в базе товаров» - задание без поставщика проверяется заново и получает его; ID занят - 409', async () => {
      base = { 'A-1': [product(1, 'A-1', 'A-1', 0, { supplier_id: 7 })] };
      const o = await makeOrder('6006', [{ sku: 'A-1' }]);
      await stock.runDue();
      expect((await orders.getById(o.id)).supplierId).toBeNull();
      const n = await niagara();
      await expect(suppliersSvc.update(n.id, { lookupSupplierId: 1 })).rejects.toMatchObject({ status: 409 });
      await suppliersSvc.update(n.id, { lookupSupplierId: 7 });
      expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).stockCheckedAt).toBeNull();
      await stock.runDue();
      expect(await orders.getById(o.id)).toMatchObject({ supplierId: n.id, errorMessage: null });
      expect(await prisma.ticket.count({ where: { dedupeKey: `order:${o.id}:supplier`, status: 'OPEN' } })).toBe(0);
    });

    it('поставщик, назначенный вручную, проверка по базе не меняет', async () => {
      const n = await niagara();
      base = { 'A-1': [product(1, 'A-1', 'A-1', 0, { supplier_id: 1 })] };
      const o = await makeOrder('6005', [{ sku: 'A-1' }]);
      await prisma.order.update({ where: { id: o.id }, data: { supplierId: n.id, supplierManual: true } });
      await stock.runDue();
      expect((await orders.getById(o.id)).supplierId).toBe(n.id);
    });
  });
});
