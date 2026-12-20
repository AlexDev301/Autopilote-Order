import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAS_TEST_DB } from './setup';

const { prisma } = await import('@/lib/prisma');
const orders = await import('@/modules/orders/orders.service');
const { decisionSchema } = await import('@/modules/orders/orders.schema');
const stock = await import('@/modules/product-lookup/stock-check.service');
const crm = await import('@/modules/crm/crm-writeback.service');
const sync = await import('@/modules/crm/crm-sync.service');
const { mapOrder } = await import('@/modules/crm/salesdrive/salesdrive.mapper');
const { sdOrderSchema } = await import('@/modules/crm/salesdrive/salesdrive.types');
const pdf = await import('@/modules/orders/ttn-pdf.service');
const s3 = await import('@/lib/s3');
const files = await import('@/modules/files/files.service');
const A = '20450000000123';
const B = '20450000000456';
const oldPdf = { deliveryNumber: A, ttnFileUrl: 'https://example.test/old.pdf', ttnFileKey: 'old.pdf',
  ttnPdfLastError: 'old error', ttnPdfAttempts: 3, ttnPdfNextAt: new Date() };

async function make(data: Record<string, unknown> = {}) {
  const s = await prisma.supplier.create({ data: { name: 'test' } });
  const c = await prisma.customer.create({ data: { first_name: 'x' } });
  return prisma.order.create({ data: { originalId: '9100', customerId: c.id, autoOrder: true,
    supplierId: s.id, ttnMode: 'SUPPLIER_TTN', ...data } });
}
const row = (id: number) => prisma.order.findUniqueOrThrow({ where: { id } });

