import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { HAS_TEST_DB } from './setup';

// Импорты модулей - после setup (env задан)
const { prisma } = await import('@/lib/prisma');
const templates = await import('@/modules/templates/templates.service');
const plan = await import('@/modules/templates/plan.service');
const { saveTemplateSchema } = await import('@/modules/templates/templates.schema');

const read = { name: 'Номер заказа', action: 'READ', selector: '#n', fieldKey: 'supplierOrderId' };

/** Сценарий «по нашей ТТН»: вписываем номер ТТН */
const ownTtn = (extra: unknown[] = []) =>
  saveTemplateSchema.parse({
    appliesTo: 'OWN_TTN',
    searchStartUrl: 'https://s.test',
    forms: [
      {
        name: 'Оформление по нашей ТТН',
        pageType: 'CHECKOUT',
        steps: [
          { name: 'Количество', action: 'FILL', selector: '.row-{{item.index}} .qty', valueSource: 'item.quantity' },
          { name: 'Номер ТТН', action: 'FILL', selector: '#ttn', valueSource: 'ttn.number' },
          ...extra,
          read
        ]
      }
    ]
  });

/** Сценарий «ТТН поставщика»: адрес получателя, заказ без ТТН, потом читаем ТТН поставщика */
const supplierTtn = () =>
  saveTemplateSchema.parse({
    appliesTo: 'SUPPLIER_TTN',
    searchStartUrl: 'https://s.test',
    forms: [
      {
        name: 'Оформление без ТТН',
        pageType: 'CHECKOUT',
        steps: [
          { name: 'Фамилия', action: 'FILL', selector: '#ln', valueSource: 'recipient.lastName' },
          { name: 'Город', action: 'FILL', selector: '#c', valueSource: 'delivery.city' },
          { name: 'Количество', action: 'FILL', selector: 'tr:nth-child({{item.index}}) .qty', valueSource: 'item.quantity' },
          { name: 'Цена продажи', action: 'FILL', selector: 'tr:nth-child({{item.index}}) .price', valueSource: 'item.price', options: { format: 'int' } },
          read
        ]
      },
      { name: 'ТТН поставщика', pageType: 'TTN', steps: [{ name: 'ТТН', action: 'READ', selector: '#t', fieldKey: 'ttnNumber' }] }
    ]
  });

describe('Варианты шаблонов: выбор', () => {
  it('цепочка от точного варианта к универсальному', () => {
    expect(templates.variantChain('OWN_TTN', true)).toEqual(['OWN_TTN_FILE', 'OWN_TTN', 'ALWAYS']);
    expect(templates.variantChain('OWN_TTN', false)).toEqual(['OWN_TTN', 'ALWAYS']);
    expect(templates.variantChain('SUPPLIER_TTN', false)).toEqual(['SUPPLIER_TTN', 'ALWAYS']);
  });

  it('pickForMode: точный вариант важнее универсального, иначе - универсальный', () => {
    const active = [
      { id: 1, appliesTo: 'ALWAYS' as const },
      { id: 2, appliesTo: 'OWN_TTN' as const }
    ];
    expect(templates.pickForMode(active, 'OWN_TTN', true)?.id).toBe(2);
    expect(templates.pickForMode(active, 'SUPPLIER_TTN', false)?.id).toBe(1);
    expect(templates.pickForMode([{ id: 2, appliesTo: 'OWN_TTN' as const }], 'SUPPLIER_TTN', false)).toBeNull();
  });

  it('appliesTo по умолчанию - универсальный (старые клиенты API работают как раньше)', () => {
    expect(saveTemplateSchema.parse({ forms: [{ name: 'x', pageType: 'CHECKOUT', steps: [] }] }).appliesTo).toBe('ALWAYS');
  });
});

