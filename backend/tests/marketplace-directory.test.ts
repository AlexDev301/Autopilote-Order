import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { HAS_TEST_DB } from './setup';

const { prisma } = await import('@/lib/prisma');
const { getCatalog, saveCatalog } = await import('@/modules/crm/sites');
const { listMarkets, changeMarket, saveSites, saveSupplier } = await import('@/modules/crm/marketplace-directory');
const { orderMarkets, fieldNames, resolveMarketplace, resolveSite, loadMapping } =
  await import('@/modules/suppliers/marketplace');

describe.skipIf(!HAS_TEST_DB)('Справочник маркетплейсов CRM', () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE app_settings, supplies RESTART IDENTITY CASCADE');
  });
  afterAll(() => prisma.$disconnect());

  const site = { id: '117', name: 'Сайт А', active: true, marketplace: 'Тест Shop' };
  const mapping = {
    sites: [{ site: '118', marketplace: 'тест shop' }],
    links: [{ marketplace: 'Тест Shop', supplierName: 'Shop UA', requireExternalId: false }],
    promotions: ['SMART']
  };
  it('начинает с пустого списка, хранит независимые названия, защищает от дублей и старых версий', async () => {
    expect(await listMarkets()).toEqual({ version: null, items: [] });
    const saved = await changeMarket({ action: 'add', name: 'Тест Shop', version: null }, 1);
    expect(await listMarkets()).toEqual(saved);
    await expect(changeMarket({ action: 'add', name: 'Другой', version: null }, 1)).rejects.toMatchObject({
      status: 409
    });
    await expect(changeMarket({ action: 'add', name: 'тест  SHOP', version: saved.version }, 1)).rejects.toMatchObject({
      status: 409
    });
    await saveSites({ ...(await getCatalog()), sites: [site] }, 1);
    await expect(
      changeMarket({ action: 'delete', previous: site.marketplace, version: saved.version }, 1)
    ).rejects.toMatchObject({ status: 409 });
    await saveSites({ ...(await getCatalog()), sites: [] }, 1);
    expect((await listMarkets()).items).toHaveLength(1);
    expect(
      (await changeMarket({ action: 'delete', previous: site.marketplace, version: saved.version }, 1)).items
    ).toEqual([]);
    await expect(saveSites({ ...(await getCatalog()), sites: [site] }, 1)).rejects.toMatchObject({ status: 409 });
  });

  it('учитывает старые сайты, поставщиков и исключения, сохраняет пункт поставщика и режим ID', async () => {
    const s = await prisma.supplier.create({ data: { name: 'Drop' } });
    const old = await saveCatalog({ ...(await getCatalog()), sites: [site] }, 1);
    const legacy = { sites: [{ site: '124', marketplace: 'Другой' }], promotions: ['Доставка'] };
    const second = await prisma.supplier.create({ data: { name: 'Second' } });
    await prisma.appSetting.createMany({
      data: [
        { key: 'marketplace:' + s.id, value: { ...mapping, custom: 'keep' } },
        { key: 'marketplace:' + second.id, value: legacy }
      ]
    });
    const dir = await listMarkets();
    expect(dir.items).toEqual([
      { name: site.marketplace, suppliers: ['Drop'], sites: ['117 · Сайт А'] },
      { name: 'Другой', suppliers: ['Second'], sites: [] }
    ]);
    await expect(changeMarket({ action: 'delete', previous: 'Другой', version: null }, 1)).rejects.toMatchObject({
      status: 409
    });
    await expect(
      changeMarket({ action: 'rename', previous: site.marketplace, name: 'Другой', version: null }, 1)
    ).rejects.toMatchObject({ status: 409 });
    const changed = await changeMarket(
      { action: 'rename', previous: site.marketplace, name: 'Новый', version: null },
      1
    );
    expect(changed.items[0].name).toBe('Новый');
    expect((await getCatalog()).sites[0].marketplace).toBe('Новый');
    await expect(saveSites(old, 1)).rejects.toMatchObject({ status: 409 });
    await expect(saveSupplier(s.id, mapping, 1)).rejects.toMatchObject({ status: 409 });
    const saved = await orderMarkets(s.id, true);
    expect(saved.mapping.sites[0].marketplace).toBe('Новый');
    const raw = await prisma.appSetting.findUniqueOrThrow({ where: { key: 'marketplace:' + s.id } });
    expect(raw.value).toMatchObject({ custom: 'keep' });
    for (const id of [117, 118]) {
      const payload = { [fieldNames().site]: id, [fieldNames().promotion]: 'SMART' };
      expect(resolveMarketplace(saved.mapping, payload, resolveSite(saved.sites, payload))).toEqual({
        name: 'Shop UA',
        externalId: null
      });
    }
    expect(await loadMapping(second.id)).toEqual({ ...legacy, links: [] });
    await saveSupplier(s.id, { ...saved.mapping, links: [] }, 1);
    expect((await loadMapping(s.id)).links).toEqual([]);
  });
});
