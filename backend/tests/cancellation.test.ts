import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAS_TEST_DB } from './setup';
import { prisma } from '@/lib/prisma';
import { blockedStatus } from '@/modules/suppliers/supplier-statuses.service';
import * as jobs from '@/modules/orders/cancellation.service';
import * as templates from '@/modules/templates/templates.service';
import { saveTemplateSchema } from '@/modules/templates/templates.schema';
import * as settings from '@/modules/settings/settings.service';
import * as sd from '@/modules/crm/salesdrive/salesdrive.client';
import { handleRefusal } from '@/modules/crm/refusal-monitor.service';
import { optDrop } from '@/modules/suppliers/api/opt-drop';
import { encrypt } from '@/lib/crypto';

const status = { action: 'READ', fieldKey: 'supplierStatus', selector: '.status', name: 'Статус' };
const steps = [
  { ...status, fieldKey: 'supplierOrderId', selector: '.number' },
  status,
  { action: 'CLICK', name: 'Отменить', selector: 'button' },
  status
];
const template = {
  kind: 'CANCEL',
  forms: [
    { pageType: 'OTHER', name: 'Отмена', urlPattern: 'https://example.test/order/{{order.supplierOrderId}}', steps }
  ]
};
const auth = { type: 'apiKey' as const, apiKeyId: 5, name: 'runner', prefix: 'test', scopes: ['orders:write'] };
it('requires both status reads and exactly one attempt per click', () => {
  expect(saveTemplateSchema.safeParse(template).success).toBe(true);
  for (const bad of [steps.slice(1), steps.slice(0, -1), steps.map(s => ({ ...s, attempts: 2 }))]) {
    expect(saveTemplateSchema.safeParse({ ...template, forms: [{ ...template.forms[0], steps: bad }] }).success).toBe(
      false
    );
  }
});
it('rejects shipped and handed-off states even when checked', () => {
  for (const code of [
    'sent',
    'accepted:data_gave',
    'Прийнятий · Передано на пошту',
    'Відправлений',
    'completed',
    'Отправлен'
  ]) {
    expect(blockedStatus(code)).toBe(true);
  }
});
describe.skipIf(!HAS_TEST_DB)('CRM refusal cancellation', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    await prisma.$executeRawUnsafe(
      'TRUNCATE orders, customers, supplies, suppliers_templates, tickets RESTART IDENTITY CASCADE'
    );
    await settings.update('refusalMonitoring', { enabled: true, statusIds: [77] });
    vi.spyOn(sd, 'listOrders').mockResolvedValue({ data: [{ id: 101, statusId: 77 }] } as never);
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await settings.update('refusalMonitoring', { enabled: false, statusIds: [] });
    await prisma.$disconnect();
  });
  async function prepare(enabled = true, api = false) {
    const { id: supplierId } = await prisma.supplier.create({
      data: { name: 'Drop', apiProvider: 'opt-drop', apiMonitor: api, apiToken: api ? encrypt('test') : null }
    });
    await templates.save(supplierId, saveTemplateSchema.parse(template));
    await prisma.supplierStatus.createMany({
      data: [
        { supplierId, name: 'Новий', key: 'new', code: 'new', canCancel: enabled },
        { supplierId, name: 'Скасований', key: 'canceled', code: 'canceled', isCancel: true }
      ]
    });
    const customer = await prisma.customer.create({ data: { first_name: 'Test' } });
    const order = await prisma.order.create({
      data: {
        customerId: customer.id,
        originalId: '101',
        supplierId,
        supplierOrderId: '12345678',
        taskStatus: 'COMPLETED',
        ttnMode: 'OWN_TTN',
        deliveryNumber: '20450000000001',
        placedAt: new Date()
      }
    });
    await handleRefusal(order.id, { source: 'monitor', crmStatusId: 77 });
    return order.id;
  }
  const guard = (checkToken: string) => ({ checkToken, supplierOrderId: '12345678', supplierStatus: 'Новий' });
  it('times out without reissuing or accepting late clicks', async () => {
    const id = await prepare();
    const dto = guard((await jobs.claim(undefined, auth))!.checkToken);
    await prisma.supplierCancellation.update({
      where: { orderId: id },
      data: { createdAt: new Date(Date.now() - 16 * 60000) }
    });
    await jobs.expire();
    expect((await jobs.authorize(id, dto, auth)).allowed).toBe(false);
    expect(await jobs.claim(undefined, auth)).toBeNull();
    expect(await prisma.ticket.count({ where: { dedupeKey: 'cancel:manual:' + id } })).toBe(1);
  });
  it('does nothing by default', async () => {
    await prepare(false);
    expect(await jobs.claim(undefined, auth)).toBeNull();
  });
  it('claims once, checks the CRM and accepts a verified result with an existing TTN', async () => {
    const id = await prepare();
    const list = await Promise.all([jobs.claim(undefined, auth), jobs.claim(undefined, auth)]);
    expect(list.filter(Boolean)).toHaveLength(1);
    const job = list.find(Boolean)!;
    expect(job.plan.pages[0]?.url).toContain('12345678');
    const dto = guard(job.checkToken);
    expect((await jobs.authorize(id, dto, { ...auth, apiKeyId: 6 })).allowed).toBe(false);
    expect((await jobs.authorize(id, dto, auth)).allowed).toBe(true);
    expect((await jobs.authorize(id, dto, auth)).allowed).toBe(false);
    await jobs.report(
      id,
      { checkToken: dto.checkToken, success: true, fields: { supplierStatus: 'Скасований' } },
      auth
    );
    expect(await prisma.order.findUnique({ where: { id } })).toMatchObject({
      taskStatus: 'CANCELED',
      canceledBy: 'REFUSAL',
      deliveryNumber: '20450000000001'
    });
    expect(await jobs.claim(undefined, auth)).toBeNull();
  });
  it('blocks a changed CRM status, different order, unknown state or removed permission', async () => {
    const id = await prepare();
    const dto = guard((await jobs.claim(undefined, auth))!.checkToken);
    vi.mocked(sd.listOrders).mockResolvedValueOnce({ data: [{ id: 101, statusId: 2 }] } as never);
    expect((await jobs.authorize(id, dto, auth)).allowed).toBe(false);
    expect((await jobs.authorize(id, { ...dto, supplierOrderId: '12345679' }, auth)).allowed).toBe(false);
    expect((await jobs.authorize(id, { ...dto, supplierStatus: 'unknown' }, auth)).allowed).toBe(false);
    await prisma.supplierStatus.updateMany({ data: { canCancel: false } });
    expect((await jobs.authorize(id, dto, auth)).allowed).toBe(false);
  });
  it('rejects stale page data if Opt-Drop already shipped, never marks an unverified cancellation', async () => {
    const id = await prepare(true, true);
    const dto = guard((await jobs.claim(undefined, auth))!.checkToken);
    const state = { id: '12345678', statusCode: 'sent', status: 'Відправлений', ttn: null };
    vi.spyOn(optDrop, 'fetchOrders')
      .mockResolvedValueOnce({ orders: [state], notFound: [] })
      .mockResolvedValueOnce({ orders: [{ ...state, statusCode: 'new', status: 'Новий' }], notFound: [] });
    expect((await jobs.authorize(id, dto, auth)).allowed).toBe(false);
    expect((await jobs.authorize(id, dto, auth)).allowed).toBe(true);
    await jobs.report(id, { checkToken: dto.checkToken, success: true, fields: { supplierStatus: 'new' } }, auth);
    expect(await prisma.order.findUnique({ where: { id } })).toMatchObject({
      taskStatus: 'COMPLETED',
      supplierCanceledAt: null
    });
    expect(await jobs.claim(undefined, auth)).toBeNull();
  });
});
