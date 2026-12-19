import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAS_TEST_DB } from './setup';

const { prisma } = await import('@/lib/prisma');
const np = await import('@/modules/delivery-methods/novaposhta.service');
const { env } = await import('@/config/env');
const { matchWhen } = await import('@/modules/templates/plan.service');
const { mapOrder } = await import('@/modules/crm/salesdrive/salesdrive.mapper');
const { sdOrderSchema } = await import('@/modules/crm/salesdrive/salesdrive.types');

describe('Отделение Новой почты (без БД)', () => {
  it('начало названия до кавычки / апострофа', () => {
    expect(np.branchPrefix('Пункт №931 (до 10 кг): вул. Петропавлівська, 22 (АЗК БРСМ)')).toBe(
      'Пункт №931 (до 10 кг): вул. Петропавлівська, 22 (АЗК БРСМ)'
    );
    expect(np.branchPrefix('Пункт приймання-видачі (до 30 кг): вул. Центральна, 34а (маг. "Родинний Маркет")')).toBe(
      'Пункт приймання-видачі (до 30 кг): вул. Центральна, 34а (маг.'
    );
    expect(np.branchPrefix("Відділення №5 (до 30 кг): вул. Кам'янська, 1")).toBe('Відділення №5 (до 30 кг): вул. Кам');
    expect(np.branchPrefix(null)).toBeNull();
  });
  it('коды НП из заявки SalesDrive', () => {
    const o = mapOrder(
      sdOrderSchema.parse({
        id: 20,
        ord_delivery_data: [
          { provider: 'novaposhta', type: 'WarehouseWarehouse', cityName: 'Київ', branchNumber: 920, address: 'відділення №920', cityRef: 'city-1', branchRef: 'wh-920' }
        ]
      })
    );
    expect(o.delivery).toMatchObject({ kind: 'BRANCH', branch: '920', cityRef: 'city-1', branchRef: 'wh-920' });
  });
  it('when.filled: есть значение / нет значения', () => {
    const g = { delivery: [], payment: [] };
    const base = { deliveryCrmId: 9, paymentCrmId: 12, supplierPayment: 'NONE' };
    expect(matchWhen({ filled: ['delivery.branchName'] }, { ...base, values: { 'delivery.branchName': 'Пункт №1' } }, g)).toBe(true);
    expect(matchWhen({ filled: ['delivery.branchName'] }, { ...base, values: { 'delivery.branchName': null } }, g)).toBe(false);
    expect(matchWhen({ filled: ['delivery.branchName'], not: true }, { ...base, values: {} }, g)).toBe(true);
  });
});

