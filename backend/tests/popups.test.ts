import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { HAS_TEST_DB } from './setup';

// Импорты модулей - после setup (env задан)
const { prisma } = await import('@/lib/prisma');
const templates = await import('@/modules/templates/templates.service');
const plan = await import('@/modules/templates/plan.service');
const { saveTemplateSchema } = await import('@/modules/templates/templates.schema');

const form = {
  name: 'Оформление',
  pageType: 'CHECKOUT',
  steps: [{ name: 'Номер заказа', action: 'READ', selector: '#order', fieldKey: 'supplierOrderId' }]
};

describe('Всплывающие окна: валидация', () => {
  it('окно без способа закрытия → ошибка', () => {
    const r = saveTemplateSchema.safeParse({ forms: [form], popups: [{ name: 'Акция', selector: '.promo' }] });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(/closeSelector/);
  });
  it('closeKey вместо кнопки - ок; pageTypes и popups по умолчанию пустые', () => {
    const r = saveTemplateSchema.parse({ forms: [form], popups: [{ name: 'Подписка', selector: '.sub', closeKey: 'Escape' }] });
    expect(r.popups[0]!.pageTypes).toEqual([]);
    expect(saveTemplateSchema.parse({ forms: [form] }).popups).toEqual([]);
  });
});

describe.skipIf(!HAS_TEST_DB)('Всплывающие окна: шаблон и план', () => {
  beforeEach(() =>
    prisma.$executeRawUnsafe(
      'TRUNCATE orders, order_items, products, customers, supplies, suppliers_templates, tickets, "TicketScreenshot" RESTART IDENTITY CASCADE'
    )
  );
  afterAll(() => prisma.$disconnect());

  it('сохраняются в версии шаблона, попадают в план, тикет по popupId', async () => {
    const s = await prisma.supplier.create({ data: { name: 'Фортуна', crmId: 94 } });
    const dto = saveTemplateSchema.parse({
      forms: [form],
      popups: [
        { name: 'Акция', selector: '.promo', closeSelector: '.promo .close' },
        { name: 'Подписка', selectorType: 'XPATH', selector: "//div[@id='sub']", closeKey: 'Escape', pageTypes: ['CART'] }
      ]
    });
    const v1 = await templates.save(s.id, dto);
    expect(v1.template.popups.map(p => p.name)).toEqual(['Акция', 'Подписка']);
    expect(v1.template.popups[1]!.pageTypes).toEqual(['CART']);

    // Новая версия без окон - у старой версии окна остаются (откат вернёт их)
    const v2 = await templates.save(s.id, saveTemplateSchema.parse({ forms: [form] }));
    expect(v2.template.popups).toEqual([]);
    expect((await templates.getVersion(s.id, v1.template.id)).popups).toHaveLength(2);
    await templates.activate(s.id, v1.template.id);

    const customer = await prisma.customer.create({ data: { first_name: 'x' } });
    const product = await prisma.product.create({ data: { name: 'Кросівки', price: 100 } });
    const order = await prisma.order.create({
      data: {
        originalId: '777',
        customerId: customer.id,
        supplierId: s.id,
        ttnMode: 'SUPPLIER_TTN',
        items: { create: [{ productId: product.id, quantity: 1, price: 100 }] }
      }
    });
    const p = await plan.buildPlan(order.id);
    expect(p.popups).toHaveLength(2);
    expect(p.popups[0]).toMatchObject({ name: 'Акция', selector: '.promo', closeSelector: '.promo .close', pageTypes: [] });
    expect(p.popups[1]).toMatchObject({ selectorType: 'XPATH', closeKey: 'Escape', pageTypes: ['CART'] });

    const t = await plan.reportMismatch(order.id, { popupId: p.popups[0]!.id, message: 'Кнопка закрытия не найдена' });
    expect(t.title).toContain('окно «Акция»');
    expect(t.massage).toContain('.promo .close'); // поле в исходной схеме называется massage
    expect(t.dedupeKey).toBe(`template:${s.id}:popup:${p.popups[0]!.id}`);
  });
});
