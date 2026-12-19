import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { HAS_TEST_DB } from './setup';

const { prisma } = await import('@/lib/prisma');
const templates = await import('@/modules/templates/templates.service');
const plan = await import('@/modules/templates/plan.service');
const { popupSchema, saveTemplateSchema, stepSchema } = await import('@/modules/templates/templates.schema');

describe('Шаг: пауза, попытки, проверка успеха', () => {
  const ok = (s: unknown) => stepSchema.safeParse(s);
  it('по умолчанию: без паузы, одна попытка, 1 с между попытками; у проверок блоков ожидание 0', () => {
    const r = ok({ name: 'x', action: 'CLICK', selector: 'a' });
    expect(r.data).toMatchObject({ waitBeforeMs: 0, attempts: 1, retryDelayMs: 1000 });
    const rep = ok({ name: 'R', action: 'REPEAT', options: { mode: 'UNTIL', check: { type: 'NOT_EXISTS', selector: '.x' } }, steps: [{ name: 'y', action: 'CLICK', selector: 'b' }] });
    expect((rep.data as { options: { check: { waitMs: number } } }).options.check.waitMs).toBe(0);
  });
  it('нажать до 5 раз с паузой 2 с, пока не появится корзина; ожидание у IF', () => {
    const r = ok({
      name: 'В корзину', action: 'CLICK', selector: '.buy', waitBeforeMs: 500, attempts: 5, retryDelayMs: 2000,
      options: { expect: { type: 'EXISTS', selector: '.cart-count', waitMs: 3000 } }
    });
    expect(r.success).toBe(true);
    expect((r.data as { options: { expect: { op: string } } }).options.expect.op).toBe('eq');
    expect(ok({ name: 'IF', action: 'IF', options: { check: { type: 'EXISTS', selector: '.promo', waitMs: 5000 } }, steps: [{ name: 'y', action: 'CLICK', selector: 'b' }] }).success).toBe(true);
  });
  it('блоки: пауза до и после блока', () => {
    const r = ok({
      name: 'Очистить', action: 'REPEAT', waitBeforeMs: 1500, waitAfterMs: 800,
      options: { mode: 'TIMES', times: 2 }, steps: [{ name: 'y', action: 'CLICK', selector: 'b' }]
    });
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({ waitBeforeMs: 1500, waitAfterMs: 800, attempts: 1 });
  });
  it('окна: ожидание появления, по умолчанию 0; лимит 60 с', () => {
    const base = { name: 'Баннер', selector: '.promo', closeSelector: '.promo .x' };
    expect(popupSchema.parse(base).appearTimeoutMs).toBe(0);
    expect(popupSchema.parse({ ...base, appearTimeoutMs: 5000 }).appearTimeoutMs).toBe(5000);
    expect(popupSchema.safeParse({ ...base, appearTimeoutMs: 61_000 }).success).toBe(false);
  });
  it('ошибки: лимиты, неверная проверка, повторы у блока', () => {
    expect(ok({ name: 'x', action: 'CLICK', selector: 'a', attempts: 0 }).success).toBe(false);
    expect(ok({ name: 'x', action: 'CLICK', selector: 'a', attempts: 21 }).success).toBe(false);
    expect(ok({ name: 'x', action: 'CLICK', selector: 'a', retryDelayMs: 61_000 }).success).toBe(false);
    const bad = ok({ name: 'x', action: 'CLICK', selector: 'a', options: { expect: { type: 'EXISTS' } } });
    expect(bad.success).toBe(false);
    expect(JSON.stringify(bad.error?.issues)).toContain('expect');
    expect(ok({ name: 'R', action: 'IF', attempts: 3, options: { check: { type: 'EXISTS', selector: '.x' } }, steps: [{ name: 'y', action: 'CLICK', selector: 'b' }] }).success).toBe(false);
    expect(ok({ name: 'R', action: 'IF', options: { check: { type: 'EXISTS', selector: '.x' }, expect: { type: 'EXISTS', selector: '.y' } }, steps: [{ name: 'y', action: 'CLICK', selector: 'b' }] }).success).toBe(false);
  });
});

describe.skipIf(!HAS_TEST_DB)('Шаг: попытки сохраняются и уходят в план BAS', () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE orders, order_items, customers, supplies, suppliers_templates RESTART IDENTITY CASCADE');
  });
  afterAll(() => prisma.$disconnect());

  it('сохранение, чтение и план', async () => {
    const supplier = await prisma.supplier.create({ data: { name: 'П', code: 'P1' } });
    await templates.save(
      supplier.id,
      saveTemplateSchema.parse({
        forms: [
          {
            name: 'Корзина',
            pageType: 'CART',
            steps: [
              {
                name: 'Оформить', action: 'CLICK', selector: '#checkout', waitBeforeMs: 300, attempts: 3, retryDelayMs: 1500,
                options: { expect: { type: 'NOT_EXISTS', selector: '#checkout', waitMs: 4000 } }
              },
              {
                name: 'Блок', action: 'REPEAT', waitBeforeMs: 1000, waitAfterMs: 500,
                options: { mode: 'TIMES', times: 1 }, steps: [{ name: 'Вложенный', action: 'CLICK', selector: '.x' }]
              }
            ]
          }
        ],
        popups: [{ name: 'Баннер', selector: '.promo', closeSelector: '.promo .x', appearTimeoutMs: 4000 }]
      })
    );
    const stored = (await templates.getActive(supplier.id)).template!;
    expect(stored.forms[0]!.steps[0]).toMatchObject({ waitBeforeMs: 300, attempts: 3, retryDelayMs: 1500 });
    const customer = await prisma.customer.create({ data: { first_name: 'x' } });
    const order = await prisma.order.create({ data: { originalId: '1', customerId: customer.id, supplierId: supplier.id, ttnMode: 'SUPPLIER_TTN' } });
    const p = await plan.buildPlan(order.id);
    const step = p.pages[0]!.steps![0]!;
    expect(step).toMatchObject({ waitBeforeMs: 300, attempts: 3, retryDelayMs: 1500 });
    expect((step.options as { expect: { waitMs: number } }).expect.waitMs).toBe(4000);
    expect(p.pages[0]!.steps![1]).toMatchObject({ action: 'REPEAT', waitBeforeMs: 1000, waitAfterMs: 500 });
    expect(p.popups[0]).toMatchObject({ appearTimeoutMs: 4000, waitAfterMs: 300 });
    expect(stored.popups[0]).toMatchObject({ appearTimeoutMs: 4000 });
  });
});