describe.skipIf(!HAS_TEST_DB)('Варианты шаблонов: поставщик с двумя сценариями', () => {
  beforeEach(() =>
    prisma.$executeRawUnsafe(
      'TRUNCATE orders, order_items, products, customers, supplies, suppliers_templates, tickets RESTART IDENTITY CASCADE'
    )
  );
  afterAll(() => prisma.$disconnect());

  async function order(supplierId: number, ttnMode: 'OWN_TTN' | 'SUPPLIER_TTN', crmId: string) {
    const customer = await prisma.customer.create({ data: { first_name: 'Іван' } });
    const product = await prisma.product.create({ data: { name: 'Кросівки', price: 100 } });
    const strap = await prisma.product.create({ data: { name: 'Ремінець', price: 150 } });
    return prisma.order.create({
      data: {
        originalId: crmId,
        customerId: customer.id,
        supplierId,
        ttnMode,
        deliveryNumber: ttnMode === 'OWN_TTN' ? '20450000000001' : null,
        recipientName: 'Петренко Іван',
        deliveryCity: 'Київ',
        // Цена продажи из CRM может отличаться от цены товара в каталоге
        items: {
          create: [
            { productId: product.id, quantity: 2, price: 1249.5 },
            { productId: strap.id, quantity: 1, price: 150 }
          ]
        }
      }
    });
  }

  it('каждый вариант - свой шаблон и своя история версий; BAS получает нужный', async () => {
    const s = await prisma.supplier.create({ data: { name: 'Фортуна', crmId: 94, ttnMode: 'BOTH' } });

    // Только «по нашей ТТН» - для «ТТН поставщика» шаблона не хватает
    const own1 = await templates.save(s.id, ownTtn());
    expect(own1.template.version).toBe(1);
    let v = await templates.getVariants(s.id);
    expect(v.coverage.map(c => c.template?.appliesTo ?? null)).toEqual(['OWN_TTN', null]);
    expect(v.warnings.some(w => /Нет шаблона для варианта «ТТН поставщика»/.test(w))).toBe(true);

    // Второй сценарий: не выключает первый, версии нумеруются отдельно
    const sup1 = await templates.save(s.id, supplierTtn());
    expect(sup1.template.version).toBe(1);
    expect(sup1.warnings).toEqual([]);
    const own2 = await templates.save(s.id, ownTtn([{ name: 'Отметить «моя ТТН»', action: 'CHECK', selector: '#own' }]));
    expect(own2.template.version).toBe(2);

    v = await templates.getVariants(s.id);
    expect(v.warnings).toEqual([]);
    expect(v.variants.find(x => x.appliesTo === 'OWN_TTN')?.template?.version).toBe(2);
    expect(v.variants.find(x => x.appliesTo === 'SUPPLIER_TTN')?.usedFor).toEqual(['ТТН поставщика']);
    expect(await templates.listVersions(s.id, 'OWN_TTN')).toHaveLength(2);
    expect(await templates.listVersions(s.id)).toHaveLength(3);

    // План для задания каждого варианта - из своего шаблона
    const pOwn = await plan.buildPlan((await order(s.id, 'OWN_TTN', '1')).id);
    expect(pOwn.template).toMatchObject({ appliesTo: 'OWN_TTN', version: 2 });
    expect(pOwn.pages.map(p => p.name)).toEqual(['Оформление по нашей ТТН']);
    const pSup = await plan.buildPlan((await order(s.id, 'SUPPLIER_TTN', '2')).id);
    expect(pSup.template?.appliesTo).toBe('SUPPLIER_TTN');
    expect(pSup.pages.map(p => p.name)).toEqual(['Оформление без ТТН', 'ТТН поставщика']);

    // Оформление - одна страница; количество и цена продажи - по каждой позиции подряд, с номером строки в селекторе
    const checkout = pSup.pages[0]!;
    expect(checkout.perItem).toBe(false);
    const rows = (checkout as { steps: { name: string; selector: string; value: string | null; itemIndex?: number }[] }).steps.filter(
      s => s.itemIndex
    );
    expect(rows.map(r => [r.name, r.selector, r.value])).toEqual([
      ['Количество', 'tr:nth-child(1) .qty', '2'],
      ['Количество', 'tr:nth-child(2) .qty', '1'],
      ['Цена продажи', 'tr:nth-child(1) .price', '1250'], // options.format: int - округление
      ['Цена продажи', 'tr:nth-child(2) .price', '150']
    ]);
    expect(pSup.search.items.map(i => [i.quantity, i.price, i.total])).toEqual([
      [2, '1249.50', '2499.00'],
      [1, '150.00', '150.00']
    ]);

    // Откат версии затрагивает только свой вариант
    await templates.activate(s.id, own1.template.id);
    v = await templates.getVariants(s.id);
    expect(v.variants.find(x => x.appliesTo === 'OWN_TTN')?.template?.version).toBe(1);
    expect(v.variants.find(x => x.appliesTo === 'SUPPLIER_TTN')?.template?.version).toBe(1);
  });

  it('отдельного шаблона нет - задание идёт по универсальному; отключение варианта возвращает к универсальному', async () => {
    const s = await prisma.supplier.create({ data: { name: 'Ниягара', crmId: 95, ttnMode: 'OWN_TTN' } });
    await templates.save(s.id, { ...ownTtn(), appliesTo: 'ALWAYS' });
    const o = await order(s.id, 'OWN_TTN', '3');
    expect((await plan.buildPlan(o.id)).template?.appliesTo).toBe('ALWAYS');

    await templates.save(s.id, ownTtn());
    expect((await plan.buildPlan(o.id)).template?.appliesTo).toBe('OWN_TTN');
    // Универсальный теперь не используется - об этом предупреждение
    expect((await templates.getActive(s.id, 'ALWAYS')).warnings[0]).toMatch(/не используется/);

    await templates.deactivateVariant(s.id, 'OWN_TTN');
    expect((await plan.buildPlan(o.id)).template?.appliesTo).toBe('ALWAYS');
  });

  it('шаблон под вариант, которого у поставщика нет, - предупреждение «не используется»', async () => {
    const s = await prisma.supplier.create({ data: { name: 'Lugi', crmId: 96, ttnMode: 'SUPPLIER_TTN' } });
    const r = await templates.save(s.id, ownTtn());
    expect(r.warnings[0]).toMatch(/не используется/);
    const p = await plan.buildPlan((await order(s.id, 'SUPPLIER_TTN', '4')).id);
    expect(p.template).toBeNull();
    expect(p.warnings.some(w => /Нет шаблона для варианта «ТТН поставщика»/.test(w))).toBe(true);
  });
});

