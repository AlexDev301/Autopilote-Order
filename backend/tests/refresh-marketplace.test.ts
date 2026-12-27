import { readFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { HAS_TEST_DB } from './setup';
const { prisma } = await import('@/lib/prisma');
const sync = await import('@/modules/crm/crm-sync.service');
const { mapOrder } = await import('@/modules/crm/salesdrive/salesdrive.mapper');
const { sdOrderSchema } = await import('@/modules/crm/salesdrive/salesdrive.types');
const orders = await import('@/modules/orders/orders.service');
const { listOrdersQuerySchema } = await import('@/modules/orders/orders.schema');
const { filterOptions } = await import('@/modules/suppliers/supplier-statuses.service');
const { claimProbe, reportProbe } = await import('@/modules/suppliers/balance-probe');
const { setCredentials } = await import('@/modules/suppliers/suppliers.service');
const { getCatalog, saveCatalog, parseSites } = await import('@/modules/crm/sites');
const { fieldNames, mappingSchema, resolveMarketplace, resolveSite, saveMapping } = await import('@/modules/suppliers/marketplace');
const { saveTemplateSchema } = await import('@/modules/templates/templates.schema');
const { save } = await import('@/modules/templates/templates.service');
const { buildPlan } = await import('@/modules/templates/plan.service');
const { encryptJson } = await import('@/lib/crypto');
const config = mappingSchema.parse({
  sites: [
    { site: 'Shop A', marketplace: 'Prom' },
    { site: 'b', marketplace: 'Rozetka' }
  ],
  promotions: ['Доставка акція']
});
const fields = fieldNames();
const payload = { [fields.site]: ' shop   A ', [fields.promotion]: [{ name: 'Доставка Акція' }], [fields.externalId]: '000123' };

it('exact labels, unique site, no fallback to CRM order id', () => {
  expect(resolveMarketplace(config, payload)).toEqual({ name: 'Prom', externalId: '000123' });
  expect(resolveMarketplace(config, { ...payload, [fields.site]: { value: 1, text: 'Shop A' } })).toMatchObject({ name: 'Prom' });
  expect(resolveMarketplace(config, { ...payload, [fields.site]: 'B' })).toMatchObject({ name: 'Rozetka' });
  expect(resolveMarketplace(config, { ...payload, [fields.promotion]: 'Безкоштовна доставка акція' })).toBeNull();
  expect(resolveMarketplace(config, { ...payload, [fields.site]: 'other' })).toHaveProperty('error');
  expect(resolveMarketplace(config, { ...payload, [fields.externalId]: null, id: 9 })).toHaveProperty('error');
  expect(
    mappingSchema.safeParse({ ...config, sites: [...config.sites, { site: 'SHOP a', marketplace: 'Rozetka' }] }).success
  ).toBe(false);
});
const marketPayload = { [fields.site]: 117, [fields.promotion]: 'SMART', [fields.externalId]: '000708' };
const site = { id: '117', name: 'Test (Rozetka)', marketplace: 'Rozetka', active: true };
const link = mappingSchema.parse({ sites: [], promotions: ['smart'], links: [{ marketplace: 'Rozetka' }] });

it('извлекает только options заданного поля, ошибки импорта и дубли не портят справочник', () => {
  const row = { value: 117, text: 'Store', active: 1, extra: 123 };
  const meta = (options: object[]) => ({ fields: { shop: { options } } });
  expect(parseSites(meta([row, row, { value: '12', text: 'Old', active: '0' }]), 'shop')).toEqual([
    { id: '117', name: 'Store', active: true, marketplace: '' },
    { id: '12', name: 'Old', active: false, marketplace: '' }
  ]);
  expect(() => parseSites(meta([row]), 'other')).toThrow();
  expect(() => parseSites(meta([]), 'shop')).toThrow();
  expect(() => parseSites(meta([row, { ...row, text: 'Other' }]), 'shop')).toThrow();
});

it('числовой ID, глобальный сайт, ограничения и исключения поставщика', () => {
  const catalog = [site, { ...site, id: '28', name: '117', marketplace: 'Prom' }];
  const source = resolveSite(catalog, marketPayload);
  expect(source?.site).toEqual(site);
  expect(resolveSite(catalog, { [fields.site]: { value: '117', text: 'Other' } })?.site).toEqual(site);
  expect(resolveSite(catalog, { [fields.site]: [117, 28] })).toBeNull();
  expect(resolveMarketplace(link, marketPayload, source)).toEqual({ name: 'Rozetka', externalId: '000708' });
  expect(resolveMarketplace({ ...link, links: [] }, marketPayload, source)).toHaveProperty('error');
  expect(resolveMarketplace({ ...link, promotions: [] }, marketPayload, source)).toBeNull();
  const old = mappingSchema.parse({ sites: [{ site: site.name, marketplace: 'Prom' }], promotions: ['SMART'] });
  expect(resolveMarketplace(old, marketPayload, source)).toMatchObject({ name: 'Prom' });
  expect(resolveMarketplace(link, { ...marketPayload, [fields.externalId]: '' }, source)).toHaveProperty('error');
  expect(resolveMarketplace(link, marketPayload, resolveSite([catalog[1]], marketPayload))).toHaveProperty('error');
});

const initial = {
  id: 123,
  avtozamovlenna_2: 1,
  updateAt: '2026-12-23 12:01:12',
  products: [
    { productId: 1, text: 'A', amount: 1, price: 32, sku: 'a' },
    { productId: 2, text: 'B', amount: 2, price: 34, sku: 'b' }
  ]
};
const edited = { ...initial, products: [{ productId: 1, text: 'New', sku: 'a', price: 44, amount: 3 }] };
const apply = (raw: unknown, force = true) => sync.upsertOrder(mapOrder(sdOrderSchema.parse(raw)), raw, { force });
describe.skipIf(!HAS_TEST_DB)('Обновление, статусы, OptDrop', () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE orders, order_items, products, customers, supplies, suppliers_templates, crm_outbox, tickets, app_settings, crm_sync_state RESTART IDENTITY CASCADE'
    );
  });
  afterAll(() => prisma.$disconnect());
  it('обновляет FAILED после фоновой синхронизации той же версии без повтора', async () => {
    const id = (await apply(initial)).orderId!;
    await prisma.order.update({
      where: { id },
      data: { taskStatus: 'FAILED', attempts: 2, errorMessage: 'Нет товара', failReason: 'OUT_OF_STOCK' }
    });
    const update = { ...edited, updateAt: '2026-12-23 12:01:13' };
    await apply(update, false);
    expect((await orders.getById(id)).items).toHaveLength(2);
    expect((await apply(update)).itemsUpdated).toBe(true);
    const o = await orders.getById(id);
    expect(o).toMatchObject({
      taskStatus: 'FAILED',
      attempts: 2,
      errorMessage: 'Нет товара',
      failReason: 'OUT_OF_STOCK',
      items: [{ name: 'New', quantity: 3 }]
    });
    expect(Number(o.items[0]!.price)).toBe(44);
    await expect(apply({ ...update, products: null })).rejects.toThrow(/CRM не вернула товары/);
    expect((await orders.getById(id)).items).toHaveLength(1);
  });
  it.each([{ placedAt: new Date() }, { supplierOrderId: 'NN' }, { placementUncertain: true }, { supplierCharged: 25 }])(
    'защита старого заказа %j',
    async (guard) => {
      const id = (await apply(initial)).orderId!;
      await prisma.order.update({ where: { id }, data: { taskStatus: 'FAILED', ...guard } });
      expect((await apply(edited)).itemsUpdated).not.toBe(true);
      expect((await orders.getById(id)).items).toHaveLength(2);
    }
  );
  it('фильтрует одинаковые коды по поставщику и сохраняет поиск', async () => {
    const a = await prisma.supplier.create({ data: { name: 'A' } });
    const b = await prisma.supplier.create({ data: { name: 'B' } });
    for (const s of [a, b]) {
      await prisma.supplierStatus.create({ data: { supplierId: s.id, key: 'same', name: 'Same', code: 'Same' } });
      await prisma.order.create({
        data: {
          originalId: String(s.id),
          supplier: { connect: { id: s.id } },
          supplierStatusCode: 'same',
          customer: { create: { first_name: 'x' } }
        }
      });
    }
    expect(await filterOptions()).toHaveLength(2);
    const options = await filterOptions(a.id);
    expect(options).toHaveLength(1);
    const query = { supplierStatusIds: String(options[0]!.id) };
    expect((await orders.list(listOrdersQuerySchema.parse(query))).items).toMatchObject([{ supplierId: a.id }]);
    expect((await orders.list(listOrdersQuerySchema.parse({ ...query, supplierId: b.id }))).total).toBe(0);
    expect((await orders.list(listOrdersQuerySchema.parse({ ...query, search: String(b.id) }))).total).toBe(0);
  });
  async function fixture() {
    const s = await prisma.supplier.create({
      data: { name: 'Drop', trackBalance: true, paymentMode: 'BALANCE', balance: 700, balanceAt: new Date() }
    });
    await setCredentials(s.id, { login: 'test', password: 'test' });
    for (const file of ['supplier-ttn-marketplace', 'own-ttn-pdf-precheck']) {
      const dto = saveTemplateSchema.parse(
        JSON.parse(readFileSync(new URL('../../templates/opt-drop-' + file + '.json', import.meta.url), 'utf8'))
      );
      await save(s.id, dto);
    }
    const id = (await apply(initial)).orderId!;
    await prisma.order.update({
      where: { id },
      data: { supplierId: s.id, ttnMode: 'SUPPLIER_TTN', crmPayload: encryptJson(payload) }
    });
    await prisma.orderItem.updateMany({ where: { orderId: id }, data: { purchasePrice: 100, purchaseCheckedAt: new Date() } });
    return { id, sid: s.id };
  }
  it('единый справочник для плана, защита от перезаписи и отдельная настройка ID', async () => {
    const { id, sid } = await fixture();
    const first = { ...await getCatalog(), sites: [site] };
    const saved = await saveCatalog(first, 1);
    await expect(saveCatalog(first, 2)).rejects.toMatchObject({ status: 409 });
    const updated = await saveCatalog(saved, 1);
    await expect(saveCatalog(saved, 2)).rejects.toMatchObject({ status: 409 });
    expect(await getCatalog()).toEqual(updated);
    await saveMapping(sid, link, 1);
    await prisma.order.update({ where: { id }, data: { crmPayload: encryptJson(marketPayload) } });
    const steps = async () => (await buildPlan(id)).pages.flatMap(p => p.steps ?? []);
    expect(await steps()).toContainEqual(expect.objectContaining({ action: 'FILL', value: '000708' }));
    await prisma.order.update({ where: { id }, data: { crmPayload: encryptJson({ ...marketPayload, [fields.externalId]: '' }) } });
    expect((await steps()).some(s => s.fieldKey === 'marketplaceError')).toBe(true);
    await saveMapping(sid, { ...link, links: [{ marketplace: 'Rozetka', supplierName: 'Shop', requireExternalId: false }] }, 1);
    const plan = await steps();
    expect(plan.some(s => s.selector.includes('Shop'))).toBe(true);
    expect(plan.some(s => s.fieldKey === 'marketplaceError' || s.selector.includes('Ід замовлення'))).toBe(false);
  });
  it('условные шаги только для акции и ТТН поставщика, обычная наложка не ждёт баланс', async () => {
    const { id, sid } = await fixture();
    await saveMapping(sid, config, 1);
    const steps = async () => (await buildPlan(id)).pages.flatMap((p) => p.steps ?? []);
    expect(await steps()).toEqual(expect.arrayContaining([expect.objectContaining({ value: '000123', action: 'FILL' })]));
    await prisma.order.update({ where: { id }, data: { crmPayload: encryptJson({ ...payload, [fields.externalId]: null }) } });
    expect((await steps()).some((s) => s.fieldKey === 'marketplaceError')).toBe(true);
    await prisma.order.update({ where: { id }, data: { crmPayload: encryptJson({ ...payload, [fields.promotion]: 'Другая' }) } });
    expect((await steps()).some((s) => s.value === '000123' || s.fieldKey === 'marketplaceError')).toBe(false);
    expect((await orders.claimNext({ supplierId: sid }, undefined))?.id).toBe(id);
  });
  it('сверка одноразовая, низкий остаток блокирует выдачу и не расходует попытку', async () => {
    const { id, sid } = await fixture();
    await saveMapping(sid, config, 1);
    await prisma.order.update({
      where: { id },
      data: { ttnMode: 'OWN_TTN', deliveryNumber: '12345', ttnFileRequired: true, ttnFileKey: 'test.pdf' }
    });
    expect(JSON.stringify((await buildPlan(id)).pages)).not.toContain('000123');
    const take = () => orders.claimNext({ supplierId: sid }, undefined);
    expect(await take()).toBeNull();
    const p = (await claimProbe(1, sid))!;
    expect(p.plan.pages.at(-1)?.url).toBe('https://account.opt-drop.com/finances');
    expect(await take()).toBeNull();
    await reportProbe(1, sid, p.token, '299.99');
    expect(await take()).toBeNull();
    expect(await claimProbe(1, sid)).toBeNull();
    expect(await orders.getById(id)).toMatchObject({ taskStatus: 'NEW', attempts: 0, balanceWait: 'Ожидание пополнения' });
    await prisma.supplier.update({ where: { id: sid }, data: { balanceProbeAt: null, balanceAt: null } });
    const again = (await claimProbe(1, sid))!;
    await reportProbe(1, sid, again.token, '300.00');
    expect((await take())?.id).toBe(id);
    expect((await prisma.supplier.findUniqueOrThrow({ where: { id: sid } })).balanceAt).toBeNull();
  });
});
