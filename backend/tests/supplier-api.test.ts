import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAS_TEST_DB } from './setup';

const { prisma } = await import('@/lib/prisma');
const { encrypt } = await import('@/lib/crypto');
const manual = await import('@/modules/orders/supplier-review');
const checks = await import('@/modules/orders/checks.service');
const monitor = await import('@/modules/suppliers/api/api-monitor.service');
const suppliers = await import('@/modules/suppliers/suppliers.service');
const statuses = await import('@/modules/suppliers/supplier-statuses.service');
const { optDrop, mapOrder } = await import('@/modules/suppliers/api/opt-drop');
const { listAdapters } = await import('@/modules/suppliers/api/registry');

type ApiKeyAuth = import('@/shared/types/express').ApiKeyAuth;
const bas: ApiKeyAuth = { type: 'apiKey', apiKeyId: 1, prefix: 'ao_test0001', name: 'BAS', scopes: ['*'] };

/** Ответ Opt-Drop на GET /services/orders */
const odOrder = (id: number, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  number: id,
  status,
  user_status: { id: 1, name: 'Новий' },
  delivery: { id: 1, alias: 'newPost', ttn: null },
  build_status: null,
  ...extra
});
const reply = (data: unknown[], notFound: number[] = [], status = 200) =>
  new Response(
    JSON.stringify(
      status === 200 ? { status: 'success', message: '', data, not_found: notFound } : { message: 'Unauthenticated.' }
    ),
    {
      status,
      headers: { 'Content-Type': 'application/json' }
    }
  );

describe('Адаптер Opt-Drop (без БД)', () => {
  it('статус словами, статус збірки, ТТН и перевозчик', () => {
    expect(mapOrder(odOrder(1, 'accepted', { build_status: { code: 'data_scan', name: 'Упаковано' } }))).toMatchObject({
      id: '1',
      statusCode: 'accepted:data_scan',
      status: 'Прийнятий · Упаковано',
      ttn: null
    });
    const sent = mapOrder(odOrder(2, 'sent', { delivery: { alias: 'newPost', ttn: '20450123456789' } }));
    expect(sent).toMatchObject({ status: 'Відправлений', ttn: '20450123456789', carrier: 'novaposhta' });
    expect(mapOrder(odOrder(3, 'canceled')).statusHints).toEqual({ isCancel: true, isFinal: false });
    expect(mapOrder(odOrder(4, 'completed')).statusHints).toEqual({ isCancel: false, isFinal: true });
    expect(mapOrder(odOrder(5, 'mystery')).status).toBe('mystery');
  });
  it('известные статусы: 7 системных + 4 статуса збірки, коды совпадают с mapOrder', () => {
    expect(optDrop.knownStatuses).toHaveLength(11);
    expect(optDrop.knownStatuses).toContainEqual({ code: 'canceled', label: 'Скасований', isCancel: true, isFinal: false });
    expect(optDrop.knownStatuses).toContainEqual({ code: 'accepted:data_gave', label: 'Прийнятий · Передано на пошту' });
  });
  it('номер у поставщика нормализуется', () => {
    expect(optDrop.normalizeId('№ 48665367')).toBe('48665367');
    expect(optDrop.normalizeId('48 665 367')).toBe('48665367');
    expect(optDrop.normalizeId('нет')).toBeNull();
  });
  it('адаптер в списке', () => {
    expect(listAdapters()).toContainEqual({ key: 'opt-drop', label: 'Opt-Drop', maxBatch: 30 });
  });
});