describe.skipIf(!HAS_TEST_DB)('Защита заказов при повторе и параллельных изменениях', () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE orders, products, customers, supplies, crm_outbox, tickets, app_settings RESTART IDENTITY CASCADE');
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  afterAll(() => prisma.$disconnect());

  it('со склада при неизвестном результате можно отправить только после проверки', async () => {
    const o = await make({ taskStatus: 'FAILED', placementUncertain: true });
    await expect(stock.decide(o.id, { source: 'OWN_STOCK' }, undefined)).rejects.toMatchObject({ status: 409 });
    await stock.decide(o.id, decisionSchema.parse({ source: 'OWN_STOCK', confirmNoOrder: true }), { username: 'test' });
    expect(await row(o.id)).toMatchObject({ taskStatus: 'OWN_STOCK', placementUncertain: false });
  });

  it('прежняя запись со склада с неопределённым результатом не уходит поставщику автоматически', async () => {
    const o = await make({ taskStatus: 'OWN_STOCK', placementUncertain: true });
    await expect(stock.decide(o.id, { source: 'SUPPLIER' }, undefined)).rejects.toMatchObject({ status: 409 });
  });

  it('старое задание NEW с неопределённым результатом не выдаётся исполнителю', async () => {
    const o = await make({ placementUncertain: true });
    expect(await orders.claimNext({}, undefined)).toBeNull();
    expect((await row(o.id)).taskStatus).toBe('NEW');
    await orders.retry(o.id, false, { role: 'OPERATOR' }, true);
    expect((await orders.claimNext({}, undefined))?.id).toBe(o.id);
  });

  it.each([{ supplierOrderId: 'S-100' }, { charged: '400,00' }])('признак оформления в ошибке исключает автоповтор %j', async evidence => {
    const o = await make({ taskStatus: 'PROCESSING' });
    const r = await orders.reportPlacement(o.id, { success: false, error: 'timeout', submitted: false, retryable: true, ...evidence }, undefined);
    expect(r).toMatchObject({ taskStatus: 'FAILED', placementUncertain: true });
  });

  it('токены двух типов не попадают в карточку и список, в БД остаются', async () => {
    const checkToken = randomUUID();
    const o = await make({ checkToken, claimToken: randomUUID() });
    for (const item of [await orders.getById(o.id), (await orders.list({ limit: 10, page: 1, includeRaw: false })).items[0]]) {
      expect(item).not.toHaveProperty('claimToken');
      expect(item).not.toHaveProperty('checkToken');
    }
    expect((await row(o.id)).checkToken).toBe(checkToken);
  });

  it('повтор исходящего сообщения не снимает блокировку отправителя', async () => {
    const o = await make();
    const m = await crm.enqueueTaskId(o);
    await expect(crm.retry(m!.id)).rejects.toMatchObject({ status: 409 });
    await prisma.crmOutbox.update({ where: { id: m!.id }, data: { status: 'FAILED' } });
    expect((await crm.retry(m!.id)).status).toBe('PENDING');
  });

  it('старое обновление CRM не включает автозаказ после отмены', async () => {
    const o = await make({ taskStatus: 'CANCELED', canceledBy: 'CRM', autoOrder: false, crmUpdatedAt: new Date('2026-12-16T12:00:00Z') });
    const raw = { id: 9100, statusId: 2, updateAt: '2026-12-15 10:00:00', avtozamovlenna_2: 1, products: [] };
    const mapped = mapOrder(sdOrderSchema.parse(raw));
    for (const force of [false, true]) {
      expect((await sync.upsertOrder(mapped, raw, { force })).outcome).toBe('unchanged');
      expect(await row(o.id)).toMatchObject({ taskStatus: 'CANCELED', autoOrder: false });
    }
  });

  it.each(['panel', 'runner', 'stock', 'crm'])('смена ТТН удаляет привязку старого PDF и его расписание (%s)', async channel => {
    const o = await make({ ...oldPdf, taskStatus: channel === 'runner' ? 'WAITING_TTN' : 'NEW' });
    if (channel === 'panel') await orders.update(o.id, { deliveryNumber: B });
    if (channel === 'runner') await orders.setTtn(o.id, { deliveryNumber: B }, undefined);
    if (channel === 'stock') await stock.decide(o.id, { source: 'OWN_STOCK', deliveryNumber: B }, undefined);
    if (channel === 'crm') {
      const raw = { id: 9100, statusId: 2, avtozamovlenna_2: 1, products: [] };
      const m = mapOrder(sdOrderSchema.parse(raw));
      m.delivery.trackingNumber = B;
      await sync.upsertOrder(m, raw);
    }
    expect(await row(o.id)).toMatchObject({ deliveryNumber: B, ttnFileKey: null, ttnFileUrl: null,
      ttnPdfAttempts: 0, ttnPdfLastError: null, ttnPdfNextAt: null });
    expect(await prisma.crmOutbox.count({ where: { orderId: o.id, kind: 'TTN' } })).toBe(channel === 'crm' ? 0 : 1);
  });

  it('явно переданная новая ссылка сохраняется', async () => {
    const o = await make(oldPdf);
    const url = 'https://example.test/new.pdf';
    expect((await orders.update(o.id, { deliveryNumber: B, ttnFileUrl: url })).ttnFileDownloadUrl).toBe(url);
  });

  it.each([true, false])('НП, ручной запуск %s — резервный PDF сохраняется один раз за одну попытку', async force => {
    const o = await make({ deliveryNumber: A, deliveryProvider: 'novaposhta', ttnMode: 'OWN_TTN',
      ttnFileRequired: true, ttnPdfNextAt: new Date(0), ttnPdfLastError: 'old' });
    vi.spyOn(s3, 'isS3Configured').mockReturnValue(true);
    const get = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(new Response('%PDF-1.4 reserve'));
    vi.stubGlobal('fetch', get);
    const store = vi.spyOn(files, 'store').mockResolvedValue({ key: 'reserve.pdf' } as never);
    expect((await pdf.fetchForOrder(o.id, { force })).status).toBe('saved');
    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      `/nova-poshta/print-marking/${A}/2/`, `/nova-poshta/print-marking/${A}/1/`
    ]);
    expect(store).toHaveBeenCalledTimes(1);
    expect(store).toHaveBeenCalledWith({ buffer: Buffer.from('%PDF-1.4 reserve'), kind: 'TTN', originalName: `TTN-${A}.pdf` });
    expect(await row(o.id)).toMatchObject({ ttnFileKey: 'reserve.pdf', ttnPdfAttempts: 1, ttnPdfLastError: null, ttnPdfNextAt: null });
  });

  it('НП — ручной запрос после исчерпания попыток заново проверяет адреса и очищает ошибку PDF', async () => {
    const o = await make({ deliveryNumber: A, deliveryProvider: 'novaposhta', taskStatus: 'FAILED',
      ttnMode: 'OWN_TTN', ttnFileRequired: true, ttnPdfAttempts: 50, ttnPdfNextAt: null, ttnPdfLastError: 'old' });
    vi.spyOn(s3, 'isS3Configured').mockReturnValue(true);
    const get = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('<html>', {headers: {'content-type':'text/html'}}))
      .mockResolvedValueOnce(new Response('%PDF-1.4 example'));
    vi.stubGlobal('fetch', get);
    vi.spyOn(files, 'store').mockResolvedValue({ key: 'new.pdf' } as never);
    expect((await pdf.fetchForOrder(o.id, { force: true })).status).toBe('saved');
    expect(get).toHaveBeenCalledTimes(2);
    expect(await row(o.id)).toMatchObject({ taskStatus: 'FAILED', ttnFileKey: 'new.pdf', ttnPdfLastError: null, ttnPdfNextAt: null });
  });

  it('НП — ошибка обоих адресов планирует один повтор и не перезаписывает файл', async () => {
    const o = await make({ ...oldPdf, deliveryProvider: 'novaposhta' });
    vi.spyOn(s3, 'isS3Configured').mockReturnValue(true);
    const get = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('', {status: 404}))
      .mockResolvedValueOnce(new Response('', {status: 503}));
    vi.stubGlobal('fetch', get);
    const store = vi.spyOn(files, 'store');
    await expect(pdf.fetchForOrder(o.id, { force: true })).rejects.toThrow(/HTTP 404.*HTTP 503/);
    expect(get).toHaveBeenCalledTimes(2);
    expect(store).not.toHaveBeenCalled();
    expect(await row(o.id)).toMatchObject({ ttnFileKey: 'old.pdf', ttnFileUrl: oldPdf.ttnFileUrl,
      ttnPdfAttempts: 4, ttnPdfLastError: expect.stringMatching(/HTTP 404.*HTTP 503/), ttnPdfNextAt: expect.any(Date) });
  });

  it('ошибка S3 после успешной загрузки не вызывает запрос по второму адресу', async () => {
    const o = await make({ deliveryNumber: A, deliveryProvider: 'novaposhta' });
    vi.spyOn(s3, 'isS3Configured').mockReturnValue(true);
    const get = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('%PDF-1.4'));
    vi.stubGlobal('fetch', get);
    vi.spyOn(files, 'store').mockRejectedValue(new Error('S3 error'));
    await expect(pdf.fetchForOrder(o.id, { force: true })).rejects.toThrow('S3 error');
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('поздняя ошибка загрузки не сбивает попытки новой ТТН', async () => {
    const o = await make({ deliveryNumber: A, deliveryProvider: 'novaposhta', ttnMode: 'OWN_TTN', ttnFileRequired: true });
    vi.spyOn(s3, 'isS3Configured').mockReturnValue(true);
    vi.stubGlobal('fetch', async () => {
      await prisma.order.update({ where: { id: o.id }, data: { deliveryNumber: B } });
      throw new Error('timeout');
    });
    expect((await pdf.fetchForOrder(o.id, { force: true })).status).toBe('stale');
    expect(await row(o.id)).toMatchObject({ deliveryNumber: B, ttnPdfAttempts: 0, ttnPdfLastError: null });
  });

  it('поздний PDF из фонового запроса не заменяет загруженный оператором', async () => {
    const o = await make({ deliveryNumber: A, deliveryProvider: 'novaposhta', ttnMode: 'OWN_TTN', ttnFileRequired: true, ttnPdfNextAt: new Date(0) });
    vi.spyOn(s3, 'isS3Configured').mockReturnValue(true);
    vi.stubGlobal('fetch', async () => new Response('%PDF-1.4 test'));
    vi.spyOn(files, 'store').mockImplementation(async () => {
      await prisma.order.update({ where: { id: o.id }, data: { ttnFileKey: 'manual.pdf' } });
      return { key: 'old.pdf' } as never;
    });
    expect((await pdf.fetchForOrder(o.id)).status).toBe('stale');
    expect((await row(o.id)).ttnFileKey).toBe('manual.pdf');
  });
  it('права на файл учитываются в списке, карточке, поиске по CRM и при выдаче', async () => {
    const o = await make({ ...oldPdf, ttnMode: 'OWN_TTN', ttnFileRequired: true });
    const limited = { type: 'apiKey' as const, apiKeyId: 1, prefix: 'test', name: 'test', scopes: ['orders:read', 'orders:write'] };
    const runner = { ...limited, scopes: [...limited.scopes, 'files:read'] };
    for (const card of [
      (await orders.list({ page: 1, limit: 5, includeRaw: false }, limited)).items[0],
      await orders.getById(o.id, false, false, limited),
      await orders.getByCrmId(o.originalId, false, false, limited)
    ]) expect(card).toMatchObject({ ttnFileUrl: null, ttnFileDownloadUrl: null, ttnFileKey: null });
    expect(await orders.claimNext({}, limited)).toBeNull();
    expect(await orders.claimNext({}, runner)).toMatchObject({ id: o.id, ttnFileDownloadUrl: oldPdf.ttnFileUrl });
  });

  it.each(['panel', 'runner', 'stock'])('сбой записи очереди CRM откатывает изменение ТТН (%s)', async channel => {
    const o = await make({ ...oldPdf, taskStatus: channel === 'runner' ? 'WAITING_TTN' : 'NEW' });
    vi.spyOn(crm, 'enqueue').mockRejectedValueOnce(new Error('outbox unavailable'));
    const operation = channel === 'panel' ? orders.update(o.id, { deliveryNumber: B })
      : channel === 'runner' ? orders.setTtn(o.id, { deliveryNumber: B }, undefined)
      : stock.decide(o.id, { source: 'OWN_STOCK', deliveryNumber: B }, undefined);
    await expect(operation).rejects.toThrow('outbox unavailable');
    expect(await row(o.id)).toMatchObject({ taskStatus: o.taskStatus, ...oldPdf });
  });

  it('сбой очереди при подтверждении размещения позволяет повторить отчёт без повторной выдачи', async () => {
    const o = await make({ taskStatus: 'PROCESSING', claimToken: randomUUID() });
    const dto = { success: true, supplierOrderId: 'S-200', submitted: true, retryable: false };
    vi.spyOn(crm, 'enqueueStatus').mockRejectedValueOnce(new Error('outbox unavailable'));
    await expect(orders.reportPlacement(o.id, dto, undefined)).rejects.toThrow('outbox unavailable');
    expect(await row(o.id)).toMatchObject({ taskStatus: 'PROCESSING', claimToken: o.claimToken });
    expect(await orders.claimNext({}, undefined)).toBeNull();
    await orders.reportPlacement(o.id, dto, undefined);
    await orders.reportPlacement(o.id, dto, undefined);
    expect(await prisma.crmOutbox.count({ where: { orderId: o.id, kind: 'STATUS:placed' } })).toBe(1);
  });

  it('два одновременных одинаковых отчёта дают одну запись ТТН в CRM', async () => {
    const o = await make({ taskStatus: 'WAITING_TTN' });
    const send = () => orders.setTtn(o.id, { deliveryNumber: A }, undefined);
    await Promise.all([send(), send()]);
    expect(await prisma.crmOutbox.count({ where: { orderId: o.id, kind: 'TTN' } })).toBe(1);
  });

  it('загрузка вручную не связывает старый PDF с изменившимся номером', async () => {
    const o = await make({ deliveryNumber: A });
    vi.spyOn(files, 'store').mockImplementation(async () => {
      await prisma.order.update({ where: { id: o.id }, data: { deliveryNumber: B } });
      return { key: 'old.pdf' } as never;
    });
    await expect(orders.attachTtnFile(o.id, { buffer: Buffer.from('%PDF-1.4'), originalName: 'old.pdf' }, undefined))
      .rejects.toMatchObject({ status: 409 });
    expect(await row(o.id)).toMatchObject({ deliveryNumber: B, ttnFileKey: null });
  });
});
