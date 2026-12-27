import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAS_TEST_DB } from './setup';
import { prisma } from '@/lib/prisma';
import * as settings from '@/modules/settings/settings.service';
import * as sd from '@/modules/crm/salesdrive/salesdrive.client';
import { handleRefusal, runMonitor } from '@/modules/crm/refusal-monitor.service';
import { rememberStatusLabels } from '@/modules/crm/order-status';
import { processOutbox, enqueueStatus } from '@/modules/crm/crm-writeback.service';
import { manualChange } from '@/modules/orders/manual-actions';
import { getById, retry, list } from '@/modules/orders/orders.service';
import { listOrdersQuerySchema } from '@/modules/orders/orders.schema';
import { checkBeforeSubmit } from '@/modules/orders/check-before-submit';
import { saveTemplateSchema } from '@/modules/templates/templates.schema';
import { save } from '@/modules/templates/templates.service';
import { readFileSync } from 'node:fs';
import { claim, authorize } from '@/modules/orders/cancellation.service';

const admin = { userId: 1, role: 'ADMIN' };
const operator = { userId: 2, role: 'OPERATOR' };
const runner = { type: 'apiKey' as const, apiKeyId: 1, name: 'runner', prefix: 'test', scopes: ['orders:write'] };
describe.skipIf(!HAS_TEST_DB)('Статусы заявки, задания и отказ', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    await prisma.$executeRawUnsafe(
      'TRUNCATE orders, customers, supplies, suppliers_templates, tickets, crm_outbox, app_settings RESTART IDENTITY CASCADE'
    );
    await settings.update('crmStatuses', {
      items: [
        { id: 77, name: 'Відмова', roles: ['REFUSAL'] },
        { id: 61, name: 'Відправлено', roles: ['SHIPPED'] },
        { id: 42, name: 'Новий', roles: [] }
      ]
    });
    await settings.update('refusalMonitoring', { enabled: true, statusIds: [77] });
    vi.spyOn(sd, 'updateOrder').mockResolvedValue({});
    vi.spyOn(sd, 'listOrders').mockResolvedValue({ data: [{ id: 101, statusId: 77 }] });
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await prisma.$disconnect();
  });
  async function create() {
    const customer = await prisma.customer.create({ data: { first_name: 'Test' } });
    const supplier = await prisma.supplier.create({ data: { name: 'Drop', apiProvider: 'opt-drop' } });
    const o = await prisma.order.create({
      data: {
        customerId: customer.id,
        supplierId: supplier.id,
        originalId: '101',
        taskStatus: 'COMPLETED',
        crmStatusId: 42,
        deliveryNumber: '20450000000001',
        status: 'DELIVERING',
        placedAt: new Date(),
        supplierOrderId: '12345678'
      }
    });
    return { ...o, version: o.updatedAt.toISOString() };
  }
  async function enable(supplierId: number) {
    await save(
      supplierId,
      saveTemplateSchema.parse(
        JSON.parse(readFileSync(new URL('./fixtures/opt-drop-cancel.json', import.meta.url), 'utf8'))
      )
    );
    await prisma.supplierStatus.createMany({
      data: [
        { supplierId, name: 'Новий', key: 'new', code: 'new', canCancel: true },
        { supplierId, name: 'Скасований', key: 'canceled', code: 'canceled', isCancel: true }
      ]
    });
  }
  it('ТТН не подтверждает отправку, отказ виден в списке и карточке, уточнение сохраняет дату', async () => {
    const o = await create();
    await rememberStatusLabels({ fields: { statusId: { options: [{ value: 77, text: 'Відмова клієнта' }] } } });
    await handleRefusal(o.id, { source: 'sync', crmStatusId: 77 });
    const item = await getById(o.id);
    expect(item).toMatchObject({
      taskStatus: 'COMPLETED',
      crmStatusName: 'Відмова клієнта',
      refusalShipment: 'UNKNOWN'
    });
    const result = await list(listOrdersQuerySchema.parse({ taskStatus: 'REFUSED' }));
    expect(result.items[0]).toMatchObject({ id: o.id, crmRefusal: true, refusalShipment: 'UNKNOWN' });
    await manualChange(
      o.id,
      { action: 'REFUSAL', updatedAt: item.updatedAt.toISOString(), shipment: 'AFTER' },
      operator
    );
    expect(await getById(o.id)).toMatchObject({ refusalShipment: 'AFTER', refusedAt: item.refusedAt });
  });
  it('различает передачу на почту и упаковку, сохраняет зафиксированный этап', async () => {
    const o = await create();
    await prisma.order.update({
      where: { id: o.id },
      data: { supplierStatusAt: new Date(), supplierStatusCode: 'accepted:data_scan' }
    });
    await handleRefusal(o.id, { source: 'sync', crmStatusId: 77 });
    await prisma.order.update({ where: { id: o.id }, data: { supplierStatusCode: 'sent' } });
    expect((await getById(o.id)).refusalShipment).toBe('BEFORE');
  });
  it('после отправки не ставит отмену', async () => {
    const o = await create();
    await enable(o.supplierId!);
    await prisma.order.update({
      where: { id: o.id },
      data: { supplierStatusCode: 'accepted:data_gave', supplierStatusAt: new Date() }
    });
    await handleRefusal(o.id, { source: 'monitor', crmStatusId: 77 });
    expect((await getById(o.id)).refusalShipment).toBe('AFTER');
    expect(await prisma.supplierCancellation.count()).toBe(0);
  });
  it('показывает поздний отказ вне окна, не запуская автоматическую отмену', async () => {
    const o = await create();
    await prisma.order.update({
      where: { id: o.id },
      data: { autoOrder: false, createdAt: new Date(Date.now() - 40 * 86400000) }
    });
    await runMonitor();
    expect(await getById(o.id)).toMatchObject({
      taskStatus: 'COMPLETED',
      crmStatusId: 77,
      crmRefusal: true,
      refusedAt: null
    });
    expect(await prisma.supplierCancellation.count()).toBe(0);
    expect(await prisma.ticket.count()).toBe(0);
  });
  it('фиксирует отказ в очереди даже при выключенном мониторинге', async () => {
    const o = await create();
    await settings.update('refusalMonitoring', { enabled: false });
    const fresh = await prisma.order.update({
      where: { id: o.id },
      data: { taskStatus: 'NEW', autoOrder: true, placedAt: null, supplierOrderId: null }
    });
    await manualChange(
      o.id,
      { action: 'REFUSAL', shipment: 'BEFORE', updatedAt: fresh.updatedAt.toISOString() },
      operator
    );
    expect(await getById(o.id)).toMatchObject({
      taskStatus: 'CANCELED',
      canceledBy: 'REFUSAL',
      crmStatusId: 42,
      refusalShipment: 'BEFORE'
    });
    expect(await prisma.crmOutbox.count()).toBe(0);
  });
  it('передача посылки по роли статуса CRM блокирует отмену', async () => {
    const o = await create();
    await enable(o.supplierId!);
    await prisma.order.update({ where: { id: o.id }, data: { crmStatusId: 61 } });
    await handleRefusal(o.id, { source: 'monitor', crmStatusId: 77 });
    expect(await getById(o.id)).toMatchObject({ refusalShipment: 'AFTER' });
    expect(await prisma.supplierCancellation.count()).toBe(0);
  });
  it('ручной отказ с записью в CRM запускает ровно одну проверяемую отмену', async () => {
    const o = await create();
    await enable(o.supplierId!);
    vi.mocked(sd.listOrders).mockResolvedValueOnce({ data: [{ id: 101, statusId: 42 }] });
    await manualChange(o.id, { action: 'REFUSAL', updatedAt: o.version, shipment: 'BEFORE', crmStatusId: 77 }, admin);
    expect(await prisma.supplierCancellation.count()).toBe(0);
    expect((await processOutbox()).sent).toBe(1);
    expect(sd.updateOrder).toHaveBeenCalledWith('101', { statusId: 77 }, expect.anything());
    const job = await claim(undefined, runner);
    expect(job?.orderId).toBe(o.id);
    expect(await claim(undefined, runner)).toBeNull();
    expect(
      (
        await authorize(
          o.id,
          { checkToken: job!.checkToken, supplierOrderId: '12345678', supplierStatus: 'Новий' },
          runner
        )
      ).allowed
    ).toBe(true);
  });
  it('защищает CRM от запоздалой записи и ручной правки поверх новой версии', async () => {
    const o = await create();
    await manualChange(o.id, { action: 'CRM', crmStatusId: 61, updatedAt: o.version }, admin);
    expect((await processOutbox()).failed).toBe(1);
    expect(sd.updateOrder).not.toHaveBeenCalled();
    await manualChange(o.id, { action: 'REFUSAL', updatedAt: o.version, shipment: 'AFTER' }, operator);
    await enqueueStatus(o, 61, 'late');
    await processOutbox();
    expect(sd.updateOrder).not.toHaveBeenCalled();
  });
  it('проверяет права, версию, блокировку и сохраняет размещение', async () => {
    const o = await create();
    const edit = { action: 'TASK' as const, taskStatus: 'FAILED' as const, updatedAt: o.version };
    await expect(manualChange(o.id, edit, operator)).rejects.toMatchObject({ status: 403 });
    await manualChange(o.id, edit, admin);
    await expect(manualChange(o.id, { ...edit, taskStatus: 'CANCELED' }, admin)).rejects.toMatchObject({ status: 409 });
    expect(await getById(o.id)).toMatchObject({
      taskStatus: 'FAILED',
      crmStatusId: 42,
      supplierOrderId: o.supplierOrderId
    });
    expect(await prisma.crmOutbox.count()).toBe(0);
    await expect(retry(o.id)).rejects.toMatchObject({ status: 409 });
    const current = await prisma.order.update({
      where: { id: o.id },
      data: { taskStatus: 'PROCESSING', claimToken: 'active' }
    });
    await expect(
      manualChange(o.id, { ...edit, updatedAt: current.updatedAt.toISOString() }, admin)
    ).rejects.toMatchObject({ status: 409 });
    await manualChange(
      o.id,
      { action: 'REFUSAL', updatedAt: current.updatedAt.toISOString(), shipment: 'BEFORE' },
      operator
    );
    await expect(checkBeforeSubmit(o.id, 'active')).rejects.toMatchObject({ status: 409 });
    expect((await getById(o.id)).taskStatus).toBe('CANCELED');
    await expect(retry(o.id, true, { role: 'ADMIN' })).rejects.toMatchObject({ status: 409 });
  });
});
