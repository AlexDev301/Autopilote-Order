import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { HAS_TEST_DB } from './setup';

const { prisma } = await import('@/lib/prisma');
const { lineWithDiscount, mapOrder } = await import('@/modules/crm/salesdrive/salesdrive.mapper');
const { sdOrderSchema } = await import('@/modules/crm/salesdrive/salesdrive.types');
const templates = await import('@/modules/templates/templates.service');
const plan = await import('@/modules/templates/plan.service');
const { saveTemplateSchema } = await import('@/modules/templates/templates.schema');

// Заявка SalesDrive из реального ответа API (позиции): сумма заявки 16 007.65, скидки 618.35
const products = [
  { productId: 1, text: 'ДБЖ', sku: '5094578 (OD)', amount: 3, price: 3999, discount: 500, percentDiscount: 0 },
  { productId: 2, text: 'Полка', sku: 'G11114 (OD)', amount: 1, price: 789, discount: 15, percentDiscount: 1 },
  { productId: 3, text: 'Набор', sku: '24495017 (OD)', amount: 2, price: 1920, discount: 0, percentDiscount: 0 }
];

describe('Скидка на позицию CRM → сумма со скидкой', () => {
  it('как колонка «Сумма со скидкой»: фиксированная - на всю позицию, процент, без скидки', () => {
    const o = mapOrder(sdOrderSchema.parse({ id: 4, statusId: 1, updateAt: '2026-12-18 15:45:41', products }));
    expect(o.items.map(i => [i.discount, i.lineTotal])).toEqual([
      [500, 11497],
      [118.35, 670.65],
      [0, 3840]
    ]);
    // Сходится с суммой заявки и суммой скидок SalesDrive
    expect(o.items.reduce((s, i) => s + i.lineTotal, 0)).toBeCloseTo(16007.65, 2);
    expect(o.items.reduce((s, i) => s + i.discount, 0)).toBeCloseTo(618.35, 2);
    expect(o.dataIssue).toBeNull();
  });
  it('отрицательная скидка - наценка; процентная наценка; скидка строкой', () => {
    expect(lineWithDiscount(1000, 2, -100, 0)).toEqual({ discount: -100, lineTotal: 2100 });
    expect(lineWithDiscount(1000, 1, -10, 1)).toEqual({ discount: -100, lineTotal: 1100 });
    const o = mapOrder(sdOrderSchema.parse({ id: 5, products: [{ productId: 9, amount: 1, price: '500', discount: '50', percentDiscount: '0' }] }));
    expect(o.items[0]).toMatchObject({ discount: 50, lineTotal: 450 });
  });
  it('скидка больше суммы позиции - проблема данных', () => {
    const o = mapOrder(sdOrderSchema.parse({ id: 6, products: [{ productId: 9, amount: 1, price: 100, discount: 150, percentDiscount: 0 }] }));
    expect(o.dataIssue).toMatch(/сумма со скидкой -50/);
  });
});

describe.skipIf(!HAS_TEST_DB)('План: цена и сумма позиции со скидкой', () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE orders, order_items, products, customers, supplies, suppliers_templates RESTART IDENTITY CASCADE');
  });
  afterAll(() => prisma.$disconnect());

  it('item.total = сумма со скидкой, item.price = она / количество; без lineTotal - как раньше', async () => {
    const s = await prisma.supplier.create({ data: { name: 'П', code: 'D1' } });
    await templates.save(
      s.id,
      saveTemplateSchema.parse({
        forms: [
          {
            name: 'О',
            pageType: 'CHECKOUT',
            steps: [
              {
                name: 'Цены', action: 'FOR_EACH_ITEM', selector: '.row', options: { match: 'INDEX' },
                steps: [
                  { name: 'Сумма', action: 'FILL', selector: '.sum', valueSource: 'item.total' },
                  { name: 'Цена', action: 'FILL', selector: '.price', valueSource: 'item.price' },
                  { name: 'Без скидки', action: 'FILL', selector: '.base', valueSource: 'item.basePrice' },
                  { name: 'Скидка', action: 'FILL', selector: '.disc', valueSource: 'item.discount' }
                ]
              }
            ]
          }
        ]
      })
    );
    const customer = await prisma.customer.create({ data: { first_name: 'x' } });
    const order = await prisma.order.create({ data: { originalId: '4', customerId: customer.id, supplierId: s.id, ttnMode: 'SUPPLIER_TTN' } });
    const p1 = await prisma.product.create({ data: { crmId: 'p1', name: 'ДБЖ', price: 3999 } });
    const p2 = await prisma.product.create({ data: { crmId: 'p2', name: 'Старая', price: 100 } });
    await prisma.orderItem.create({ data: { orderId: order.id, productId: p1.id, quantity: 3, price: 3999, discount: 500, lineTotal: 11497, sku: 'A' } });
    await prisma.orderItem.create({ data: { orderId: order.id, productId: p2.id, quantity: 2, price: 100, sku: 'B' } });
    const pl = await plan.buildPlan(order.id);
    const block = pl.pages[0]!.steps![0] as unknown as { items: Array<{ steps: Array<{ value: string }> }> };
    expect(block.items.map(i => i.steps.map(x => x.value))).toEqual([
      ['11497.00', '3832.33', '3999.00', '500.00'],
      ['200.00', '100.00', '100.00', '0.00']
    ]);
    expect(pl.search.items.map(i => [i.price, i.total, i.discount])).toEqual([
      ['3832.33', '11497.00', '500.00'],
      ['100.00', '200.00', '0.00']
    ]);
  });
});

describe('Деньги в поле поставщика: округление и «без .00»', () => {
  it('round up / down / nearest до целой гривны; trimZeros убирает только .00', async () => {
    const { formatMoney } = await import('@/modules/templates/plan.service');
    expect(formatMoney('3832.33', undefined, 'up')).toBe('3833.00');
    expect(formatMoney('3832.33', undefined, 'up', true)).toBe('3833');
    expect(formatMoney('3832.67', undefined, 'down', true)).toBe('3832');
    expect(formatMoney('3832.50', undefined, 'nearest', true)).toBe('3833');
    expect(formatMoney('11497.00', undefined, undefined, true)).toBe('11497');
    expect(formatMoney('670.65', undefined, undefined, true)).toBe('670.65');
    expect(formatMoney('670.50', undefined, undefined, true)).toBe('670.50');
    expect(formatMoney('670.65', 'comma', undefined, true)).toBe('670,65');
    expect(formatMoney('670.00', 'comma', undefined, true)).toBe('670');
    expect(formatMoney('3832.33', 'int', 'up')).toBe('3833');
    // целое уже - округление не меняет
    expect(formatMoney('3840.00', undefined, 'up', true)).toBe('3840');
  });
  it('схема: неверный round, round у не-денежного источника - ошибка', () => {
    const step = (options: unknown, valueSource = 'item.total') =>
      saveTemplateSchema.safeParse({ forms: [{ name: 'О', pageType: 'CHECKOUT', steps: [{ name: 'Ц', action: 'FILL', selector: '.p', valueSource, options }] }] }).success;
    expect(step({ round: 'up', trimZeros: true })).toBe(true);
    expect(step({ round: 'ceil' })).toBe(false);
    expect(step({ trimZeros: 'yes' })).toBe(false);
    expect(step({ round: 'up' }, 'item.name')).toBe(false);
  });
});
