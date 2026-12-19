import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { HAS_TEST_DB } from './setup';

// Импорты модулей - после setup (env задан)
const { prisma } = await import('@/lib/prisma');
const sync = await import('@/modules/crm/crm-sync.service');
const suppliers = await import('@/modules/suppliers/suppliers.service');
const orders = await import('@/modules/orders/orders.service');
const templates = await import('@/modules/templates/templates.service');
const { mapOrder } = await import('@/modules/crm/salesdrive/salesdrive.mapper');
const { sdOrderSchema } = await import('@/modules/crm/salesdrive/salesdrive.types');
const { policyFromSupplier, describeSupplierPolicy } = await import('@/modules/orders/ttn-policy');
const { saveTemplateSchema } = await import('@/modules/templates/templates.schema');

// ttn - номер ТТН в заявке (null - ТТН нет); supplierTTN - чекбокс CRM (на вариант не влияет)
const raw = (id: number, ttn: string | null, updateAt = '2026-12-13 10:00:00', supplierTTN: unknown = 0) => ({
  id,
  statusId: 2,
  updateAt,
  avtozamovlenna_2: 1,
  supplierTTN,
  ord_delivery_data: [{ trackingNumber: ttn }],
  products: [{ productId: 55, text: 'Кросівки', amount: 1, price: 100, postacalnik: 94 }]
});

describe('Режим «оба варианта» (без БД)', () => {
  it('BOTH: вариант по наличию ТТН, PDF - только при нашей ТТН', () => {
    const both = { ttnMode: 'BOTH' as const, ttnFileRequired: true };
    expect(policyFromSupplier(both, false)).toEqual({ ttnMode: 'SUPPLIER_TTN', ttnFileRequired: false });
    expect(policyFromSupplier(both, true)).toEqual({ ttnMode: 'OWN_TTN', ttnFileRequired: true });
    expect(describeSupplierPolicy(both)).toMatch(/оба варианта/);
  });
  it('у поставщика с одним вариантом наличие ТТН не учитывается', () => {
    expect(policyFromSupplier({ ttnMode: 'OWN_TTN', ttnFileRequired: false }, false).ttnMode).toBe('OWN_TTN');
    expect(policyFromSupplier({ ttnMode: 'SUPPLIER_TTN', ttnFileRequired: false }, true).ttnMode).toBe('SUPPLIER_TTN');
  });
  it('поле supplierTTN читается из заявки', () => {
    const m = (v: unknown) => mapOrder(sdOrderSchema.parse(raw(1, null, undefined, v))).supplierTtn;
    expect(m(1)).toBe(true);
    expect(m('1')).toBe(true);
    expect(m(0)).toBe(false);
    expect(m(undefined)).toBe(false);
  });
});

