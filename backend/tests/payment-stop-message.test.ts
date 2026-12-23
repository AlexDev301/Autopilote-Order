import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { HAS_TEST_DB } from './setup';

const { prisma } = await import('@/lib/prisma');
const { buildPlan } = await import('@/modules/templates/plan.service');
const { saveTemplateSchema } = await import('@/modules/templates/templates.schema');
const templates = await import('@/modules/templates/templates.service');
const settings = await import('@/modules/settings/settings.service');

describe.skipIf(!HAS_TEST_DB)('Opt-Drop, сообщение о способе оплаты', () => {
  const legacy = 'ОШИБКА: Способ оплаты не Післяплата';
  const stop = { action: 'WAIT_FOR', selector: '#autoorder-stop-order', options: { failReason: 'OTHER' } };
  const delivery = 'ОШИБКА: Способ доставки не Нова пошта и не Укрпошта';

  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE orders, order_items, customers, supplies, suppliers_templates, payment_methods, app_settings RESTART IDENTITY CASCADE'
    );
    settings.invalidateCache();
    await settings.update('methodGroups', { payment: [{ key: 'unpaid', name: 'Наложка', crmIds: [3] }] });
  });
  afterAll(() => prisma.$disconnect());

  async function setup(urlPattern = 'https://account.opt-drop.com/products', marked = false) {
    const supplier = await prisma.supplier.create({ data: { name: 'Поставщик', ttnMode: 'BOTH' } });
    await templates.save(supplier.id, saveTemplateSchema.parse({
      forms: [{
        name: 'Корзина', pageType: 'OTHER', urlPattern, steps: [
          { name: 'Способ оплаты не Післяплата', action: 'IF', options: { when: { payment: ['group:unpaid'], not: true } },
            steps: [marked ? { ...stop, name: 'Проверка', options: { failReason: 'PAYMENT_METHOD_MISMATCH' } } : { ...stop, name: legacy }] },
          { ...stop, name: delivery }
        ]
      }]
    }));
    const customer = await prisma.customer.create({ data: { first_name: 'test' } });
    const order = await prisma.order.create({
      data: { originalId: '123', supplierId: supplier.id, customerId: customer.id, ttnMode: 'SUPPLIER_TTN' }
    });
    return async (name?: string, crmId = 1, ttnMode: 'OWN_TTN' | 'SUPPLIER_TTN' = 'SUPPLIER_TTN') => {
      const method = name ? await prisma.paymentMethod.create({ data: { name, crmId } }) : null;
      await prisma.order.update({ where: { id: order.id }, data: { paymentMethodId: method?.id ?? null, ttnMode } });
      return (await buildPlan(order.id)).pages[0]!.steps!.map(s => s.name);
    };
  }

  it('показывает метод из текущего заказа и сохраняет другие сообщения и условия', async () => {
    const names = await setup();
    expect(await names('Оплата карткою')).toEqual(['Для способа оплаты «Оплата карткою» нужно указать свою ТТН в CRM.', delivery]);
    expect(await names('Пром-оплата', 2)).toEqual(['Для способа оплаты «Пром-оплата» нужно указать свою ТТН в CRM.', delivery]);
    expect(await names('Післяплата', 3)).toEqual([delivery]);
  });

  it('не придумывает способ оплаты, если справочник не содержит его', async () => {
    const names = await setup();
    expect((await names())[0]).toContain('Не удалось определить способ оплаты');
  });

  it('не меняет тексты для собственной ТТН', async () => {
    const own = await setup();
    expect(await own('Оплата', 4, 'OWN_TTN')).toEqual([legacy, delivery]);
  });

  it('метка не зависит от адреса и имени шага, не затрагивает наложку', async () => {
    const names = await setup('https://other.example/products', true);
    expect(await names('Картка')).toEqual(['Для способа оплаты «Картка» нужно указать свою ТТН в CRM.', delivery]);
    expect(await names('Післяплата', 3)).toEqual([delivery]);
    expect((await names())[0]).toContain('Не удалось определить способ оплаты');
    expect((await names('Картка', 4, 'OWN_TTN'))[0]).not.toContain('указать свою ТТН');
  });

  it('запрещает безусловную метку и метку на кнопке', () => {
    const marked = { ...stop, name: 'Тест', options: { failReason: 'PAYMENT_METHOD_MISMATCH' } };
    const valid = (step: unknown) => saveTemplateSchema.safeParse({ forms: [{ name: 'Сайт', pageType: 'OTHER', steps: [step] }] }).success;
    const guard = { name: 'Условие', action: 'IF', options: { when: { payment: ['group:unpaid'], not: true } } };
    expect(valid(marked)).toBe(false);
    expect(valid({ ...guard, steps: [{ ...marked, action: 'CLICK' }] })).toBe(false);
    expect(valid({ ...guard, steps: [marked] })).toBe(true);
  });

  it('оставляет сообщение другого сайта без изменений', async () => {
    const other = await setup('https://other.example/products');
    expect(await other('Картка')).toEqual([legacy, delivery]);
  });
});
