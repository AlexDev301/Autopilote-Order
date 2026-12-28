import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAS_TEST_DB } from './setup';
import type { Order } from '@/generated/prisma/client';
const { prisma } = await import('@/lib/prisma');
const { encrypt } = await import('@/lib/crypto');
const { runBulk, bulkSchema } = await import('@/modules/orders/bulk');
const { orderSelection } = await import('@/modules/orders/order-totals');
const { listOrdersQuerySchema } = await import('@/modules/orders/orders.schema');
const admin = { type: 'user', role: 'ADMIN', username: 'test', userId: 1 } as const;
const operator = { ...admin, role: 'OPERATOR' } as const;
const row = (o: Order) => ({ id: o.id, updatedAt: o.updatedAt.toISOString() });
const input = { id: 1, updatedAt: new Date().toISOString() };
it('принимает только явные уникальные ID и не поддерживает обход защиты от дублей', () => {
  for (const body of [
    { action: 'RETRY', rows: [] },
    { action: 'CANCEL', rows: [input, input] },
    { action: 'RETRY', rows: [input], force: true },
    { action: 'CHECK', rows: [{ ...input, id: 0 }] }
  ])
    expect(bulkSchema.safeParse(body).success).toBe(false);
});
describe.skipIf(!HAS_TEST_DB)('Массовые действия по снимку', () => {
  let supplierId: number, customerId: number;
  const api = vi.fn<typeof fetch>();
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE orders, order_items, customers, supplies, suppliers_templates, supplier_statuses, tickets, crm_outbox, crm_request_log, app_settings RESTART IDENTITY CASCADE'
    );
    supplierId = (
      await prisma.supplier.create({
        data: { name: 'Opt', apiMonitor: true, apiProvider: 'opt-drop', apiToken: encrypt('test') }
      })
    ).id;
    customerId = (await prisma.customer.create({ data: { first_name: 'Test' } })).id;
    api.mockReset();
    vi.stubGlobal('fetch', api);
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(() => prisma.$disconnect());
  function create(originalId: string, extra: Record<string, unknown> = {}) {
    return prisma.order.create({
      data: { customerId, supplierId, originalId, taskStatus: 'FAILED', autoOrder: true, ...extra }
    });
  }
  it('выбор по фильтру охватывает все страницы и не захватывает новые заказы', async () => {
    const a = await create('111');
    const b = await create('112');
    const c = await create('113', { taskStatus: 'NEW' });
    const selected = (await orderSelection(
      prisma,
      listOrdersQuerySchema.parse({ taskStatus: 'FAILED', supplierId, limit: 1, page: 2 })
    )) as Order[];
    expect(selected.map((o) => o.id)).toEqual([b.id, a.id]);
    const d = await create('114');
    const results = await runBulk({ action: 'CANCEL', rows: selected.map(row) }, operator);
    expect(results.map((v) => v.state)).toEqual(['ok', 'ok']);
    expect(
      (await prisma.order.findMany({ where: { taskStatus: { not: 'CANCELED' } }, orderBy: { id: 'asc' } })).map((o) => o.id)
    ).toEqual([c.id, d.id]);
    expect(await prisma.crmOutbox.count()).toBe(0);
    expect(await prisma.supplierCancellation.count()).toBe(0);
  });
  it('повтор возвращает безопасную ошибку, пропускает изменённые, размещённые, сомнительные и отказы', async () => {
    const a = await create('101'),
      b = await create('102', { placedAt: new Date() }),
      c = await create('103', { placementUncertain: true }),
      d = await create('104', { refusedAt: new Date() }),
      e = await create('105');
    await prisma.order.update({ where: { id: e.id }, data: { updatedAt: new Date(0) } });
    const rows = [a, b, c, d, e].map(row);
    expect((await runBulk({ action: 'RETRY', rows }, operator)).map((v) => v.state)).toEqual([
      'queued',
      'skip',
      'skip',
      'skip',
      'skip'
    ]);
    expect(await prisma.order.count({ where: { taskStatus: 'NEW' } })).toBe(1);
    expect((await runBulk({ action: 'RETRY', rows }, operator)).every((r) => r.state === 'skip')).toBe(true);
  });
  it('смена статуса и замена ТТН только администратором, активное оформление защищено', async () => {
    const a = await create('101'),
      b = await create('102', { taskStatus: 'PROCESSING' });
    const rows = [a, b].map(row);
    for (const action of ['CONFIRM', 'COMPLETED', 'FAILED'] as const)
      await expect(runBulk({ action, rows }, operator)).rejects.toMatchObject({ status: 403 });
    expect((await runBulk({ action: 'COMPLETED', rows }, admin)).map((r) => r.state)).toEqual(['ok', 'skip']);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a.id } })).manualTaskChange).toMatchObject({
      to: 'COMPLETED',
      userId: 1
    });
  });
  it('через API запрашивает только выбранную группу, подтверждает только показанную замену', async () => {
    const from = '20450000000011',
      to = '20450000000012';
    const placed = { taskStatus: 'COMPLETED', deliveryNumber: from, placedAt: new Date(0), statusMonitorDone: true };
    const a = await create('101', { ...placed, supplierOrderId: '48665367' }),
      b = await create('102', { ...placed, supplierOrderId: '71414812' }),
      c = await create('103', { ...placed, supplierOrderId: '71414813' });
    api.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: 'success',
          message: '',
          not_found: [],
          data: [48665367, 71414812].map((id) => ({
            id,
            number: id,
            status: 'sent',
            user_status: { id: 1, name: 'Новий' },
            delivery: { id: 1, alias: 'newPost', ttn: to },
            build_status: null
          }))
        }),
        { status: 200 }
      )
    );
    const results = await runBulk({ action: 'CHECK', rows: [a, b].map(row) }, operator);
    expect(results.map((r) => r.state)).toEqual(['ok', 'ok']);
    expect(api).toHaveBeenCalledTimes(1);
    expect(String(api.mock.calls[0]![0])).toContain('48665367%2C71414812');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: c.id } })).supplierTtnReview).toBeNull();
    const verified = await prisma.order.findMany({ where: { id: { in: [a.id, b.id] } }, orderBy: { id: 'asc' } });
    const rows = verified.map((o, i) => ({
      ...row(o),
      review: { from, to: i === 1 ? from : to, at: (o.supplierTtnReview as { at: string }).at }
    }));
    expect((await runBulk({ action: 'CONFIRM', rows }, admin)).map((r) => r.state)).toEqual(['queued', 'skip']);
    expect(await prisma.crmOutbox.count({ where: { kind: 'TTN:confirmed' } })).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: b.id } })).deliveryNumber).toBe(from);
  });
  it('фильтр смены ТТН совпадает для строк, итогов и массового выбора', async () => {
    const {list}=await import('@/modules/orders/orders.service');
    const review={from:'20450000000001',to:'20450000000002',at:new Date().toISOString()};
    const base={taskStatus:'COMPLETED',paymentAmount:100};
    await create('501',{...base,supplierTtnReview:review});
    await create('502',{...base,supplierTtnAccepted:{...review,automatic:true}});
    await create('503',{...base,supplierTtnAccepted:{...review,automatic:false}});
    await create('504',{...base,supplierTtnReview:{...review,from:null}});
    await create('505',base);
    const pending=await create('506',{...base,supplierTtnAccepted:{...review,automatic:true}});
    const job=await prisma.crmOutbox.create({data:{orderId:pending.id,crmId:'506',kind:'TTN:auto',data:{}}});
    await prisma.order.update({where:{id:pending.id},data:{supplierTtnReview:{...review,autoId:job.id}}});
    for(const [ttnChange,expected] of Object.entries({REVIEW:['501'],MANUAL:['503'],AUTO:['502'],NEW:['504'],NONE:['505'],PENDING:['506'],ANY:['501','502','503','506']})){
      const q=listOrdersQuerySchema.parse({ttnChange,supplierId,includeTotals:'true'});
      const page=await list(q);
      expect(page.items.map(o=>o.originalId).sort()).toEqual(expected);
      if(ttnChange!=='ANY')expect(page.items[0]?.ttnChange).toBe(ttnChange);
      expect(Number(page.totals?.sales)).toBe(expected.length*100);
      const all=await orderSelection(prisma,q) as Order[];
      expect(all.map(o=>o.originalId).sort()).toEqual(expected);
      if(ttnChange==='PENDING')expect(all[0]?.supplierTtnReview).toBeNull();
    }
    await prisma.crmOutbox.update({where:{id:job.id},data:{status:'FAILED'}});
    expect((await list(listOrdersQuerySchema.parse({ttnChange:'REVIEW'}))).total).toBe(2);
  });
});