describe.skipIf(!HAS_TEST_DB)('Режим «оба варианта» (БД)', () => {
  beforeEach(() =>
    prisma.$executeRawUnsafe(
      'TRUNCATE orders, order_items, products, customers, supplies, suppliers_templates, crm_outbox, tickets RESTART IDENTITY CASCADE'
    )
  );
  afterAll(() => prisma.$disconnect());

  const upsert = async (r: unknown) => sync.upsertOrder(mapOrder(sdOrderSchema.parse(r)), r);
  // Поставщика из CRM сервис не берёт: назначаем, как это сделали бы база товаров или оператор
  const upsertFor = async (r: unknown, supplierId: number) => {
    const res = await upsert(r);
    await orders.update(res.orderId!, { supplierId }, { role: 'ADMIN' });
    return res;
  };

  it('нет ТТН - ТТН поставщика; ТТН появилась в очереди - по нашей ТТН; чекбокс CRM не влияет', async () => {
    const f = await prisma.supplier.create({ data: { name: 'Фортуна', ttnMode: 'BOTH', ttnFileRequired: true } });
    // Чекбокс «ТТН постачальника» не отмечен, но ТТН нет - вариант поставщика
    const r1 = await upsertFor(raw(501, null), f.id);
    let o = await prisma.order.findUniqueOrThrow({ where: { id: r1.orderId! } });
    expect(o).toMatchObject({ ttnMode: 'SUPPLIER_TTN', ttnFileRequired: false });

    await upsert(raw(501, '20450000000099', '2026-12-13 10:05:00', 1));
    o = await prisma.order.findUniqueOrThrow({ where: { id: r1.orderId! } });
    expect(o).toMatchObject({ ttnMode: 'OWN_TTN', ttnFileRequired: true, deliveryNumber: '20450000000099' });
  });

  it('с ТТН сразу по нашей ТТН; задание в работе не пересчитывается', async () => {
    const f = await prisma.supplier.create({ data: { name: 'Фортуна', ttnMode: 'BOTH' } });
    const r = await upsertFor(raw(502, '20450000000100', undefined, 1), f.id);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: r.orderId! } })).ttnMode).toBe('OWN_TTN');

    const r2 = await upsertFor(raw(503, null), f.id);
    await prisma.order.update({ where: { id: r2.orderId! }, data: { taskStatus: 'PROCESSING' } });
    await upsert(raw(503, '20450000000101', '2026-12-13 10:10:00'));
    expect((await prisma.order.findUniqueOrThrow({ where: { id: r2.orderId! } })).ttnMode).toBe('SUPPLIER_TTN');
  });

  it('у поставщика с одним вариантом появление ТТН не сбрасывает ручной режим задания', async () => {
    const f = await prisma.supplier.create({ data: { name: 'Фортуна', ttnMode: 'OWN_TTN' } });
    const r = await upsertFor(raw(504, null), f.id);
    await orders.update(r.orderId!, { ttnMode: 'SUPPLIER_TTN' }, { role: 'ADMIN' });
    await upsert(raw(504, '20450000000102', '2026-12-13 10:10:00'));
    expect((await prisma.order.findUniqueOrThrow({ where: { id: r.orderId! } })).ttnMode).toBe('SUPPLIER_TTN');
  });

  it('смена режима поставщика на BOTH пересчитывает задания в очереди по наличию ТТН', async () => {
    const s = await prisma.supplier.create({ data: { name: 'Фортуна', ttnMode: 'SUPPLIER_TTN' } });
    const a = await upsertFor(raw(601, null), s.id);
    const b = await upsertFor(raw(602, '20450000000103'), s.id);
    await suppliers.update(s.id, { ttnMode: 'BOTH', ttnFileRequired: true });
    const [oa, ob] = await Promise.all([
      prisma.order.findUniqueOrThrow({ where: { id: a.orderId! } }),
      prisma.order.findUniqueOrThrow({ where: { id: b.orderId! } })
    ]);
    expect(oa).toMatchObject({ ttnMode: 'SUPPLIER_TTN', ttnFileRequired: false });
    expect(ob).toMatchObject({ ttnMode: 'OWN_TTN', ttnFileRequired: true });
  });

  it('панель: смена поставщика на BOTH и ввод / удаление ТТН пересчитывают вариант', async () => {
    const f = await prisma.supplier.create({ data: { name: 'Фортуна', ttnMode: 'OWN_TTN' } });
    const both = await prisma.supplier.create({ data: { name: 'Ниягара', ttnMode: 'BOTH' } });
    const r = await upsertFor(raw(701, null), f.id);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: r.orderId! } })).ttnMode).toBe('OWN_TTN');
    let o = await orders.update(r.orderId!, { supplierId: both.id }, { role: 'ADMIN' });
    expect(o.ttnMode).toBe('SUPPLIER_TTN');
    o = await orders.update(r.orderId!, { deliveryNumber: '20450000000104' }, { role: 'ADMIN' });
    expect(o.ttnMode).toBe('OWN_TTN');
    o = await orders.update(r.orderId!, { deliveryNumber: null }, { role: 'ADMIN' });
    expect(o.ttnMode).toBe('SUPPLIER_TTN');
  });

  it('шаблон поставщика BOTH проверяется для обоих вариантов', async () => {
    const s = await prisma.supplier.create({ data: { name: 'Фортуна', crmId: 94, ttnMode: 'BOTH' } });
    const read = { name: 'Номер заказа', action: 'READ', selector: '#n', fieldKey: 'supplierOrderId' };
    const dto = (steps: unknown[]) =>
      saveTemplateSchema.parse({ searchStartUrl: 'https://s.test', forms: [{ name: 'Оформление', pageType: 'CHECKOUT', steps: [read, ...steps] }] });

    const bare = await templates.save(s.id, dto([]));
    expect(bare.warnings.some(w => w.startsWith('[по нашей ТТН]') && /ttn\.number/.test(w))).toBe(true);
    expect(bare.warnings.some(w => w.startsWith('[ТТН поставщика]') && /recipient/.test(w))).toBe(true);
    expect(bare.warnings.some(w => /шаги выбора варианта/.test(w))).toBe(true);

    const full = await templates.save(
      s.id,
      dto([
        { name: 'Своя ТТН', action: 'CLICK', selector: '#own', condition: 'OWN_TTN' },
        { name: 'Номер ТТН', action: 'FILL', selector: '#ttn', valueSource: 'ttn.number', condition: 'OWN_TTN' },
        { name: 'Доставка поставщиком', action: 'CLICK', selector: '#sup', condition: 'SUPPLIER_TTN' },
        { name: 'Фамилия', action: 'FILL', selector: '#ln', valueSource: 'recipient.lastName', condition: 'SUPPLIER_TTN' },
        { name: 'Город', action: 'FILL', selector: '#c', valueSource: 'delivery.city', condition: 'SUPPLIER_TTN' },
        { name: 'Количество', action: 'FILL', selector: 'tr:nth-child({{item.index}}) .qty', valueSource: 'item.quantity' },
        { name: 'Цена продажи', action: 'FILL', selector: 'tr:nth-child({{item.index}}) .price', valueSource: 'item.price', condition: 'SUPPLIER_TTN' },
        { name: 'ТТН поставщика', action: 'READ', selector: '#t', fieldKey: 'ttnNumber', condition: 'SUPPLIER_TTN' }
      ])
    );
    expect(full.warnings).toEqual([]);
  });
});
