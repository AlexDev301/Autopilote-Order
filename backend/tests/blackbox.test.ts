import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAS_TEST_DB } from './setup';

// BlackBox и база товаров включены только в этом файле (env читается при импорте модулей - поэтому до импорта)
Object.assign(process.env, {
  BLACKBOX_API_KEY: 'bb-test-key-123',
  BLACKBOX_URL: 'https://bb.test/api',
  BLACKBOX_URL_V2: 'https://bb.test/api_v2',
  BLACKBOX_ALERT_AFTER: '2',
  BLACKBOX_LOW_QUERIES: '10',
  PRODUCT_LOOKUP_URL: 'https://base.test/index.php?route=extension/module/product_lookup_api',
  PRODUCT_LOOKUP_TOKEN: 'test-token-123'
});

const { prisma } = await import('@/lib/prisma');
const { encryptOpt, blindIndex } = await import('@/lib/crypto');
const client = await import('@/modules/blackbox/blackbox.client');
const buyer = await import('@/modules/blackbox/buyer-check.service');
const stock = await import('@/modules/product-lookup/stock-check.service');
const orders = await import('@/modules/orders/orders.service');
const { computeCrmTaskStatus, crmValue } = await import('@/modules/crm/crm-task-status');
const settings = await import('@/modules/settings/settings.service');
const reports = await import('@/modules/blackbox/blackbox-report.service');

/** Чёрный список BlackBox: телефон (0XXXXXXXXX) → записи о невыкупах */
let blacklist: Record<string, { fio: string; tracks: Record<string, unknown>[] }> = {};
let bbError: { code: number; message: string } | Error | null = null;
/** Что ушло в API v2 (добавление отзыва) и что ответить */
const addCalls: Record<string, string>[] = [];
let addError: { code: number; message: string } | null = null;
let queriesLeft = 500;
const bbCalls: { id: string; params: Record<string, string> }[] = [];
/** Остатки склада в базе товаров: артикул → остаток */
let stockQty: Record<string, number> = {};

function mockFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === 'https://bb.test/api_v2') {
        addCalls.push(Object.fromEntries(new URLSearchParams(String(init!.body))));
        if (addError) return new Response(JSON.stringify({ error: addError }), { status: 200 });
        return new Response(JSON.stringify({ success: true, request_id: 555, count_query: --queriesLeft }), { status: 200 });
      }
      if (url.startsWith('https://bb.test/api')) {
        const data = JSON.parse(new URL(url).searchParams.get('data')!) as { id: string; params: Record<string, string> };
        bbCalls.push(data);
        if (bbError instanceof Error) throw bbError;
        if (bbError) return new Response(JSON.stringify({ error: bbError }), { status: 200 });
        queriesLeft--;
        const hit = blacklist[data.params.phonenumber!];
        const body = hit
          ? {
              success: true,
              request_id: 1,
              data: { phone_formatted: `+38${data.params.phonenumber}`, fios: [hit.fio], tracks: hit.tracks },
              count_query: queriesLeft
            }
          : { success: 'Client not found', count_query: queriesLeft };
        return new Response(JSON.stringify(body), { status: 200 });
      }
      // База товаров (плагин OpenCart)
      const body = JSON.parse(String(init!.body)) as { q: string[] };
      const results = body.q.map(q => ({
        query: q,
        // Любой артикул есть в базе (поставщик - «Фортуна»), остаток склада - из stockQty, иначе 0
        found: true,
        products: [{ product_id: 1, sku: q, model: q, status: true, name: { 'ru-ru': q }, own_stock_qty: stockQty[q] ?? 0, supplier_id: 1 }]
      }));
      return new Response(JSON.stringify({ success: true, results }), { status: 200 });
    })
  );
}

const track = (date: string, cost: number) => ({ date, city: 'Київ', warehouse: 'Відділення №5', type: 'Нова пошта', cost, comment: 'не забрав' });

