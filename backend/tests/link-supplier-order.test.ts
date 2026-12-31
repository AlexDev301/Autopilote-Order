import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAS_TEST_DB } from './setup';
import { prisma } from '@/lib/prisma';
import { encrypt } from '@/lib/crypto';
import { manualAction, manualChange } from '@/modules/orders/manual-actions';
import { claimNext, retry } from '@/modules/orders/orders.service';
import { claim } from '@/modules/orders/checks.service';
import { runSupplier } from '@/modules/suppliers/api/api-monitor.service';
import { save } from '@/modules/templates/templates.service';
import { saveTemplateSchema } from '@/modules/templates/templates.schema';
import { buildPlan } from '@/modules/templates/plan.service';
import { readFileSync } from 'node:fs';

const admin = { userId: 9, role: 'ADMIN' };
const runner = { type: 'apiKey' as const, apiKeyId: 1, prefix: 'ao_example', name: 'test', scopes: ['*'] };
const link = (o: { updatedAt: Date; supplierId: number | null }, number = '№ 48665367') =>
  manualAction.parse({
    action: 'LINK',
    updatedAt: o.updatedAt.toISOString(),
    supplierId: o.supplierId,
    supplierOrderId: number
  });

describe.skipIf(!HAS_TEST_DB)('Ручная привязка и точный артикул', () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE orders, customers, products, supplies, suppliers_templates, supplier_statuses, tickets, crm_outbox, app_settings RESTART IDENTITY CASCADE'
    );
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(() => prisma.$disconnect());
  async function setup(api = true) {
    const s = await prisma.supplier.create({
      data: {
        name: 'Drop',
        apiMonitor: api,
        apiProvider: api ? 'opt-drop' : null,
        apiToken: api ? encrypt('test') : null,
        ttnWaitHours: 48,
        skuSuffix: '(OD)'
      }
    });
    const c = await prisma.customer.create({ data: { first_name: 'Example' } });
    const o = await prisma.order.create({
      data: {
        supplierId: s.id,
        originalId: '501',
        customerId: c.id,
        taskStatus: 'FAILED',
        placementUncertain: true,
        errorMessage: 'Сбой',
        failReason: 'OTHER',
        autoOrder: true,
        ttnMode: 'SUPPLIER_TTN'
      }
    });
    return { s, o };
  }
  it('из ошибки в мониторинг API без оформления, повторной оплаты или статуса размещения', async () => {
    const { s, o } = await setup();
    const fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            status: 'success',
            message: '',
            not_found: [],
            data: [
              {
                id: 48665367,
                number: 48665367,
                status: 'sent',
                delivery: { id: 1, alias: 'newPost', ttn: '20450123456789' }
              }
            ]
          }),
          { headers: { 'Content-Type': 'application/json' } }
        )
      );
    vi.stubGlobal('fetch', fetch);
    await manualChange(o.id, link(o), admin);
    const updated = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(updated).toMatchObject({
      supplierOrderId: '48665367',
      taskStatus: 'WAITING_TTN',
      placementUncertain: false,
      retryAt: null,
      claimToken: null,
      errorMessage: null,
      failReason: null,
      supplierCharged: null,
      manualTaskChange: { action: 'LINK', userId: 9 }
    });
    expect(updated.ttnDeadline!.getTime() - updated.placedAt!.getTime()).toBe(48 * 3600000);
    expect(await prisma.crmOutbox.count()).toBe(0);
    expect(await claimNext({}, runner)).toBeNull();
    expect(await claim({}, runner)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(await runSupplier(s.id)).toMatchObject({ checked: 1, ttn: 1 });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await prisma.order.findUnique({ where: { id: o.id } })).toMatchObject({
      supplierStatus: 'Відправлений',
      deliveryNumber: '20450123456789'
    });
    await expect(retry(o.id, false, admin)).rejects.toThrow();
  });
  it('задание с ТТН исключается из выдачи и сразу доступно для проверки шаблоном', async () => {
    const { s, o } = await setup(false);
    const ready = await prisma.order.update({
      where: { id: o.id },
      data: { taskStatus: 'NEW', placementUncertain: false, deliveryNumber: '20451234567890', ttnMode: 'OWN_TTN' }
    });
    await expect(manualChange(o.id, link(ready), admin)).rejects.toThrow(/настройте API/);
    await save(
      s.id,
      saveTemplateSchema.parse({
        name: 'Статус',
        kind: 'STATUS',
        forms: [
          {
            name: 'Заказ',
            pageType: 'OTHER',
            urlPattern: 'https://example.test/order/{{order.supplierOrderId}}',
            steps: [{ name: 'Статус', action: 'READ', fieldKey: 'supplierStatus', selector: '.status' }]
          }
        ]
      })
    );
    await manualChange(o.id, link(ready, 'AB-12'), admin);
    expect(await claimNext({}, runner)).toBeNull();
    expect(await claim({}, runner)).toMatchObject({
      kind: 'STATUS',
      order: { supplierOrderId: 'AB-12', taskStatus: 'COMPLETED' }
    });
    expect(await prisma.order.findUnique({ where: { id: o.id } })).toMatchObject({
      deliveryNumber: '20451234567890',
      ttnDeadline: null
    });
  });
  it('отклоняет чужого поставщика, неверный номер, старую версию, активное задание и отказ', async () => {
    const { s, o } = await setup();
    expect(() => link(o, '../abc')).toThrow();
    await expect(manualChange(o.id, link(o, '12-34'), admin)).rejects.toThrow();
    await expect(manualChange(o.id, link(o), { role: 'OPERATOR', userId: 3 })).rejects.toThrow();
    await expect(manualChange(o.id, link({ ...o, supplierId: s.id + 1 }), admin)).rejects.toThrow();
    await expect(manualChange(o.id, link({ ...o, updatedAt: new Date(0) }), admin)).rejects.toThrow();
    for (const taskStatus of ['PROCESSING', 'CANCELED', 'OWN_STOCK', 'FAILED'] as const) {
      const current = await prisma.order.update({
        where: { id: o.id },
        data: { taskStatus, refusedAt: taskStatus === 'FAILED' ? new Date() : null }
      });
      await expect(manualChange(o.id, link(current), admin)).rejects.toThrow();
    }
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).supplierOrderId).toBeNull();
  });
  it('две одновременные привязки одного номера сохраняют только одну связь', async () => {
    const { s, o } = await setup();
    const b = await prisma.order.create({ data: { customerId: o.customerId, supplierId: s.id, originalId: '502' } });
    const results = await Promise.allSettled([
      manualChange(o.id, link(o), admin),
      manualChange(b.id, link(b, '48665367'), admin)
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const saved = await prisma.order.findFirstOrThrow({ where: { supplierOrderId: '48665367' } });
    await expect(manualChange(saved.id, link(saved, '12345678'), admin)).rejects.toThrow(/уже привязан/);
    expect(await prisma.order.count({ where: { supplierOrderId: '48665367' } })).toBe(1);
  });
  for (const name of ['opt-drop-own-ttn-pdf-precheck', 'opt-drop-supplier-ttn-marketplace']) {
    it('импорт и план для двух артикулов ' + name, async () => {
      const { o, s } = await setup();
      const own = name.includes('own');
      await save(s.id, saveTemplateSchema.parse(JSON.parse(readFileSync('../templates/' + name + '.json', 'utf8'))));
      for (const sku of ['X8 (OD)', 'X8/1 (OD)']) {
        const product = await prisma.product.create({ data: { name: 'Товар', article: sku, price: 100 } });
        await prisma.orderItem.create({ data: { orderId: o.id, productId: product.id, sku, quantity: 1, price: 100 } });
      }
      await prisma.order.update({
        where: { id: o.id },
        data: {
          ttnMode: own ? 'OWN_TTN' : 'SUPPLIER_TTN',
          ttnFileRequired: own,
          deliveryNumber: own ? '20451234567890' : null
        }
      });
      const plan = await buildPlan(o.id);
      const product = plan.pages.find((p) => p.pageType === 'PRODUCT')!;
      if (!('items' in product)) throw new Error('no product steps');
      expect(product.items).toHaveLength(2);
      for (const item of product.items) {
        const [guard, click, verify] = item.steps;
        expect(guard!.selector).toContain('product-card__meta');
        expect(click!.selector).toBe(guard!.selector);
        expect(click!.selector).toContain("'" + item.search.query + "'");
        expect(verify!.selector).toContain('product-summary__article');
        expect(verify!.selector).not.toContain('{{');
        expect(item.search.query).not.toContain('(OD)');
      }
    });
  }
});
