import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAS_TEST_DB } from './setup';

// Импорты модулей - после setup (env задан)
const { prisma } = await import('@/lib/prisma');
const sd = await import('@/modules/crm/salesdrive/salesdrive.client');
const dict = await import('@/modules/crm/crm-dictionaries.service');
const settings = await import('@/modules/settings/settings.service');

describe('Разбор справочника SalesDrive', () => {
  it('примеры из документации SalesDrive', () => {
    expect(sd.parseDictionary({ success: true, data: [{ id: 25, name: 'Безготівково', parameter: 'card' }] })).toEqual([
      { id: 25, name: 'Безготівково', active: undefined }
    ]);
    expect(sd.parseDictionary({ success: true, data: [{ id: 20, name: 'Самовивіз', parameter: 'pickup' }] })).toEqual([
      { id: 20, name: 'Самовивіз', active: undefined }
    ]);
    expect(sd.parseDictionary({ success: true, data: [{ id: 15, name: 'Повернення', type: 3 }] })).toEqual([
      { id: 15, name: 'Повернення', active: undefined }
    ]);
  });

  it('success: false → ошибка с текстом SalesDrive', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ success: false, message: 'Немає доступу' }), { status: 200 })
    );
    const limiter = await import('@/modules/crm/salesdrive/salesdrive.rate-limiter');
    vi.spyOn(limiter, 'acquireSlot').mockResolvedValue(1);
    vi.spyOn(limiter, 'completeSlot').mockResolvedValue(undefined as never);
    await expect(sd.getDictionary('statuses')).rejects.toThrow('SalesDrive: Немає доступу');
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ success: true, data: [{ id: 15, name: 'Повернення', type: 3 }] })));
    expect(await sd.getDictionary('statuses')).toEqual([{ id: 15, name: 'Повернення', active: undefined }]);
    vi.restoreAllMocks();
  });

  it('{ data: [{ id, name }] }', () => {
    expect(sd.parseDictionary({ status: 'success', data: [{ id: 1, name: 'Готівка' }, { id: '2', title: 'Карта', active: 0 }] })).toEqual([
      { id: 1, name: 'Готівка', active: undefined },
      { id: 2, name: 'Карта', active: false }
    ]);
  });
  it('голый массив и карта id -> название', () => {
    expect(sd.parseDictionary([{ id: 5, value: 'Нова Пошта' }])).toEqual([{ id: 5, name: 'Нова Пошта', active: undefined }]);
    expect(sd.parseDictionary({ data: { '9': 'Відмова', '10': 'Скасовано' } })).toEqual([
      { id: 9, name: 'Відмова' },
      { id: 10, name: 'Скасовано' }
    ]);
  });
  it('пропускает элементы без id/названия; не список - null', () => {
    expect(sd.parseDictionary({ data: [{ id: 0, name: 'x' }, { id: 3 }, { name: 'y' }, { id: 4, name: 'ok' }] })).toEqual([
      { id: 4, name: 'ok', active: undefined }
    ]);
    expect(sd.parseDictionary({ status: 'success', message: 'ok' })).toBeNull();
  });
});

describe.skipIf(!HAS_TEST_DB)('Импорт справочников из CRM', () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE payment_methods, delivery_methods, app_settings RESTART IDENTITY CASCADE');
    settings.invalidateCache?.();
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(() => prisma.$disconnect());

  it('способы оплаты/доставки: создаёт, обновляет, не удаляет лишние', async () => {
    await prisma.paymentMethod.create({ data: { crmId: 1, name: 'Старое имя' } });
    await prisma.paymentMethod.create({ data: { crmId: 99, name: 'Только у нас' } });
    vi.spyOn(sd, 'getDictionary').mockImplementation(async kind =>
      kind === 'payment-methods'
        ? [{ id: 1, name: 'Готівка' }, { id: 2, name: 'Накладений платіж' }]
        : [{ id: 7, name: 'Нова Пошта' }]
    );
    const r = await dict.importDictionaries(['paymentMethods', 'deliveryMethods']);
    expect(r.paymentMethods).toEqual({ total: 2, created: 1, updated: 1, unchanged: 0 });
    expect(r.deliveryMethods).toEqual({ total: 1, created: 1, updated: 0, unchanged: 0 });
    expect((await prisma.paymentMethod.findMany({ orderBy: { crmId: 'asc' } })).map(m => [m.crmId, m.name])).toEqual([
      [1, 'Готівка'],
      [2, 'Накладений платіж'],
      [99, 'Только у нас']
    ]);
    // Повтор - без изменений
    expect((await dict.importDictionaries(['paymentMethods'])).paymentMethods).toMatchObject({ unchanged: 2, created: 0 });
  });

  it('статусы: роли сохраняются, ID «Відмова» проставляется по названию, новые добавляются без ролей', async () => {
    await settings.update('crmStatuses', {
      items: [
        { name: 'Відмова', id: null, roles: ['REFUSAL'] },
        { name: 'Відправлено (старое)', id: 5, roles: ['ON_TTN'] }
      ]
    });
    vi.spyOn(sd, 'getDictionary').mockResolvedValue([
      { id: 19, name: 'відмова' },
      { id: 5, name: 'Відправлено' },
      { id: 1, name: 'Новий' }
    ]);
    const r = await dict.importDictionaries(['statuses']);
    expect(r.statuses).toEqual({ total: 3, created: 1, updated: 2, unchanged: 0 });
    const { items } = await settings.get('crmStatuses');
    expect(items).toEqual([
      { name: 'Відмова', id: 19, roles: ['REFUSAL'] },
      { name: 'Відправлено', id: 5, roles: ['ON_TTN'] },
      { name: 'Новий', id: 1, roles: [] }
    ]);
  });

  it('ошибка одного справочника не мешает остальным', async () => {
    vi.spyOn(sd, 'getDictionary').mockImplementation(async kind => {
      if (kind === 'statuses') throw new Error('SalesDrive HTTP 500');
      return [{ id: 1, name: 'Готівка' }];
    });
    const r = await dict.importDictionaries();
    expect(r.statuses).toEqual({ error: 'SalesDrive HTTP 500' });
    expect(r.paymentMethods).toMatchObject({ created: 1 });
  });
});