describe('BlackBox: клиент', () => {
  beforeEach(() => {
    blacklist = {};
    bbError = null;
    bbCalls.length = 0;
    mockFetch();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('телефон приводится к 0XXXXXXXXX; не украинский - null', () => {
    expect(client.toBlackboxPhone('+38 (067) 123-45-67')).toBe('0671234567');
    expect(client.toBlackboxPhone('380671234567')).toBe('0671234567');
    expect(client.toBlackboxPhone('0671234567')).toBe('0671234567');
    expect(client.toBlackboxPhone('671234567')).toBe('0671234567');
    expect(client.toBlackboxPhone('+48 601 234 567')).toBeNull();
    expect(client.toBlackboxPhone(null)).toBeNull();
  });

  it('запрос GET ?data=JSON с телефоном и ключом; найден - ФИО, невыкупы, сумма', async () => {
    blacklist = { '0671234567': { fio: 'Петренко Іван', tracks: [track('2025-10-01', 120), track('2025-11-12', '95.50' as unknown as number)] } };
    const r = await client.checkPhone('0671234567');
    expect(bbCalls[0]!.params).toEqual({ phonenumber: '0671234567', api_key: 'bb-test-key-123' });
    expect(r).toMatchObject({ found: true, names: ['Петренко Іван'], totalCost: 215.5, queriesLeft: 499 });
    expect(r.tracks).toHaveLength(2);
  });

  it('не найден - success: "Client not found"', async () => {
    const r = await client.checkPhone('0501112233');
    expect(r).toMatchObject({ found: false, tracks: [], totalCost: 0 });
  });

  it('ошибки BlackBox - BlackboxError с кодом; адрес с ключом в сообщение не попадает', async () => {
    bbError = { code: 104, message: 'Закончились запросы' };
    await expect(client.checkPhone('0671234567')).rejects.toMatchObject({ code: '104' });
    bbError = new TypeError('fetch failed');
    const err = await client.checkPhone('0671234567').catch(e => e as Error);
    expect(err).toMatchObject({ code: 'network' });
    expect(err.message).not.toContain('bb-test-key');
  });

  it('разбор терпимый: data массивом, без tracks - считается найденным', () => {
    const r = client.parseResponse({ success: true, data: [{ phone: '0671234567', fio: 'Іван' }] });
    expect(r).toMatchObject({ found: true, names: ['Іван'], tracks: [] });
    expect(() => client.parseResponse({ foo: 1 })).toThrow(/Неожиданный ответ/);
  });

  it('порог: невыкупы ИЛИ сумма убытков; найден ниже порога - NOTICE; срок учитывает только свежие записи', () => {
    const phone = (tracks: { date: string | null; cost: number | null }[]) => ({
      role: 'recipient' as const, phone: '0671234567', found: true, names: [], cached: false, checkedAt: '',
      tracks: tracks.map(t => ({ city: null, warehouse: null, type: null, comment: null, ...t })),
      totalCost: tracks.reduce((s, t) => s + (t.cost ?? 0), 0)
    });
    const now = new Date('2026-12-14T00:00:00Z');
    const p = phone([{ date: '2026-10-01', cost: 100 }, { date: '01.02.2024', cost: 300 }, { date: null, cost: 50 }]);
    expect(buyer.countRecent([p], 0, now)).toEqual({ tracks: 3, totalCost: 450 });
    // За 12 месяцев: запись 2024 года не считается, без даты - считается
    expect(buyer.countRecent([p], 12, now)).toEqual({ tracks: 2, totalCost: 150 });

    const rep = (tracks: number, totalCost: number) => ({ phones: [p], tracks, totalCost });
    expect(buyer.riskOf(rep(2, 150), { holdMinTracks: 3, holdMinLoss: 0 })).toBe('NOTICE');
    expect(buyer.riskOf(rep(3, 150), { holdMinTracks: 3, holdMinLoss: 0 })).toBe('FLAGGED');
    expect(buyer.riskOf(rep(1, 500), { holdMinTracks: 3, holdMinLoss: 400 })).toBe('FLAGGED');
    // Все записи вне срока - только пометка
    expect(buyer.riskOf(rep(0, 0), { holdMinTracks: 1, holdMinLoss: 0 })).toBe('NOTICE');
    expect(buyer.riskOf({ phones: [{ ...p, found: false, tracks: [] }], tracks: 0, totalCost: 0 }, { holdMinTracks: 1, holdMinLoss: 0 })).toBe('CLEAN');
    expect(buyer.parseTrackDate('14.09.2025')?.toISOString().slice(0, 10)).toBe('2025-09-14');
    expect(buyer.parseTrackDate('вчера')).toBeNull();
  });

  it('статус для колонки CRM: BUYER_RISK важнее склада; без своей опции - опция «очікує рішення»', () => {
    const base = { failReason: null, supplierId: 1, ttnMode: 'SUPPLIER_TTN' as const, ttnFileRequired: false, deliveryNumber: null, ttnFileKey: null };
    expect(computeCrmTaskStatus({ ...base, taskStatus: 'AWAITING_DECISION', decisionReasons: ['OWN_STOCK', 'BUYER_RISK'] })).toBe('BUYER_RISK');
    expect(computeCrmTaskStatus({ ...base, taskStatus: 'AWAITING_DECISION', decisionReasons: ['OWN_STOCK'] })).toBe('AWAITING_DECISION');
    expect(crmValue('BUYER_RISK', { AWAITING_DECISION: 17 })).toBe(17);
    expect(crmValue('BUYER_RISK', { AWAITING_DECISION: 17, BUYER_RISK: 18 })).toBe(18);
    expect(crmValue('BUYER_RISK', {})).toMatch(/чорному списку/);
  });
});

describe.skipIf(!HAS_TEST_DB)('BlackBox: проверка заданий', () => {
  beforeEach(async () => {
    blacklist = {};
    bbError = null;
    queriesLeft = 500;
    bbCalls.length = 0;
    stockQty = {};
    mockFetch();
    await prisma.$executeRawUnsafe(
      'TRUNCATE orders, order_items, products, customers, supplies, suppliers_templates, tickets, crm_outbox, buyer_checks, blackbox_reports, app_settings RESTART IDENTITY CASCADE'
    );
    settings.invalidateCache();
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(() => prisma.$disconnect());

  async function makeOrder(crmId: string, opts: { recipient?: string | null; customer?: string | null; sku?: string; pay?: number; prepay?: number } = {}) {
    const supplier =
      (await prisma.supplier.findFirst({ where: { crmId: 501 } })) ??
      (await prisma.supplier.create({ data: { name: 'Фортуна', crmId: 501, lookupSupplierId: 1, ttnMode: 'SUPPLIER_TTN' } }));
    const custPhone = opts.customer === undefined ? '380671234567' : opts.customer;
    const customer = await prisma.customer.create({
      data: { first_name: 'Іван', phone: encryptOpt(custPhone), phoneHash: custPhone ? blindIndex(`${custPhone}-${crmId}`) : null }
    });
    const recipient = opts.recipient === undefined ? '380671234567' : opts.recipient;
    const order = await prisma.order.create({
      data: {
        originalId: crmId,
        customerId: customer.id,
        supplierId: supplier.id,
        ttnMode: 'SUPPLIER_TTN',
        autoOrder: true,
        recipientName: 'Петренко Іван',
        recipientPhone: encryptOpt(recipient),
        recipientPhoneHash: blindIndex(recipient),
        paymentAmount: opts.pay ?? 1250,
        prepaymentAmount: opts.prepay ?? 0
      }
    });
    const sku = opts.sku ?? `ART-${crmId}`;
    const p = await prisma.product.create({ data: { name: `Товар ${sku}`, article: sku, price: 100 } });
    await prisma.orderItem.create({ data: { orderId: order.id, productId: p.id, quantity: 1, price: 1250, sku } });
    return order;
  }

  /** Обе проверки (склад + BlackBox), как в фоне */
  const runAll = async () => {
    await stock.runDue();
    await buyer.runDue();
  };

  it('непроверенного покупателя BAS не получает; чистый - CLEAN, задание уходит', async () => {
    const o = await makeOrder('6001');
    await stock.runDue();
    expect(await orders.claimNext({}, undefined)).toBeNull();
    expect((await orders.getById(o.id)).blockedReason).toMatch(/Проверяем покупателя в BlackBox/);

    await buyer.runDue();
    const checked = await orders.getById(o.id, false, true);
    expect(checked).toMatchObject({ taskStatus: 'NEW', buyerRisk: 'CLEAN' });
    expect(checked.buyerReport?.phones).toHaveLength(1);
    expect((await orders.claimNext({}, undefined))?.id).toBe(o.id);
  });

  it('в чёрном списке → ждёт решения (BUYER_RISK, тикет); «всё равно отправить» - уходит BAS', async () => {
    blacklist = { '0671234567': { fio: 'Петренко Іван', tracks: [track('2025-10-01', 120), track('2025-12-01', 80)] } };
    const o = await makeOrder('6002');
    await runAll();

    const held = await orders.getById(o.id, false, true);
    expect(held).toMatchObject({ taskStatus: 'AWAITING_DECISION', buyerRisk: 'FLAGGED', decisionReasons: ['BUYER_RISK'] });
    expect(held.blockedReason).toMatch(/чёрном списке BlackBox/);
    expect(held.buyerReport).toMatchObject({ tracks: 2, totalCost: 200 });
    expect(held.buyerReport?.phones[0]?.names).toEqual(['Петренко Іван']);
    // В списке и для BAS отчёт с ПДн не отдаётся
    expect((await orders.getById(o.id)).buyerReport).toBeNull();
    const ticket = await prisma.ticket.findFirst({ where: { dedupeKey: `order:${o.id}:buyer`, status: 'OPEN' } });
    expect(ticket?.massage).toContain('Невыкупов наложенного платежа: 2');
    expect(ticket?.massage).not.toContain('Петренко');
    expect(await orders.claimNext({}, undefined)).toBeNull();

    await stock.decide(o.id, { source: 'SUPPLIER' }, { username: 'oper' });
    expect(await orders.getById(o.id)).toMatchObject({ taskStatus: 'NEW', decisionReasons: [], buyerRisk: 'FLAGGED' });
    expect(await prisma.ticket.count({ where: { dedupeKey: `order:${o.id}:buyer`, status: 'OPEN' } })).toBe(0);
    expect((await orders.claimNext({}, undefined))?.id).toBe(o.id);
  });

  it('склад и BlackBox вместе - две причины; перепроверка склада без остатка не отпускает задание', async () => {
    blacklist = { '0671234567': { fio: 'Іван', tracks: [track('2025-10-01', 100)] } };
    stockQty = { 'ART-X': 5 };
    const o = await makeOrder('6003', { sku: 'ART-X' });
    await runAll();
    const held = await orders.getById(o.id);
    expect(held.taskStatus).toBe('AWAITING_DECISION');
    expect([...held.decisionReasons].sort()).toEqual(['BUYER_RISK', 'OWN_STOCK']);

    // На складе закончилось - причина «склад» снята, но BlackBox держит
    stockQty = { 'ART-X': 0 };
    await stock.recheck(o.id);
    expect(await orders.getById(o.id)).toMatchObject({ taskStatus: 'AWAITING_DECISION', decisionReasons: ['BUYER_RISK'] });

    // Со своего склада - решение снимает все причины
    await stock.decide(o.id, { source: 'OWN_STOCK' }, { username: 'oper' });
    expect(await orders.getById(o.id)).toMatchObject({ taskStatus: 'OWN_STOCK', decisionReasons: [] });
  });

  it('решили «от поставщика» по BlackBox до проверки склада - склад второй раз не спрашивает', async () => {
    blacklist = { '0671234567': { fio: 'Іван', tracks: [track('2025-10-01', 100)] } };
    stockQty = { 'ART-Y': 3 };
    const o = await makeOrder('6004', { sku: 'ART-Y' });
    await buyer.runDue();
    await stock.decide(o.id, { source: 'SUPPLIER' }, { username: 'oper' });
    await stock.runDue();
    const after = await orders.getById(o.id);
    expect(after).toMatchObject({ taskStatus: 'NEW', fulfillment: 'SUPPLIER' });
    expect(after.items[0]?.ownStockQty).toBe(3);
    expect((await orders.claimNext({}, undefined))?.id).toBe(o.id);
  });

  it('кэш по телефону: второй заказ того же покупателя не тратит запрос; телефоны получателя и покупателя', async () => {
    await makeOrder('6005');
    await makeOrder('6006', { customer: '380501112233' });
    await stock.runDue();
    await buyer.runDue();
    // 6005: 067… (запрос); 6006: 067… из кэша + 050… (запрос)
    expect(bbCalls.map(c => c.params.phonenumber)).toEqual(['0671234567', '0501112233']);
    expect(await prisma.buyerCheck.count()).toBe(2);
    // Телефон в кэше не хранится открытым
    expect(JSON.stringify(await prisma.buyerCheck.findMany())).not.toContain('0671234567');
  });

  it('нет телефона / не наложка при BLACKBOX_CHECK=cod - SKIPPED, задание идёт дальше', async () => {
    const o = await makeOrder('6007', { recipient: null, customer: null });
    await runAll();
    expect(await orders.getById(o.id, false, true)).toMatchObject({ taskStatus: 'NEW', buyerRisk: 'SKIPPED' });
    expect(bbCalls).toHaveLength(0);
    expect(buyer.isCashOnDelivery({ paymentAmount: new (await import('@/generated/prisma/client')).Prisma.Decimal(1000), prepaymentAmount: new (await import('@/generated/prisma/client')).Prisma.Decimal(1000) })).toBe(false);
  });

  it('BlackBox недоступен - ждём с паузой, тикет; закончились запросы (104) - тикет сразу; пропустить вручную', async () => {
    const o = await makeOrder('6008');
    await stock.runDue();
    bbError = { code: 104, message: 'Закончились запросы' };
    await buyer.runDue();
    const waiting = await orders.getById(o.id);
    expect(waiting.buyerCheckedAt).toBeNull();
    expect(waiting.buyerCheckAttempts).toBe(1);
    expect(waiting.blockedReason).toMatch(/Не удалось проверить покупателя/);
    expect(await prisma.ticket.count({ where: { dedupeKey: 'blackbox:down', status: 'OPEN' } })).toBe(1);
    // Пауза: повторно сразу не проверяется
    expect(await buyer.runDue()).toBe(0);

    await buyer.skip(o.id, { username: 'oper' });
    expect(await orders.getById(o.id)).toMatchObject({ buyerRisk: 'SKIPPED' });
    expect((await orders.claimNext({}, undefined))?.id).toBe(o.id);

    // Восстановился - тикет закрыт
    bbError = null;
    await buyer.test('0671234567');
    expect(await prisma.ticket.count({ where: { dedupeKey: 'blackbox:down', status: 'OPEN' } })).toBe(0);
  });

  it('настройки: выключено - задания идут BAS без проверки; включили - проверяются', async () => {
    await settings.update('blackbox', { enabled: false });
    const o = await makeOrder('6010');
    await runAll();
    expect(bbCalls).toHaveLength(0);
    expect((await orders.getById(o.id)).blockedReason).toBeNull();
    expect((await orders.claimNext({}, undefined))?.id).toBe(o.id);

    const o2 = await makeOrder('6011');
    await stock.runDue();
    await settings.update('blackbox', { enabled: true });
    expect(await orders.claimNext({}, undefined)).toBeNull();
    await buyer.runDue();
    expect((await orders.getById(o2.id)).buyerRisk).toBe('CLEAN');
  });

  it('настройки: «каждый заказ» - повторный заказ того же покупателя снова спрашивает BlackBox', async () => {
    await settings.update('blackbox', { recheck: 'EVERY_ORDER' });
    await makeOrder('6012');
    await makeOrder('6013');
    await runAll();
    expect(bbCalls.map(c => c.params.phonenumber)).toEqual(['0671234567', '0671234567']);
  });

  it('настройки: ниже порога - пометка без задержки; порог по сумме; «только пометка» не задерживает', async () => {
    blacklist = { '0671234567': { fio: 'Іван', tracks: [track('2026-11-01', 120), track('2026-11-20', 90)] } };
    await settings.update('blackbox', { holdMinTracks: 3, recheck: 'EVERY_ORDER' });
    const low = await makeOrder('6014');
    await runAll();
    expect(await orders.getById(low.id, false, true)).toMatchObject({ taskStatus: 'NEW', buyerRisk: 'NOTICE' });
    expect(await prisma.ticket.count({ where: { dedupeKey: `order:${low.id}:buyer` } })).toBe(0);

    // Сумма убытков 210 ≥ 200 - задерживается, хотя невыкупов меньше 3
    await settings.update('blackbox', { holdMinLoss: 200 });
    const byLoss = await makeOrder('6015');
    await runAll();
    const held = await orders.getById(byLoss.id, false, true);
    expect(held).toMatchObject({ taskStatus: 'AWAITING_DECISION', buyerRisk: 'FLAGGED' });
    expect(held.buyerReport?.rule).toMatchObject({ holdMinTracks: 3, holdMinLoss: 200 });

    await settings.update('blackbox', { action: 'FLAG' });
    const flagOnly = await makeOrder('6016');
    await runAll();
    expect(await orders.getById(flagOnly.id)).toMatchObject({ taskStatus: 'NEW', buyerRisk: 'FLAGGED' });
    expect(await prisma.ticket.count({ where: { dedupeKey: `order:${flagOnly.id}:buyer`, severity: 'LOW' } })).toBe(1);
  });

  it('настройки: срок - старые невыкупы не задерживают', async () => {
    blacklist = { '0671234567': { fio: 'Іван', tracks: [track('2019-05-01', 120)] } };
    await settings.update('blackbox', { lookbackMonths: 12 });
    const o = await makeOrder('6017');
    await runAll();
    const r = await orders.getById(o.id, false, true);
    expect(r).toMatchObject({ taskStatus: 'NEW', buyerRisk: 'NOTICE' });
    expect(r.buyerReport).toMatchObject({ tracks: 0, allTracks: 1 });
  });

  it('отзыв в BlackBox: черновик из заказа, отправка формой, журнал, повтор - 409, кэш телефона сброшен', async () => {
    addCalls.length = 0;
    addError = null;
    const o = await makeOrder('6020');
    await prisma.order.update({
      where: { id: o.id },
      data: { deliveryNumber: '20450105149014', deliveryCity: 'Харків', deliveryProvider: 'novaposhta', outcome: 'RETURNED', placedAt: new Date('2026-12-10T10:00:00Z') }
    });
    await runAll(); // телефон проверен - «чисто» в кэше
    expect(await prisma.buyerCheck.count()).toBe(1);

    const d = await reports.draft(o.id);
    expect(d).toMatchObject({
      phone: '0671234567',
      ttn: '20450105149014',
      lastName: 'Петренко',
      firstName: 'Іван',
      typeTrack: 1,
      city: 'Харків',
      date: '10.12.2026',
      comment: 'Не забрав посилку з накладеним платежем',
      providerWarning: null,
      reports: []
    });

    const sent = await reports.send(
      { orderId: o.id, phone: d.phone, ttn: '2045 0105 1490 14', lastName: 'Петренко', firstName: 'Іван', typeTrack: 1, comment: 'Не забрав', city: 'Харків', date: '10.12.2026', cost: 450 },
      { username: 'oper' }
    );
    expect(addCalls[0]).toMatchObject({
      api_key: 'bb-test-key-123',
      method: 'add',
      phonenumber: '0671234567',
      ttn: '20450105149014',
      last_name: 'Петренко',
      first_name: 'Іван',
      type_track: '1',
      comment: 'Не забрав',
      city: 'Харків',
      date: '10.12.2026',
      cost: '450'
    });
    expect(sent).toMatchObject({ ttn: '20450105149014', createdBy: 'user:oper', cost: 450, lastName: 'Петренко' });
    // Кэш «чисто» по телефону сброшен, отзыв виден в черновике заказа
    expect(await prisma.buyerCheck.count()).toBe(0);
    expect((await reports.draft(o.id)).reports).toHaveLength(1);
    // ПДн в журнале зашифрованы
    expect(JSON.stringify(await prisma.blackboxReport.findMany())).not.toContain('Петренко');

    // Та же накладная второй раз - 409 без запроса в BlackBox
    await expect(reports.send({ phone: d.phone, ttn: '20450105149014', lastName: 'П', typeTrack: 1 }, undefined)).rejects.toMatchObject({ status: 409 });
    expect(addCalls).toHaveLength(1);

    // Ошибки BlackBox: 154 - 400 с русским текстом, 152 (уже в их базе) - 409
    addError = { code: 154, message: 'Error search ttn' };
    await expect(reports.send({ phone: d.phone, ttn: '20450000000001', lastName: 'П', typeTrack: 1 }, undefined)).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('не нашёл накладную')
    });
    addError = { code: 152, message: 'TTN exists' };
    await expect(reports.send({ phone: d.phone, ttn: '20450000000002', lastName: 'П', typeTrack: 1 }, undefined)).rejects.toMatchObject({ status: 409 });
    expect(await prisma.blackboxReport.count()).toBe(1);
    addError = null;
  });

  it('служба доставки -> тип трека; ФИО -> фамилия и имя', () => {
    expect(reports.trackTypeOf('novaposhta')).toBe(1);
    expect(reports.trackTypeOf(null)).toBe(1);
    expect(reports.trackTypeOf('delivery')).toBe(4);
    expect(reports.trackTypeOf('ukrposhta')).toBeNull();
    expect(reports.splitName('Петренко Іван Іванович')).toEqual({ lastName: 'Петренко', firstName: 'Іван Іванович' });
    expect(reports.splitName('  ')).toEqual({ lastName: null, firstName: null });
  });

  it('мало запросов - тикет; перепроверка идёт мимо кэша и снимает причину, если покупателя убрали из базы', async () => {
    queriesLeft = 8;
    blacklist = { '0671234567': { fio: 'Іван', tracks: [track('2025-10-01', 100)] } };
    const o = await makeOrder('6009');
    await runAll();
    expect(await prisma.ticket.count({ where: { dedupeKey: 'blackbox:low-queries', status: 'OPEN' } })).toBe(1);
    expect((await orders.getById(o.id)).taskStatus).toBe('AWAITING_DECISION');

    blacklist = {};
    await buyer.recheck(o.id);
    expect(bbCalls).toHaveLength(2);
    expect(await orders.getById(o.id)).toMatchObject({ taskStatus: 'NEW', buyerRisk: 'CLEAN', decisionReasons: [] });
  });
});
