import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { HAS_TEST_DB } from './setup';

const { prisma } = await import('@/lib/prisma');
const templates = await import('@/modules/templates/templates.service');
const plan = await import('@/modules/templates/plan.service');
const { saveTemplateSchema } = await import('@/modules/templates/templates.schema');

describe('Шаблон: {{переменные}} в options', () => {
  it('неизвестная переменная в expect / check не даёт сохранить шаблон, {{vars.x}} - можно', () => {
    const dto = (sel: string) =>
      saveTemplateSchema.parse({
        forms: [
          {
            name: 'О',
            pageType: 'CHECKOUT',
            steps: [{ name: 'Шаг', action: 'CLICK', selector: '.a', options: { expect: { type: 'EXISTS', selector: sel } } }]
          }
        ]
      });
    expect(templates.semanticErrors(dto("//b[contains(., '{{delivery.cty}}')]")).join()).toContain('{{delivery.cty}}');
    expect(templates.semanticErrors(dto("//b[contains(., '{{delivery.city}}')]"))).toEqual([]);
    expect(templates.semanticErrors(dto("//b[contains(., '{{vars.total}}')]"))).toEqual([]);
  });
});

describe.skipIf(!HAS_TEST_DB)('План: подстановка в options (expect, check, сверка корзины, times)', () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE orders, order_items, customers, supplies, suppliers_templates RESTART IDENTITY CASCADE');
  });
  afterAll(() => prisma.$disconnect());

  it('значения заказа подставлены, {{vars.x}} оставлены исполнителю', async () => {
    const supplier = await prisma.supplier.create({ data: { name: 'П', code: 'P2' } });
    await templates.save(
      supplier.id,
      saveTemplateSchema.parse({
        forms: [
          {
            name: 'Оформление',
            pageType: 'CHECKOUT',
            steps: [
              {
                name: 'Город из списка', action: 'CLICK', selectorType: 'XPATH',
                selector: "(//li[contains(., '{{delivery.city}}')])[1]",
                options: { expect: { type: 'EXISTS', selectorType: 'XPATH', selector: "//span[contains(., '№{{delivery.branch}}')]", waitMs: 3000 } }
              },
              {
                name: 'Если есть', action: 'IF',
                options: { check: { type: 'EXISTS', selectorType: 'XPATH', selector: "//b[contains(., '{{order.crmId}}')]" } },
                steps: [{ name: 'Вложенный', action: 'CLICK', selector: '.x' }]
              },
              {
                name: 'Повтор', action: 'REPEAT',
                options: { mode: 'WHILE', check: { type: 'VAR', var: 'left', op: 'gt', value: '{{vars.min}}' }, maxIterations: 5 },
                steps: [{ name: 'Шаг', action: 'CLICK', selector: '.y' }]
              }
            ]
          }
        ]
      })
    );
    const customer = await prisma.customer.create({ data: { first_name: 'x' } });
    const order = await prisma.order.create({
      data: { originalId: '777', customerId: customer.id, supplierId: supplier.id, ttnMode: 'SUPPLIER_TTN', deliveryCity: 'Київ', deliveryBranch: '110' }
    });
    const steps = (await plan.buildPlan(order.id)).pages[0]!.steps!;
    expect(steps[0]!.selector).toBe("(//li[contains(., 'Київ')])[1]");
    expect((steps[0]!.options as { expect: { selector: string } }).expect.selector).toBe("//span[contains(., '№110')]");
    const ifBlock = steps[1] as unknown as { check: { selector: string }; options: { check: { selector: string } } };
    expect(ifBlock.check.selector).toBe("//b[contains(., '777')]");
    expect(ifBlock.options.check.selector).toBe("//b[contains(., '777')]");
    expect((steps[2]!.options as { check: { value: string } }).check.value).toBe('{{vars.min}}');
  });
});