describe.skipIf(!HAS_TEST_DB)('Цена продажи и количество в шаблоне', () => {
  afterAll(() => prisma.$disconnect());

  it('ТТН поставщика без цены/количества - предупреждения', async () => {
    await prisma.$executeRawUnsafe('TRUNCATE supplies, suppliers_templates RESTART IDENTITY CASCADE');
    const s = await prisma.supplier.create({ data: { name: 'Biotus', crmId: 97, ttnMode: 'SUPPLIER_TTN' } });
    const r = await templates.save(
      s.id,
      saveTemplateSchema.parse({
        searchStartUrl: 'https://s.test',
        forms: [
          {
            name: 'Оформление',
            pageType: 'CHECKOUT',
            steps: [
              { name: 'Фамилия', action: 'FILL', selector: '#ln', valueSource: 'recipient.lastName' },
              { name: 'Город', action: 'FILL', selector: '#c', valueSource: 'delivery.city' },
              { name: 'ТТН', action: 'READ', selector: '#t', fieldKey: 'ttnNumber' },
              read
            ]
          }
        ]
      })
    );
    expect(r.warnings.some(w => /item\.quantity/.test(w))).toBe(true);
    expect(r.warnings.some(w => /цена продажи/.test(w))).toBe(true);
  });

  it('неизвестная переменная в селекторе - ошибка сохранения', async () => {
    const s = await prisma.supplier.create({ data: { name: 'Selfy', crmId: 98 } });
    const dto = saveTemplateSchema.parse({
      forms: [{ name: 'x', pageType: 'CART', steps: [{ name: 'a', action: 'CLICK', selector: 'tr:nth-child({{item.row}})' }] }]
    });
    await expect(templates.save(s.id, dto)).rejects.toThrow(/item\.row/);
  });
});