describe.skipIf(!HAS_TEST_DB)('Справочник Новой почты', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const reply = (data: unknown[], totalCount?: number) =>
    new Response(JSON.stringify({ success: true, data, info: { totalCount } }), { status: 200 });
  const wh = (i: number) => ({
    Ref: `wh-${i}`,
    Number: String(i),
    CityRef: i % 2 ? 'city-kyiv' : 'city-lviv',
    CityDescription: i % 2 ? 'Київ' : 'Львів',
    CategoryOfWarehouse: 'Branch',
    Description: `Відділення №${i} (до 30 кг): вул. Тестова, ${i}`
  });
  /** НП отдаёт total отделений страницами по Limit */
  const CITIES = [
    { Ref: 'city-kyiv', Description: 'Київ', SettlementTypeDescription: 'місто', AreaDescription: 'Київська' },
    { Ref: 'city-tom', Description: 'Томилівка', SettlementTypeDescription: 'село', AreaDescription: 'Київська' },
    { Ref: 'city-kam', Description: "Кам'янське", SettlementTypeDescription: 'місто', AreaDescription: 'Дніпропетровська' }
  ];
  const directory = (total: number, extra: unknown[] = [], cities: unknown[] = CITIES) => {
    const all = [...Array.from({ length: total }, (_, i) => wh(i + 1)), ...extra];
    fetchMock.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init!.body));
      const p = body.methodProperties;
      const list = (body.calledMethod === 'getCities' ? cities : all) as Array<{ Ref: string }>;
      if (p.Ref) return reply(list.filter(w => w.Ref === p.Ref));
      const page = Number(p.Page), limit = Number(p.Limit);
      return reply(list.slice((page - 1) * limit, page * limit), list.length);
    });
  };
  beforeEach(async () => {
    // Без пауз между страницами и с короткой паузой повтора
    (env as Record<string, unknown>).NOVAPOSHTA_PAGE_DELAY_MS = 0;
    np.setRetryBaseForTests(5);
    await prisma.$executeRawUnsafe('TRUNCATE np_warehouses, np_cities, np_sync_state');
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(() => prisma.$disconnect());

  it('загрузка целиком постранично; название - из базы, без запроса к НП', async () => {
    const odd = {
      Ref: 'wh-x',
      Number: '9999',
      CityRef: 'city-bc',
      CityDescription: 'Біла Церква',
      CategoryOfWarehouse: 'Store',
      Description: 'Пункт приймання-видачі (до 30 кг): вул. Центральна, 34а (маг. "Родинний Маркет")'
    };
    directory(1200, [odd]);
    expect(await np.syncDirectory()).toEqual({ total: 1201, citiesTotal: 3, removed: 0, citiesRemoved: 0 });
    // 1201 отделение при Limit 500 - 3 страницы, города - 1
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(await prisma.npWarehouse.count()).toBe(1201);
    fetchMock.mockClear();
    expect(await np.branchName({ branchRef: 'wh-x' })).toBe(odd.Description);
    expect(fetchMock).not.toHaveBeenCalled();
    const st = await np.status();
    expect(st).toMatchObject({ count: 1201, citiesCount: 3, lastTotal: 1201, lastCitiesTotal: 3, isRunning: false, lastError: null });
    // Город по коду - строкой, как в списке Opt-Drop
    expect(await np.cityLabelByRef('city-kyiv')).toBe('Київ (місто) Київська область');
    expect(await np.cityLabelByRef('city-tom')).toBe('Томилівка (село) Київська область');
    expect(np.branchPrefix(await np.cityLabelByRef('city-kam'))).toBe('Кам');
    expect((await np.search('Центральна 34а'))[0]).toMatchObject({ ref: 'wh-x', cityName: 'Біла Церква' });
    expect((await np.search('wh-x'))[0]!.ref).toBe('wh-x');
  });

  it('закрытые отделения удаляются при полной загрузке; при неполной - нет', async () => {
    directory(1200);
    await np.syncDirectory();
    directory(1100);
    expect(await np.syncDirectory()).toEqual({ total: 1100, citiesTotal: 3, removed: 100, citiesRemoved: 0 });
    expect(await prisma.npWarehouse.findUnique({ where: { ref: 'wh-1150' } })).toBeNull();
    // Ответ подозрительно маленький - ничего не удаляем
    directory(10);
    expect(await np.syncDirectory()).toEqual({ total: 10, citiesTotal: 3, removed: 0, citiesRemoved: 0 });
    expect(await prisma.npWarehouse.count()).toBe(1100);
  });

  it('НП заявила больше, чем отдала (обрыв страниц) - старые записи не удаляются, предупреждение', async () => {
    directory(1200);
    await np.syncDirectory();
    // Заявлено 3000, отдано 1000 и пустая страница
    const all = Array.from({ length: 1000 }, (_, i) => wh(i + 1));
    fetchMock.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init!.body));
      const p = body.methodProperties;
      if (body.calledMethod === 'getCities') return reply(CITIES, CITIES.length);
      const page = Number(p.Page), limit = Number(p.Limit);
      return reply(all.slice((page - 1) * limit, page * limit), 3000);
    });
    expect(await np.syncDirectory()).toEqual({ total: 1000, citiesTotal: 3, removed: 0, citiesRemoved: 0 });
    expect(await prisma.npWarehouse.count()).toBe(1200);
    expect((await np.status()).lastError).toMatch(/неполная \(отделения: получено 1000 из 3000\)/);
  });

  it('xpathCityMatch: тёзки различаются по области, похожие названия не подходят', () => {
    const m = np.xpathCityMatch({ description: 'Десна', typeDescription: 'селище міського типу', areaDescription: 'Вінницька' });
    expect(m).toContain(`starts-with(translate(normalize-space(.), "’ʼ‘\`ʹ′", "''''''"), 'Десна ')`);
    expect(m).toContain(`contains(translate(normalize-space(.), "’ʼ‘\`ʹ′", "''''''"), '(селище міського типу)')`);
    expect(m).toContain(`'Вінницька')`);
    expect(np.xpathCityMatch({ description: "Кам’янське", typeDescription: null, areaDescription: null })).toContain(`concat('Кам', "'", 'янське')`);
    expect(np.xpathCityMatch(null)).toBe('false()');
  });

  it('xpathMatch: апостроф целиком и любого вида, пусто - false()', () => {
    expect(np.xpathMatch('starts', "Кам'янське (місто) Дніпропетровська область")).toBe(
      `starts-with(translate(normalize-space(.), "’ʼ‘\`ʹ′", "''''''"), concat('Кам', "'", 'янське (місто) Дніпропетровська область'))`
    );
    expect(np.xpathMatch('starts', 'Камʼянське  (село)')).toContain(`concat('Кам', "'", 'янське (село)')`);
    expect(np.xpathMatch('contains', 'Київ')).toBe(`contains(translate(normalize-space(.), "’ʼ‘\`ʹ′", "''''''"), 'Київ')`);
    expect(np.xpathMatch('starts', null)).toBe('false()');
    expect(np.xpathMatch('starts', '  ')).toBe('false()');
  });

  it('город, которого нет в базе - один запрос по коду', async () => {
    directory(1);
    expect(await np.cityLabelByRef('city-tom')).toBe('Томилівка (село) Київська область');
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))).toMatchObject({ calledMethod: 'getCities', methodProperties: { Ref: 'city-tom' } });
    fetchMock.mockClear();
    expect(await np.cityLabelByRef('city-tom')).toContain('Томилівка');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await np.cityLabelByRef(null)).toBeNull();
  });

  it('нет в базе - один запрос по коду и запоминаем; НП недоступна - null', async () => {
    directory(3);
    expect(await np.branchName({ branchRef: 'wh-2' })).toBe('Відділення №2 (до 30 кг): вул. Тестова, 2');
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body)).methodProperties).toMatchObject({ Ref: 'wh-2' });
    fetchMock.mockClear();
    expect(await np.branchName({ branchRef: 'wh-2' })).toContain('№2');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await np.branchName({ branchRef: 'wh-none' })).toBeNull();
    fetchMock.mockRejectedValue(new Error('timeout'));
    expect(await np.branchName({ branchRef: 'wh-err' })).toBeNull();
    expect(await np.branchName({ branchRef: null })).toBeNull();
  });

  it('кнопка: загрузка в фоне, пока идёт - 409', async () => {
    // Медленная НП: загрузка ещё идёт, когда нажимают второй раз
    fetchMock.mockImplementation(async () => {
      await new Promise(r => setTimeout(r, 300));
      return reply([wh(1), wh(2), wh(3), wh(4), wh(5)], 5);
    });
    expect(await np.startSync()).toEqual({ started: true });
    await expect(np.startSync()).rejects.toThrow(/уже загружается/);
    await vi.waitFor(async () => expect((await np.status()).isRunning).toBe(false));
    expect((await np.status()).count).toBe(5);
  });

  it('лимит НП («To many requests») - повтор с паузой, загрузка доходит до конца', async () => {
    directory(1200);
    const ok = fetchMock.getMockImplementation()!;
    let limited = 0;
    fetchMock.mockImplementation(async (url, init) => {
      const p = JSON.parse(String(init!.body)).methodProperties;
      // Вторая страница: два раза подряд лимит
      if (p.Page === '2' && limited < 2) {
        limited++;
        return new Response('{"success":false,"data":[],"errors":["To many requests"]}', { status: 200 });
      }
      return ok(url, init);
    });
    expect(await np.syncDirectory()).toEqual({ total: 1200, citiesTotal: 3, removed: 0, citiesRemoved: 0 });
    expect(limited).toBe(2);
    expect((await np.status()).lastError).toBeNull();
  });

  it('ошибка загрузки - в состоянии; повторный запуск во время загрузки - 409', async () => {
    fetchMock.mockResolvedValue(new Response('{"success":false,"errors":["API key expired"]}', { status: 200 }));
    await expect(np.syncDirectory()).rejects.toThrow(/API key expired/);
    expect((await np.status()).lastError).toMatch(/API key expired/);
    await prisma.npSyncState.update({ where: { id: 'novaposhta' }, data: { isRunning: true, startedAt: new Date() } });
    await expect(np.syncDirectory()).rejects.toThrow(/уже загружается/);
  });
});