describe.skipIf(!HAS_TEST_DB)('Мониторинг через API поставщика', () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE orders, order_items, customers, supplies, suppliers_templates, supplier_statuses, tickets, crm_outbox, crm_request_log, app_settings RESTART IDENTITY CASCADE'
    );
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(() => prisma.$disconnect());

  const past = new Date(Date.now() - 3_600_000);
  const apiSupplier = (extra: Record<string, unknown> = {}) =>
    prisma.supplier.create({
      data: {
        name: 'Opt-Drop',
        code: 'OD',
        apiProvider: 'opt-drop',
        apiToken: encrypt('tok-123'),
        apiMonitor: true,
        ...extra
      }
    });
  const placed = async (supplierId: number, supplierOrderId: string, extra: Record<string, unknown> = {}) => {
    const customer = await prisma.customer.create({ data: { first_name: 'x' } });
    return prisma.order.create({
      data: {
        originalId: String(1000 + Math.floor(Math.random() * 1e6)),
        customerId: customer.id,
        taskStatus: 'WAITING_TTN',
        autoOrder: true,
        supplierId,
        ttnMode: 'SUPPLIER_TTN',
        supplierOrderId,
        placedAt: past,
        nextTtnCheckAt: past,
        nextStatusCheckAt: past,
        ttnDeadline: new Date(Date.now() + 72 * 3_600_000),
        ...extra
      }
    });
  };

  it('одним запросом: ТТН ставится, статус записывается, токен в заголовке; следующая проверка - через интервал', async () => {
    const s = await apiSupplier();
    const a = await placed(s.id, '№ 48665367');
    const b = await placed(s.id, '71414812');
    fetchMock.mockResolvedValueOnce(
      reply([
        odOrder(48665367, 'sent', { delivery: { alias: 'newPost', ttn: '20450123456789' } }),
        odOrder(71414812, 'waiting_confirmation')
      ])
    );
    const r = await monitor.runSupplier(s.id);
    expect(r).toMatchObject({ checked: 2, ttn: 1, statusChanged: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://opt-drop.com/api/v1/services/orders?ids=48665367%2C71414812');
    expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer tok-123');

    const oa = await prisma.order.findUniqueOrThrow({ where: { id: a.id } });
    expect(oa.deliveryNumber).toBe('20450123456789');
    expect(oa.taskStatus).not.toBe('WAITING_TTN');
    expect(oa.supplierStatus).toBe('Відправлений');
    const ob = await prisma.order.findUniqueOrThrow({ where: { id: b.id } });
    expect(ob.supplierStatus).toBe('Очікує підтвердження');
    expect(ob.nextTtnCheckAt!.getTime()).toBeGreaterThan(Date.now());

    // Ничего не пора - запроса нет; «Проверить сейчас» - есть
    expect((await monitor.runSupplier(s.id)).checked).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // «Проверить сейчас» - все заказы под мониторингом (оба: статус «Відправлений» не конечный)
    fetchMock.mockResolvedValueOnce(reply([odOrder(48665367, 'sent'), odOrder(71414812, 'new')]));
    expect((await monitor.runSupplier(s.id, { force: true })).checked).toBe(2);
    const ids = new URL(String(fetchMock.mock.calls[1]![0])).searchParams.get('ids')!.split(',').sort();
    expect(ids).toEqual(['48665367', '71414812']);
    const s2 = await prisma.supplier.findUniqueOrThrow({ where: { id: s.id } });
    expect(s2.apiLastOkAt).not.toBeNull();
  });

  it('отмена у поставщика: подсказка API ставит «отмена» новому статусу, тикет HIGH, проверки прекращаются', async () => {
    const s = await apiSupplier();
    const o = await placed(s.id, '48665367');
    fetchMock.mockResolvedValueOnce(reply([odOrder(48665367, 'canceled')]));
    expect((await monitor.runSupplier(s.id)).canceled).toBe(1);
    const row = await prisma.supplierStatus.findFirstOrThrow({ where: { supplierId: s.id } });
    expect(row).toMatchObject({ name: 'Скасований', code: 'canceled', key: 'canceled', isCancel: true });
    const fresh = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(fresh.supplierCanceledAt).not.toBeNull();
    expect(fresh.statusMonitorDone).toBe(true);
    expect(await prisma.ticket.count({ where: { dedupeKey: `order:${o.id}:supplier-canceled`, severity: 'HIGH' } })).toBe(1);
    // Оператор снял отметку - подсказка не возвращается при следующем появлении
    await prisma.supplierStatus.update({ where: { id: row.id }, data: { isCancel: false } });
    await placed(s.id, '48665368');
    fetchMock.mockResolvedValueOnce(reply([odOrder(48665368, 'canceled')]));
    await monitor.runSupplier(s.id);
    expect((await prisma.supplierStatus.findFirstOrThrow({ where: { id: row.id } })).isCancel).toBe(false);
  });

  it('статус переименован по-русски - узнаётся по коду API, заказы показывают новое название', async () => {
    const s = await apiSupplier();
    const o = await placed(s.id, '48665367');
    // Добавлен заранее: своё название, значение в API - код
    const created = await statuses.create(s.id, { name: 'Принят, собирается', code: 'accepted:print', crmStatusId: 7 });
    expect(created).toMatchObject({ code: 'accepted:print', key: 'accepted:print' });
    fetchMock.mockResolvedValue(
      reply([odOrder(48665367, 'accepted', { build_status: { code: 'print', name: 'У процесі зборки' } })])
    );
    expect((await monitor.runSupplier(s.id)).statusChanged).toBe(1);
    let fresh = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(fresh).toMatchObject({ supplierStatus: 'Принят, собирается', supplierStatusCode: 'accepted:print' });
    expect(await prisma.supplierStatus.count({ where: { supplierId: s.id } })).toBe(1);
    // Переименовали - сопоставление то же, у заказа новое название; повторная проверка - не смена статуса
    await statuses.update(s.id, created.id, { name: 'Собирается' });
    fresh = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(fresh.supplierStatus).toBe('Собирается');
    expect((await monitor.runSupplier(s.id, { force: true })).statusChanged).toBe(0);
    expect((await statuses.list(s.id))[0]!.ordersNow).toBe(1);
    // Значение уже занято - конфликт
    await expect(statuses.create(s.id, { name: 'Другое', code: 'Accepted:Print' })).rejects.toThrow(/уже есть/);
  });

  it('цвет статуса: авто по отметкам, свой цвет, отмена поставщиком всегда красная', async () => {
    const s = await apiSupplier();
    await statuses.importKnown(s.id, optDrop.knownStatuses);
    const o = (key: string, canceled = false) => ({
      id: key.length,
      supplierId: s.id,
      supplierStatusCode: key,
      supplierCanceledAt: canceled ? new Date() : null
    });
    let m = await statuses.colorsFor([
      { ...o('sent'), id: 1 },
      { ...o('completed'), id: 2 },
      { ...o('canceled', true), id: 3 }
    ]);
    expect([m.get(1), m.get(2), m.get(3)]).toEqual(['blue', 'teal', 'red']);
    const returned = await prisma.supplierStatus.findFirstOrThrow({ where: { supplierId: s.id, code: 'returned' } });
    await statuses.update(s.id, returned.id, { color: 'orange' });
    m = await statuses.colorsFor([
      { ...o('returned'), id: 4 },
      { id: 5, supplierId: s.id, supplierStatusCode: null, supplierCanceledAt: null }
    ]);
    expect([m.get(4), m.get(5)]).toEqual(['orange', null]);
  });

  it('заполнить статусы из API: все известные, без дублей, с отметками', async () => {
    const s = await apiSupplier();
    await statuses.create(s.id, { name: 'Отменён', code: 'canceled', isCancel: true });
    expect(await statuses.importKnown(s.id, optDrop.knownStatuses)).toEqual({ added: 10 });
    const rows = await prisma.supplierStatus.findMany({ where: { supplierId: s.id } });
    expect(rows).toHaveLength(11);
    expect(rows.find((r) => r.code === 'canceled')!.name).toBe('Отменён');
    expect(rows.find((r) => r.code === 'completed')).toMatchObject({ name: 'Завершений', isFinal: true });
    expect(await statuses.importKnown(s.id, optDrop.knownStatuses)).toEqual({ added: 0 });
  });

  it('исполнителю проверки поставщика с API не выдаются, без API - выдаются', async () => {
    const s = await apiSupplier();
    await prisma.supplierTemplate.create({
      data: {
        supplierId: s.id,
        kind: 'STATUS',
        appliesTo: 'ALWAYS',
        name: 'с',
        version: 1,
        isActive: true,
        searchStartUrl: 'https://x.test'
      }
    });
    await placed(s.id, '48665367', { taskStatus: 'COMPLETED' });
    expect(await checks.claim({}, bas)).toBeNull();
    await prisma.supplier.update({ where: { id: s.id }, data: { apiMonitor: false } });
    expect((await checks.claim({}, bas))?.kind).toBe('STATUS');
  });

  it('неверный токен: ошибка в карточке и один тикет; успешный запрос закрывает тикет', async () => {
    const s = await apiSupplier();
    await placed(s.id, '48665367');
    fetchMock.mockResolvedValue(reply([], [], 401));
    const r = await monitor.runSupplier(s.id);
    expect(r.error).toMatch(/токен/);
    await monitor.runSupplier(s.id, { force: true });
    const tickets = await prisma.ticket.findMany({ where: { dedupeKey: `supplier:${s.id}:api` } });
    expect(tickets).toHaveLength(1);
    expect(tickets[0]!.severity).toBe('HIGH');
    expect((await prisma.supplier.findUniqueOrThrow({ where: { id: s.id } })).apiLastError).toMatch(/401/);

    fetchMock.mockResolvedValue(reply([odOrder(48665367, 'new')]));
    await monitor.runSupplier(s.id, { force: true });
    expect((await prisma.supplier.findUniqueOrThrow({ where: { id: s.id } })).apiLastError).toBeNull();
    expect((await prisma.ticket.findFirstOrThrow({ where: { dedupeKey: `supplier:${s.id}:api` } })).status).not.toBe('OPEN');
  });

  it('заказ не найден или номер не подходит - тикет по заданию', async () => {
    const s = await apiSupplier();
    const a = await placed(s.id, '48665367');
    const b = await placed(s.id, 'без номера');
    fetchMock.mockResolvedValueOnce(reply([], [48665367]));
    const r = await monitor.runSupplier(s.id);
    expect(r).toMatchObject({ notFound: ['48665367'], badIds: ['без номера'] });
    expect(await prisma.ticket.count({ where: { dedupeKey: `order:${a.id}:api-not-found` } })).toBe(1);
    expect(await prisma.ticket.count({ where: { dedupeKey: `order:${b.id}:api-bad-id` } })).toBe(1);
  });

  it('пачки по 30 номеров', async () => {
    const s = await apiSupplier();
    for (let i = 0; i < 31; i++) await placed(s.id, String(10_000_000 + i), { taskStatus: 'COMPLETED' });
    fetchMock.mockImplementation(async (url) => {
      const ids = new URL(String(url)).searchParams.get('ids')!.split(',');
      return reply(ids.map((id) => odOrder(Number(id), 'completed')));
    });
    const r = await monitor.runSupplier(s.id);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(r.checked).toBe(31);
    // «Завершений» - конечный: дальше статус не проверяется
    expect(await prisma.order.count({ where: { supplierId: s.id, statusMonitorDone: true } })).toBe(31);
  });

  it('токен не отдаётся; удаление токена выключает мониторинг; включение продлевает ожидание ТТН', async () => {
    const s = await prisma.supplier.create({ data: { name: 'Opt-Drop', apiProvider: 'opt-drop', ttnWaitHours: 72 } });
    const o = await placed(s.id, '48665367', { ttnDeadline: new Date(past.getTime() + 30 * 60_000) });
    let dto = await suppliers.setApiToken(s.id, 'secret');
    expect(dto).not.toHaveProperty('apiToken');
    expect(dto.hasApiToken).toBe(true);
    dto = await suppliers.update(s.id, { apiMonitor: true });
    expect(dto.apiMonitor).toBe(true);
    const deadline = (await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).ttnDeadline!;
    expect(deadline.getTime()).toBeGreaterThan(Date.now() + 70 * 3_600_000);
    dto = await suppliers.setApiToken(s.id, null);
    expect(dto).toMatchObject({ hasApiToken: false, apiMonitor: false });
  });

  it('текст вместо ТТН («Не готова») - задание ждёт дальше, в CRM ничего не уходит', async () => {
    const s = await apiSupplier();
    const a = await placed(s.id, '48665367');
    fetchMock.mockResolvedValueOnce(
      reply([odOrder(48665367, 'accepted', { delivery: { id: 1, alias: 'newPost', ttn: 'Не готова' } })])
    );
    await monitor.runSupplier(s.id);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({
      taskStatus: 'WAITING_TTN',
      deliveryNumber: null
    });
    expect(await prisma.crmOutbox.count({ where: { orderId: a.id, kind: 'TTN' } })).toBe(0);
  });

  it('один номер у двух заявок («№ 12345678» и «12345678») - ТТН ни одной, тикет HIGH', async () => {
    const s = await apiSupplier();
    const a = await placed(s.id, '№ 12345678');
    // Вторая заявка уже не в мониторинге (выполнена), номер тот же
    const b = await placed(s.id, '12345678', { taskStatus: 'COMPLETED', nextTtnCheckAt: null, nextStatusCheckAt: null });
    fetchMock.mockResolvedValueOnce(
      reply([odOrder(12345678, 'sent', { delivery: { id: 1, alias: 'newPost', ttn: '20450000001234' } })])
    );
    await monitor.runSupplier(s.id);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a.id } })).taskStatus).toBe('WAITING_TTN');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: b.id } })).deliveryNumber).toBeNull();
    expect(await prisma.ticket.findFirst({ where: { dedupeKey: `supplier:${s.id}:dup-order:12345678` } })).toMatchObject({
      severity: 'HIGH'
    });
  });

  it('устаревший результат: задание сняли и оформили заново (другой placedAt) - старая ТТН не пишется', async () => {
    const s = await apiSupplier();
    const a = await placed(s.id, '48665367');
    const snapshot = await prisma.order.findUniqueOrThrow({
      where: { id: a.id },
      include: { supplier: { select: { name: true } } }
    });
    // Новая попытка: другой номер у поставщика и время оформления
    await prisma.order.update({ where: { id: a.id }, data: { placedAt: new Date(), supplierOrderId: '48669999' } });
    const applied = await checks.applyFields(snapshot, { ttnNumber: '20450000001234' });
    expect(applied).toEqual([]);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({
      taskStatus: 'WAITING_TTN',
      deliveryNumber: null
    });
  });
  const oldNumber = '20450000000001';
  const newNumber = '20450000000002';
  const stateWith = (ttn: string | null) => reply([odOrder(48665367, 'sent', { delivery: { alias: 'newPost', ttn } })]);
  async function review(id: number) {
    const row = await prisma.order.findUniqueOrThrow({ where: { id } });
    const r = row.supplierTtnReview as { from: string | null; to: string; at: string };
    return { from: r.from, to: r.to, at: r.at };
  }
  it('одна заявка вне окна мониторинга, без перезаписи, повторная сверка и явное подтверждение', async () => {
    const s = await apiSupplier();
    const a = await placed(s.id, '48665367', {
      taskStatus: 'COMPLETED',
      deliveryNumber: oldNumber,
      statusMonitorDone: true,
      placedAt: new Date(0),
      ttnFileKey: 'old.pdf'
    });
    await placed(s.id, '88776655');
    fetchMock.mockResolvedValueOnce(stateWith(newNumber));
    await manual.requestSupplierCheck(a.id);
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/ids=48665367$/);
    const o = await prisma.order.findUniqueOrThrow({ where: { id: a.id } });
    expect(o).toMatchObject({
      deliveryNumber: oldNumber,
      supplierTtnSeen: newNumber,
      supplierStatus: 'Відправлений',
      checkToken: null,
      taskStatus: 'COMPLETED'
    });
    expect(await prisma.crmOutbox.count()).toBe(0);
    const input = await review(a.id);
    expect(input).toMatchObject({ from: oldNumber, to: newNumber });
    fetchMock.mockResolvedValueOnce(stateWith(newNumber));
    await manual.requestSupplierCheck(a.id);
    expect(await prisma.ticket.count()).toBe(1);
    await expect(manual.confirmTtn(a.id, { ...input, to: oldNumber }, 1)).rejects.toThrow();
    const results = await Promise.allSettled([manual.confirmTtn(a.id, input, 1), manual.confirmTtn(a.id, input, 1)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await prisma.crmOutbox.findMany()).toMatchObject([
      { kind: 'TTN:confirmed', data: { novaposhta: { ttn: newNumber } } }
    ]);
    expect((await prisma.crmOutbox.findFirstOrThrow()).data).not.toHaveProperty('statusId');
    expect(await prisma.order.findUnique({ where: { id: a.id } })).toMatchObject({
      deliveryNumber: newNumber,
      supplierTtnReview: null,
      ttnFileKey: null,
      taskStatus: 'COMPLETED',
      supplierTtnAccepted: { from: oldNumber, to: newNumber, userId: 1 }
    });
    expect(await prisma.ticket.count({ where: { status: 'OPEN' } })).toBe(0);
  });
  it('сверяет номера автоматически, игнорирует форматирование и защищает от устаревших решений', async () => {
    const s = await apiSupplier();
    const a = await placed(s.id, '48665367', { taskStatus: 'COMPLETED', deliveryNumber: oldNumber });
    fetchMock.mockResolvedValueOnce(stateWith('2045-0000 000001'));
    await monitor.runSupplier(s.id);
    expect(await prisma.ticket.count()).toBe(0);
    fetchMock.mockResolvedValueOnce(stateWith(newNumber));
    await prisma.order.update({ where: { id: a.id }, data: { nextStatusCheckAt: past } });
    await monitor.runSupplier(s.id);
    const input = await review(a.id);
    for (const ttn of [null, 'Очікує', '20450000000003', oldNumber]) {
      fetchMock.mockResolvedValueOnce(stateWith(ttn));
      await manual.requestSupplierCheck(a.id);
      await expect(manual.confirmTtn(a.id, input, 1)).rejects.toThrow();
    }
    expect(await prisma.ticket.count({ where: { status: 'OPEN' } })).toBe(0);
    expect(await prisma.order.findUnique({ where: { id: a.id } })).toMatchObject({
      deliveryNumber: oldNumber,
      supplierTtnReview: null
    });
    expect(await prisma.crmOutbox.count()).toBe(0);
  });
  it('запускает оба шаблона один раз вручную, включая завершённый мониторинг', async () => {
    const s = await apiSupplier({ apiMonitor: false });
    const a = await placed(s.id, '48665367', {
      taskStatus: 'COMPLETED',
      deliveryNumber: oldNumber,
      statusMonitorDone: true
    });
    for (const kind of ['STATUS', 'TTN'] as const)
      await prisma.supplierTemplate.create({
        data: {
          supplierId: s.id,
          kind,
          appliesTo: 'ALWAYS',
          name: kind,
          version: 1,
          isActive: true,
          searchStartUrl: 'https://shop.example.org'
        }
      });
    expect(await checks.claim({}, bas)).toBeNull();
    expect(await manual.requestSupplierCheck(a.id)).toEqual({ queued: true, ttn: true, status: true });
    await expect(manual.requestSupplierCheck(a.id)).rejects.toThrow();
    const t = await checks.claim({}, bas);
    expect(t?.kind).toBe('TTN');
    await checks.report(a.id, { checkToken: t!.checkToken, success: true, fields: { ttnNumber: newNumber } });
    const st = await checks.claim({}, bas);
    expect(st?.kind).toBe('STATUS');
    await checks.report(a.id, { checkToken: st!.checkToken, success: true, fields: { supplierStatus: 'Відправлений' } });
    expect(await checks.claim({}, bas)).toBeNull();
    expect(await prisma.order.findUnique({ where: { id: a.id } })).toMatchObject({
      manualStatusCheck: false,
      manualTtnCheck: false,
      supplierTtnSeen: newNumber,
      deliveryNumber: oldNumber,
      supplierStatus: 'Відправлений'
    });
    expect(await prisma.ticket.count()).toBe(1);
  });
  it('ручная сверка первой ТТН завершает ожидание без повторного оформления', async () => {
    const s = await apiSupplier();
    const a = await placed(s.id, '48665367', { nextTtnCheckAt: new Date(Date.now() + 86400000) });
    fetchMock.mockResolvedValueOnce(stateWith(null));
    await manual.requestSupplierCheck(a.id);
    expect((await prisma.order.findFirstOrThrow()).taskStatus).toBe('WAITING_TTN');
    fetchMock.mockResolvedValueOnce(stateWith(newNumber));
    await manual.requestSupplierCheck(a.id);
    expect(await prisma.order.findFirstOrThrow()).toMatchObject({
      taskStatus: 'COMPLETED',
      deliveryNumber: newNumber,
      supplierTtnReview: null
    });
    expect(await prisma.ticket.count()).toBe(0);
  });
  it('после подтверждения отправляется только новый номер, без смены статуса CRM', async () => {
    const { processOutbox } = await import('@/modules/crm/crm-writeback.service');
    const s = await apiSupplier();
    const a = await placed(s.id, '48665367', { taskStatus: 'COMPLETED', deliveryNumber: oldNumber });
    fetchMock.mockResolvedValueOnce(stateWith(newNumber));
    await manual.requestSupplierCheck(a.id);
    await manual.confirmTtn(a.id, await review(a.id), 1);
    fetchMock
      .mockResolvedValueOnce(
        reply([{ id: Number(a.originalId), statusId: 31, ord_delivery_data: [{ trackingNumber: oldNumber }] }])
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }));
    expect((await processOutbox(10, { manual: true })).sent).toBe(1);
    expect(JSON.parse(String(fetchMock.mock.calls[2]![1]!.body))).toEqual({ novaposhta: { ttn: newNumber } });
  });
  it('запись в CRM не затирает третью ТТН после ручного изменения', async () => {
    const { processOutbox } = await import('@/modules/crm/crm-writeback.service');
    const s = await apiSupplier();
    const a = await placed(s.id, '48665367', { taskStatus: 'COMPLETED', deliveryNumber: oldNumber });
    fetchMock.mockResolvedValueOnce(stateWith(newNumber));
    await manual.requestSupplierCheck(a.id);
    await manual.confirmTtn(a.id, await review(a.id), 1);
    fetchMock.mockResolvedValueOnce(
      reply([{ id: Number(a.originalId), statusId: 31, ord_delivery_data: [{ trackingNumber: '20450000000003' }] }])
    );
    expect((await processOutbox(10, { manual: true })).failed).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it('не принимает номер при отказе, ошибке API или отмене', async () => {
    const s = await apiSupplier();
    const a = await placed(s.id, '48665367', { taskStatus: 'COMPLETED', deliveryNumber: oldNumber });
    fetchMock.mockResolvedValueOnce(stateWith(newNumber));
    await manual.requestSupplierCheck(a.id);
    const input = await review(a.id);
    fetchMock.mockResolvedValueOnce(reply([], [], 403));
    await expect(manual.requestSupplierCheck(a.id)).rejects.toThrow();
    await expect(manual.confirmTtn(a.id, input, 1)).rejects.toThrow();
    await prisma.order.update({ where: { id: a.id }, data: { supplierTtnCheckError: null, refusedAt: new Date() } });
    await expect(manual.confirmTtn(a.id, input, 1)).rejects.toThrow();
    await prisma.order.update({ where: { id: a.id }, data: { refusedAt: null, supplierCanceledAt: new Date() } });
    await expect(manual.requestSupplierCheck(a.id)).rejects.toThrow();
    await expect(manual.confirmTtn(a.id, input, 1)).rejects.toThrow();
    expect(await prisma.crmOutbox.count()).toBe(0);
  });
  const flush = async () => (await import('@/modules/crm/crm-writeback.service')).processOutbox(10, { manual: true });
  const currentCrm = (id: string, statusId = 31, ttn = oldNumber) =>
    reply([{ id: Number(id), statusId, ord_delivery_data: [{ trackingNumber: ttn }] }]);
  it('запрещает пустое условие и статусы другого поставщика', async () => {
    const s = await apiSupplier();
    expect(s.ttnReplacementMode).toBe('MANUAL');
    await expect(suppliers.update(s.id, { ttnReplacementMode: 'UNTIL_STATUS' })).rejects.toThrow();
    await expect(
      suppliers.update(s.id, { ttnReplacementMode: 'UNTIL_STATUS', ttnStopKeys: ['no-such-code'] })
    ).rejects.toThrow();
  });
  it.each(['AUTO', 'UNTIL_STATUS'] as const)('автозамена %s, один запрос записи, обе ТТН в истории', async (mode) => {
    const s = await apiSupplier();
    await statuses.observe(s.id, 'completed');
    await suppliers.update(s.id, { ttnReplacementMode: mode, ttnStopKeys: ['completed'] });
    const a = await placed(s.id, '48665367', { taskStatus: 'COMPLETED', deliveryNumber: oldNumber });
    fetchMock.mockResolvedValueOnce(stateWith(newNumber)).mockResolvedValueOnce(stateWith(newNumber));
    await manual.requestSupplierCheck(a.id);
    await manual.requestSupplierCheck(a.id);
    expect(await prisma.ticket.count()).toBe(1);
    expect(await prisma.crmOutbox.count()).toBe(1);
    expect((await prisma.order.findFirstOrThrow()).deliveryNumber).toBe(oldNumber);
    fetchMock
      .mockResolvedValueOnce(currentCrm(a.originalId))
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }));
    expect((await flush()).sent).toBe(1);
    expect(JSON.parse(String(fetchMock.mock.calls[3]![1]!.body))).toEqual({ novaposhta: { ttn: newNumber } });
    expect(await prisma.order.findFirstOrThrow()).toMatchObject({
      taskStatus: 'COMPLETED',
      deliveryNumber: newNumber,
      supplierTtnReview: null,
      supplierTtnAccepted: { from: oldNumber, to: newNumber, automatic: true }
    });
    expect((await flush()).sent).toBe(0);
  });
  it('новый статус из одного ответа останавливает замену и сохраняется после смены статуса', async () => {
    const s = await apiSupplier();
    await statuses.observe(s.id, 'sent', {}, 'Відправлений');
    await suppliers.update(s.id, { ttnReplacementMode: 'UNTIL_STATUS', ttnStopKeys: ['sent'] });
    const a = await placed(s.id, '48665367', { taskStatus: 'COMPLETED', deliveryNumber: oldNumber });
    fetchMock.mockResolvedValueOnce(stateWith(newNumber));
    await manual.requestSupplierCheck(a.id);
    expect((await prisma.order.findFirstOrThrow()).supplierTtnReview).toMatchObject({
      to: newNumber,
      reason: expect.stringContaining('Відправлений')
    });
    fetchMock.mockResolvedValueOnce(
      reply([odOrder(48665367, 'accepted', { delivery: { alias: 'newPost', ttn: '20450000000003' } })])
    );
    await manual.requestSupplierCheck(a.id);
    expect(await prisma.crmOutbox.count()).toBe(0);
    expect((await prisma.order.findFirstOrThrow()).ttnSeenStatuses).toContain('s:sent');
    await manual.confirmTtn(a.id, await review(a.id), 1);
    expect(await prisma.crmOutbox.count({ where: { kind: 'TTN:confirmed' } })).toBe(1);
  });
  it('повторная проверка SalesDrive блокирует запись, если статус уже изменился', async () => {
    const s = await apiSupplier({ ttnReplacementMode: 'UNTIL_STATUS', ttnStopCrmIds: [321] });
    const a = await placed(s.id, '48665367', { taskStatus: 'COMPLETED', deliveryNumber: oldNumber, crmStatusId: 31 });
    fetchMock.mockResolvedValueOnce(stateWith(newNumber)).mockResolvedValueOnce(currentCrm(a.originalId, 321));
    await manual.requestSupplierCheck(a.id);
    expect((await flush()).failed).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await prisma.order.findFirstOrThrow()).toMatchObject({
      deliveryNumber: oldNumber,
      supplierTtnReview: { to: newNumber },
      ttnSeenStatuses: expect.arrayContaining(['c:321'])
    });
    await manual.confirmTtn(a.id, await review(a.id), 1);
    expect(await prisma.order.findFirstOrThrow()).toMatchObject({
      deliveryNumber: newNumber,
      supplierTtnAccepted: { automatic: false }
    });
  });
  it('переключение на ручной режим останавливает уже запланированную замену', async () => {
    const s = await apiSupplier({ ttnReplacementMode: 'AUTO' });
    const a = await placed(s.id, '48665367', { taskStatus: 'COMPLETED', deliveryNumber: oldNumber });
    fetchMock.mockResolvedValueOnce(stateWith(newNumber)).mockResolvedValueOnce(currentCrm(a.originalId));
    await manual.requestSupplierCheck(a.id);
    await suppliers.update(s.id, { ttnReplacementMode: 'MANUAL' });
    expect((await flush()).failed).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((await prisma.order.findFirstOrThrow()).deliveryNumber).toBe(oldNumber);
  });
  it('раздельные шаблоны ждут актуальный статус и не отправляют ТТН при запрете', async () => {
    const s = await apiSupplier({ apiMonitor: false, ttnReplacementMode: 'UNTIL_STATUS', ttnStopKeys: ['sent'] });
    await statuses.observe(s.id, 'sent', {}, 'Відправлений');
    const a = await placed(s.id, '48665367', { taskStatus: 'COMPLETED', deliveryNumber: oldNumber });
    for (const kind of ['STATUS', 'TTN'] as const)
      await prisma.supplierTemplate.create({
        data: {
          supplierId: s.id,
          kind,
          appliesTo: 'ALWAYS',
          name: kind,
          version: 1,
          isActive: true,
          searchStartUrl: 'https://shop.example.org'
        }
      });
    await manual.requestSupplierCheck(a.id);
    const t = await checks.claim({}, bas);
    await checks.report(a.id, { checkToken: t!.checkToken, success: true, fields: { ttnNumber: newNumber } });
    expect((await flush()).deferred).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
    const st = await checks.claim({}, bas);
    await checks.report(a.id, { checkToken: st!.checkToken, success: true, fields: { supplierStatus: 'sent' } });
    await prisma.crmOutbox.updateMany({ data: { nextAttemptAt: past } });
    fetchMock.mockResolvedValueOnce(currentCrm(a.originalId));
    expect((await flush()).failed).toBe(1);
    expect((await prisma.order.findFirstOrThrow()).deliveryNumber).toBe(oldNumber);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
