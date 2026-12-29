import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAS_TEST_DB } from './setup';
const { prisma } = await import('@/lib/prisma');
const { history, historyQuery } = await import('@/modules/crm/request-history');
const settings = await import('@/modules/settings/settings.service');
const sd = await import('@/modules/crm/salesdrive/salesdrive.client');
const limiter = await import('@/modules/crm/salesdrive/salesdrive.rate-limiter');
const { downloadTtnPdf } = await import('@/modules/orders/ttn-pdf.service');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(new Date());
const query = (extra = {}) => historyQuery.parse({ from: today, to: today, ...extra });
const base = { provider: 'salesdrive', endpoint: '/api/order/list/' };
it('validates the date range, filters and rotation', () => {
  for (const q of [
    { from: '2026-02-30' },
    { from: '2026-01-02', to: '2026-01-01' },
    { page: 0 },
    { crmId: '1?' },
    { operation: 'bad' }
  ])
    expect(() => query(q)).toThrow();
  expect(settings.crmHistorySchema.parse({}).days).toBe(30);
  expect(settings.crmHistorySchema.safeParse({ days: 1 }).success).toBe(false);
});
describe.skipIf(!HAS_TEST_DB)('SalesDrive request history', () => {
  beforeEach(async () => {
    await prisma.crmRequestLog.deleteMany();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    await prisma.crmRequestLog.deleteMany();
    await prisma.appSetting.deleteMany({ where: { key: 'crmHistory' } });
    await prisma.$disconnect();
  });
  it('one log per slot, status, channel, order, page and attempts without secrets', async () => {
    const mock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ data: [{ phone: 'private-sample' }] }))
      .mockResolvedValueOnce(Response.json({ success: false, message: 'private-sample' }))
      .mockResolvedValueOnce(new Response('', { status: 429 }))
      .mockRejectedValueOnce(new Error('private-sample'))
      .mockResolvedValueOnce(Response.json({ success: true, data: { orderId: 123 } }))
      .mockResolvedValueOnce(Response.json({ success: false, message: 'private-sample' }));
    await sd.listOrders(
      { filter: { id: { from: 123, to: 123 }, phone: 'private-sample' }, page: 2 },
      { manual: true, operation: 'refresh' }
    );
    await expect(
      sd.updateOrder(123, { secret: 'private-sample' }, { attempt: 2, operation: 'taskStatus' })
    ).rejects.toThrow();
    await expect(sd.listOrders({}, { operation: 'sync' })).rejects.toThrow(limiter.CrmRateLimitError);
    await expect(sd.listOrders({})).rejects.toThrow();
    await sd.createOrder([]);
    await expect(sd.getDictionary('statuses')).rejects.toThrow();
    const a = await history(query());
    expect(a.total).toMatchObject({ api: 6, pdf: 0, errors: 4, manual: 1, limited: 1, repeated: 1 });
    expect(a.rateLimit.day.used).toBe(6);
    expect(JSON.stringify(a)).not.toContain('private-sample');
    expect((await history(query({ crmId: '123' }))).total.total).toBe(3);
    expect((await history(query({ operation: 'refresh', source: 'manual' }))).rows[0]).toMatchObject({
      crmId: '123',
      requestPage: 2
    });
    expect((await history(query({ result: 'repeated' }))).rows[0]).toMatchObject({
      attempt: 2,
      result: 'error',
      statusCode: 200
    });
    expect((await history(query({ result: 'network' }))).total.total).toBe(1);
    expect((await history(query({ result: '429' }))).total.total).toBe(1);
    expect(mock).toHaveBeenCalledTimes(6);
  });
  it('fallback PDF and invalid HTML are separate from the API quota', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('<html/>'))
      .mockResolvedValueOnce(new Response('%PDF-1.7'));
    await downloadTtnPdf('9999999', '{base}/nova-poshta/print-marking/{ttn}/1/?formId=1', {
      crmId: '34',
      manual: false,
      attempt: 1
    });
    const h = await history(query({ channel: 'pdf' }));
    expect(h.total).toMatchObject({ api: 0, pdf: 2, errors: 1 });
    expect(h.rows.map(r => r.operation)).toEqual(['pdf1', 'pdf2']);
    expect(JSON.stringify(h)).not.toContain('9999999');
    expect(h.rateLimit.day.used).toBe(0);
  });
  it('Kyiv midnight in summer + winter, history before migration and pagination', async () => {
    await prisma.crmRequestLog.createMany({
      data: [
        '2026-06-01T20:59:59.999Z',
        '2026-06-01T21:00Z',
        '2026-06-02T21:00Z',
        '2026-12-01T21:59:59.999Z',
        '2026-12-01T22:00Z'
      ].map(v => ({ ...base, createdAt: new Date(v), statusCode: 200, durationMs: 12 }))
    });
    for (const d of ['2026-06-02', '2026-12-02']) {
      const h = await history(query({ from: d, to: d, source: 'unknown' }));
      expect(h.daily).toHaveLength(1);
      expect(h.daily[0]).toMatchObject({ day: d, total: 1 });
      expect(h.rows[0]).toMatchObject({ manual: null, operation: 'legacy' });
    }
    const d = '2026-03-29';
    await prisma.crmRequestLog.createMany({
      data: Array.from({ length: 51 }, () => ({ ...base, createdAt: new Date('2026-03-29T09:00Z') }))
    });
    const page = await history(query({ from: d, to: d, page: 2 }));
    expect(page.rows.length).toBe(1);
    expect(page.total.api).toBe(51);
  });
  it('rotation preserves the entire rate window, and local blocks consume no slots', async () => {
    const old = new Date(Date.now() - 5 * 86400000);
    await settings.update('crmHistory', { days: 2 });
    await prisma.crmRequestLog.createMany({
      data: [
        { ...base, createdAt: old },
        { ...base, provider: 'salesdrive_pdf', createdAt: old },
        { ...base, provider: 'other', createdAt: old },
        { ...base, createdAt: new Date(Date.now() - 23 * 3600000) }
      ]
    });
    expect(await limiter.purgeOld()).toBe(2);
    expect((await limiter.usage()).day.used).toBe(1);
    const n = (await limiter.usage()).minute.limit;
    await prisma.crmRequestLog.createMany({ data: Array.from({ length: n }, () => base) });
    await expect(limiter.acquireSlot(base.endpoint, { noWait: true })).rejects.toThrow(limiter.CrmRateLimitError);
    expect(await prisma.crmRequestLog.count()).toBe(n + 2);
  });
});
