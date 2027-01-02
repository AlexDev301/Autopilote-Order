import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { HAS_TEST_DB } from './setup';

const { prisma } = await import('@/lib/prisma');
const templates = await import('@/modules/templates/templates.service');
const plan = await import('@/modules/templates/plan.service');
const orders = await import('@/modules/orders/orders.service');
const settings = await import('@/modules/settings/settings.service');
const { saveTemplateSchema, stepSchema } = await import('@/modules/templates/templates.schema');
const { stripSkuSuffix } = await import('@/modules/suppliers/sku-suffix');

describe('Приставка артикула поставщика', () => {
  it('убирается, только если отделена пробелом в конце; несколько через запятую; регистр не важен', () => {
    expect(stripSkuSuffix('Jam331 (OD)', '(OD)')).toBe('Jam331');
    expect(stripSkuSuffix('98293Q/3 (OD)', '(OD)')).toBe('98293Q/3');
    expect(stripSkuSuffix('98293Q/3 (od)', '(OD)')).toBe('98293Q/3');
    expect(stripSkuSuffix('Jam331(OD)', '(OD)')).toBe('Jam331(OD)'); // без пробела - не приставка
    expect(stripSkuSuffix('Jam331 OD', '(OD), OD')).toBe('Jam331');
    expect(stripSkuSuffix('(OD)', '(OD)')).toBe('(OD)'); // сам артикул не обнуляем
    expect(stripSkuSuffix('Jam331 (OD)', null)).toBe('Jam331 (OD)');
  });
});

describe('Блоки шаблона: валидация', () => {
  const ok = (s: unknown) => stepSchema.safeParse(s);
  it('REPEAT: режим, times или check, лимит по умолчанию 20', () => {
    const r = ok({ name: 'Очистить корзину', action: 'REPEAT', options: { mode: 'TIMES', times: '{{vars.cartCount}}' }, steps: [{ name: 'x', action: 'CLICK', selector: '.del' }] });
    expect(r.success).toBe(true);
    expect((r.data as { options: { maxIterations: number } }).options.maxIterations).toBe(20);
    expect(ok({ name: 'x', action: 'REPEAT', options: { mode: 'UNTIL' }, steps: [{ name: 'y', action: 'CLICK', selector: 'a' }] }).success).toBe(false);
    expect(ok({ name: 'x', action: 'REPEAT', options: { mode: 'TIMES', times: 3 } }).success).toBe(false); // нет вложенных шагов
  });
  it('IF: нужен when или check; формат method:/group:', () => {
    const step = { name: 'y', action: 'CLICK', selector: 'a' };
    expect(ok({ name: 'НП', action: 'IF', options: { when: { delivery: ['group:np', 'method:3'] } }, steps: [step] }).success).toBe(true);
    expect(ok({ name: 'НП', action: 'IF', options: { when: { delivery: ['np'] } }, steps: [step] }).success).toBe(false);
    expect(ok({ name: 'НП', action: 'IF', options: {}, steps: [step] }).success).toBe(false);
  });
  it('COUNT требует имя переменной; READ - fieldKey или var; скриншот по умолчанию NONE; VERIFY_CART с количеством - нужен qtySelector', () => {
    expect(ok({ name: 'Сколько', action: 'COUNT', selector: '.row' }).success).toBe(false);
    expect(ok({ name: 'Реквизиты', action: 'READ', selector: '.iban', options: { var: 'paymentDetails', report: true } }).success).toBe(true);
    expect((ok({ name: 'x', action: 'CLICK', selector: 'a' }).data as { screenshot: string }).screenshot).toBe('NONE');
    expect(ok({ name: 'Сверка', action: 'VERIFY_CART', selector: '.cart tr', options: { checkQuantity: true } }).success).toBe(false);
    expect(ok({ name: 'Клик', action: 'CLICK', selector: 'a', steps: [{ name: 'y', action: 'CLICK', selector: 'b' }] }).success).toBe(false);
  });
});

describe.skipIf(!HAS_TEST_DB)('Блоки шаблона: сохранение и план для BAS', () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE orders, order_items, products, customers, supplies, suppliers_templates, tickets, delivery_methods, payment_methods, app_settings RESTART IDENTITY CASCADE'
    );
    settings.invalidateCache();
  });
  afterAll(() => prisma.$disconnect());

  const tpl = () =>
    saveTemplateSchema.parse({
      forms: [
        {
          name: 'Корзина',
          pageType: 'CART',
          steps: [
            { name: 'Сколько в корзине', action: 'COUNT', selector: '.cart-row', options: { var: 'cartCount', report: true }, screenshot: 'BEFORE' },
            {
              name: 'Очистить корзину',
              action: 'REPEAT',
              options: { mode: 'UNTIL', check: { type: 'NOT_EXISTS', selector: '.cart-row' }, maxIterations: 30 },
              steps: [{ name: 'Удалить первый', action: 'CLICK', selector: '.cart-row:first-child .del', waitAfterMs: 500 }]
            },
            { name: 'Цена продажи', action: 'FOR_EACH_ITEM', selector: '.cart-row', options: { match: 'SKU', matchSelector: '.sku' },
              steps: [{ name: 'Ввести цену', action: 'FILL', selector: 'input.sale-price', valueSource: 'item.price', screenshot: 'AFTER' }] },
            { name: 'Сверка', action: 'VERIFY_CART', selector: '.cart-row', options: { skuSelector: '.sku', qtySelector: '.qty', checkQuantity: true } }
          ]
        },
        {
          name: 'Оформление',
          pageType: 'CHECKOUT',
          steps: [
            { name: 'Нова пошта', action: 'IF', options: { when: { delivery: ['group:np'] } },
              steps: [{ name: 'Выбрать НП', action: 'CLICK', selector: '#np' }, { name: 'Город', action: 'FILL', selector: '#city', valueSource: 'delivery.city' }] },
            { name: 'Укрпошта', action: 'IF', options: { when: { delivery: ['method:9'] } }, steps: [{ name: 'Выбрать УП', action: 'CLICK', selector: '#up' }] },
            { name: 'Оплата с баланса', action: 'IF', options: { when: { supplierPayment: ['BALANCE'] }, check: { type: 'EXISTS', selector: '#pay-balance' } },
              steps: [{ name: 'Списать с баланса', action: 'CLICK', selector: '#pay-balance' }] },
            { name: 'Наложка', action: 'IF', options: { when: { payment: ['group:cod'], not: true } }, steps: [{ name: 'Предоплата', action: 'CLICK', selector: '#prepaid' }] },
            { name: 'Счётчик в комментарий', action: 'FILL', selector: '#note', value: 'было {{vars.cartCount}} шт, заказ {{order.crmId}}' },
            { name: 'Номер заказа', action: 'READ', selector: '#num', fieldKey: 'supplierOrderId' },
            { name: 'Реквизиты', action: 'READ', selector: '.iban', options: { var: 'paymentDetails', report: true } }
          ]
        }
      ]
    });

  async function setup() {
    const supplier = await prisma.supplier.create({
      data: { name: 'Opt-Drop (OD)', crmId: 77, ttnMode: 'SUPPLIER_TTN', skuSuffix: '(OD)', paymentMode: 'BALANCE', paymentNote: 'Баланс в кабинете' }
    });
    await templates.save(supplier.id, tpl());
    const np = await prisma.deliveryMethod.create({ data: { name: 'Нова Пошта', crmId: 1 } });
    const cod = await prisma.paymentMethod.create({ data: { name: 'Накладений платіж', crmId: 3 } });
    await settings.update('methodGroups', {
      delivery: [{ key: 'np', name: 'Нова пошта', crmIds: [1, 2] }],
      payment: [{ key: 'cod', name: 'Наложка', crmIds: [3] }]
    });
    const customer = await prisma.customer.create({ data: { first_name: 'x' } });
    const p1 = await prisma.product.create({ data: { name: 'Намет', price: 100, article: 'Jam331 (OD)' } });
    const p2 = await prisma.product.create({ data: { name: 'Стілець', price: 100, article: '98293Q/3 (OD)' } });
    const order = await prisma.order.create({
      data: {
        originalId: '901',
        customerId: customer.id,
        supplierId: supplier.id,
        ttnMode: 'SUPPLIER_TTN',
        autoOrder: true,
        deliveryMethodId: np.id,
        paymentMethodId: cod.id,
        deliveryCity: 'Київ',
        items: {
          create: [
            { productId: p1.id, quantity: 2, price: 1250, sku: 'Jam331 (OD)' },
            { productId: p2.id, quantity: 1, price: 480, sku: '98293Q/3 (OD)' }
          ]
        }
      }
    });
    return { supplier, order };
  }

  it('шаблон сохраняется деревом и читается так же', async () => {
    const { supplier } = await setup();
    const t = (await templates.getActive(supplier.id, 'ALWAYS')).template;
    const cart = t!.forms[0]!.steps;
    expect(cart.map(s => s.action)).toEqual(['COUNT', 'REPEAT', 'FOR_EACH_ITEM', 'VERIFY_CART']);
    expect(cart[1]!.steps!.map(s => s.name)).toEqual(['Удалить первый']);
    expect(cart[0]!.screenshot).toBe('BEFORE');
    expect(t!.forms[1]!.steps[0]!.steps).toHaveLength(2);
  });

  it('план: условия по доставке/оплате/оплате поставщику решает сервис; FOR_EACH_ITEM и VERIFY_CART - с товарами без приставки', async () => {
    const { order } = await setup();
    const p = await plan.buildPlan(order.id);
    const [cart, checkout] = p.pages as Array<{ steps: Array<Record<string, unknown>> }>;

    // Корзина: COUNT со скриншотом, REPEAT с вложенным шагом и настройками для BAS
    expect(cart!.steps[0]).toMatchObject({ action: 'COUNT', screenshot: 'BEFORE', options: { var: 'cartCount', report: true } });
    expect(cart!.steps[1]).toMatchObject({ action: 'REPEAT', options: { mode: 'UNTIL', maxIterations: 30, failOnLimit: true } });
    expect((cart!.steps[1]!.steps as unknown[])).toHaveLength(1);

    // Цена продажи - по каждому товару, артикул без «(OD)»
    const each = cart!.steps[2] as { items: Array<{ sku: string; price: string; quantity: number; steps: Array<{ value: string; screenshot: string }> }> };
    expect(each.items.map(i => [i.sku, i.price, i.quantity])).toEqual([
      ['Jam331', '1250.00', 2],
      ['98293Q/3', '480.00', 1]
    ]);
    expect(each.items[0]!.steps[0]).toMatchObject({ value: '1250.00', screenshot: 'AFTER' });

    // Сверка корзины: ожидаемый состав
    expect(cart!.steps[3]).toMatchObject({ action: 'VERIFY_CART', options: { checkQuantity: true } });
    expect((cart!.steps[3]!.expected as Array<{ sku: string; quantity: number }>).map(e => [e.sku, e.quantity])).toEqual([
      ['Jam331', 2],
      ['98293Q/3', 1]
    ]);

    // Оформление: НП (группа) - шаги развёрнуты без блока; Укрпошта - блока нет;
    // оплата с баланса - when подошёл, но есть check - блок остаётся для BAS; «не наложка» - блока нет
    const names = checkout!.steps.map(s => s.name);
    expect(names).toEqual(['Выбрать НП', 'Город', 'Оплата с баланса', 'Счётчик в комментарий', 'Номер заказа', 'Реквизиты']);
    expect(checkout!.steps[1]).toMatchObject({ value: 'Київ' });
    expect(checkout!.steps[2]).toMatchObject({ action: 'IF', check: { type: 'EXISTS', selector: '#pay-balance' } });
    // {{vars.x}} не подставляется сервисом - его заполнит BAS
    expect(checkout!.steps[3]).toMatchObject({ value: 'было {{vars.cartCount}} шт, заказ 901' });

    expect(p.delivery).toEqual({ method: 'Нова Пошта', methodId: 1, groups: ['np'] });
    expect(p.payment).toMatchObject({ methodId: 3, groups: ['cod'] });
    expect(p.supplierPayment).toEqual({ mode: 'BALANCE', note: 'Баланс в кабинете' });
    expect(p.search.items.map(i => i.sku)).toEqual(['Jam331', '98293Q/3']);
  });

  it('BAS: шаг и значения в heartbeat; корзина не совпала - CART_MISMATCH; «нет товара» по артикулу без приставки', async () => {
    const { order } = await setup();
    const claimed = await orders.claimNext({}, undefined);
    expect(claimed?.id).toBe(order.id);
    const token = (claimed as unknown as { claimToken: string }).claimToken;

    await orders.heartbeat(order.id, token, { step: 'Корзина → Очистить корзину', vars: { cartCount: 5 } });
    await orders.heartbeat(order.id, token, { vars: { cleared: true } });
    expect(await orders.getById(order.id)).toMatchObject({ basStep: 'Корзина → Очистить корзину', basVars: { cartCount: 5, cleared: true } });

    await orders.reportPlacement(
      order.id,
      { success: false, claimToken: token, error: 'В корзине лишний товар ABC-1', reason: 'CART_MISMATCH', retryable: false, vars: { cartCount: 3 } },
      undefined
    );
    const failed = await orders.getById(order.id);
    expect(failed).toMatchObject({ taskStatus: 'FAILED', failReason: 'CART_MISMATCH', basVars: { cartCount: 3, cleared: true } });

    // Повтор: BAS сообщает «нет товара» по артикулу, как он видит его в плане - без приставки
    await prisma.order.update({ where: { id: order.id }, data: { taskStatus: 'NEW', failReason: null } });
    const again = await orders.claimNext({}, undefined);
    const t2 = (again as unknown as { claimToken: string }).claimToken;
    await orders.reportUnavailable(order.id, { claimToken: t2, items: [{ sku: '98293Q/3', reason: 'OUT_OF_STOCK' }] }, undefined);
    const item = (await orders.getById(order.id)).items.find(i => i.sku === '98293Q/3 (OD)');
    expect(item?.supplierIssue).toBe('OUT_OF_STOCK');
  });

  it.each([
    ['группа наложенного платежа', ['group:unpaid'], 3, false],
    ['оплата на IBAN', ['group:unpaid'], 9, true],
    ['точный ID CRM', ['method:3'], 3, false],
    ['локальный ID не является ID CRM', ['method:1'], 3, true],
    ['сочетание группы и способа', ['group:unpaid', 'method:9'], 9, false],
    ['нет способа оплаты', ['group:unpaid'], null, true],
    ['группа удалена', ['group:removed'], 3, true],
    ['очищенный список', [], 3, true]
  ] as const)('исключения из тикетов оплаты — %s', async (_, exclusions, paymentId, expected) => {
    const { order, supplier } = await setup();
    const suppliers = await import('@/modules/suppliers/suppliers.service');
    await settings.update('methodGroups', { payment: [{ key: 'unpaid', name: 'Наложенный платёж', crmIds: [3] }] });
    await suppliers.update(supplier.id, { paymentMode: 'REQUISITES', paymentTicketExclusions: ['method:3'] });
    await suppliers.update(supplier.id, { paymentTicketExclusions: [...exclusions] });
    const saved = await suppliers.update(supplier.id, { paymentNote: 'IBAN' });
    expect(saved.paymentTicketExclusions).toEqual(exclusions);
    if (paymentId !== 3) {
      const method = paymentId === null ? null : await prisma.paymentMethod.create({ data: { name: 'IBAN', crmId: paymentId } });
      await prisma.order.update({ where: { id: order.id }, data: { paymentMethodId: method?.id ?? null } });
    }
    const claimed = await orders.claimNext({}, undefined);
    const token = (claimed as unknown as { claimToken: string }).claimToken;
    const dto = { success: true, claimToken: token, supplierOrderId: 'S-55', retryable: false, submitted: true };
    await orders.reportPlacement(order.id, dto, undefined);
    await orders.reportPlacement(order.id, dto, undefined);
    const updated = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(updated).toMatchObject({ taskStatus: 'WAITING_TTN', supplierOrderId: 'S-55' });
    expect(await prisma.ticket.count({ where: { dedupeKey: `order:${order.id}:supplier-payment` } })).toBe(expected ? 1 : 0);
  });

  it('оплата по реквизитам: после оформления - тикет «Оплатить поставщику» с реквизитами от BAS', async () => {
    const { order, supplier } = await setup();
    await prisma.supplier.update({ where: { id: supplier.id }, data: { paymentMode: 'REQUISITES', paymentNote: 'Оплата в течение дня' } });
    const claimed = await orders.claimNext({}, undefined);
    const token = (claimed as unknown as { claimToken: string }).claimToken;
    await orders.reportPlacement(
      order.id,
      { success: true, claimToken: token, supplierOrderId: 'S-55', retryable: false, vars: { paymentDetails: 'UA12 3456 ...', paymentAmount: 2980 } },
      undefined
    );
    const t = await prisma.ticket.findFirst({ where: { dedupeKey: `order:${order.id}:supplier-payment` } });
    expect(t?.title).toContain('Оплатить поставщику');
    expect(t?.massage).toContain('UA12 3456');
    expect(t?.massage).toContain('2980');
    expect(t?.massage).toContain('Оплата в течение дня');
  });
});
