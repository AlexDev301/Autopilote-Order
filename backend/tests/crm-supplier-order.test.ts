import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { HAS_TEST_DB } from './setup';

const { prisma } = await import('@/lib/prisma');
const { env } = await import('@/config/env');
const { pushSupplierOrderIds } = await import('@/modules/crm/crm-task-status');

describe.skipIf(!HAS_TEST_DB)('Номер заказа у поставщика -> колонка CRM', () => {
  const before = env.SALESDRIVE_FIELD_SUPPLIER_ORDER;
  const before2 = env.SALESDRIVE_FIELD_TASK_STATUS;
  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE orders, order_items, customers, crm_outbox RESTART IDENTITY CASCADE');
    (env as Record<string, unknown>).SALESDRIVE_FIELD_SUPPLIER_ORDER = 'supplierOrderNo';
    // Колонка статуса не указана - номер всё равно пишется
    (env as Record<string, unknown>).SALESDRIVE_FIELD_TASK_STATUS = undefined;
  });
  afterAll(async () => {
    (env as Record<string, unknown>).SALESDRIVE_FIELD_SUPPLIER_ORDER = before;
    (env as Record<string, unknown>).SALESDRIVE_FIELD_TASK_STATUS = before2;
    await prisma.$disconnect();
  });

  const order = async (supplierOrderId: string | null) => {
    const c = await prisma.customer.create({ data: { first_name: 'x' } });
    return prisma.order.create({ data: { originalId: '777', customerId: c.id, autoOrder: true, supplierOrderId } });
  };

  it('появился номер - одна запись в очередь CRM; повторно не шлём; сменили до отправки - запись обновляется', async () => {
    const o = await order(null);
    expect(await pushSupplierOrderIds()).toBe(0);
    await prisma.order.update({ where: { id: o.id }, data: { supplierOrderId: '48665367' } });
    expect(await pushSupplierOrderIds()).toBe(1);
    expect(await pushSupplierOrderIds()).toBe(0);
    let rows = await prisma.crmOutbox.findMany({ where: { orderId: o.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'SUPPLIER_ORDER', crmId: '777', data: { supplierOrderNo: '48665367' } });

    await prisma.order.update({ where: { id: o.id }, data: { supplierOrderId: '48665368' } });
    expect(await pushSupplierOrderIds()).toBe(1);
    rows = await prisma.crmOutbox.findMany({ where: { orderId: o.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.data).toEqual({ supplierOrderNo: '48665368' });
  });

  it('колонка не указана - ничего не пишем', async () => {
    (env as Record<string, unknown>).SALESDRIVE_FIELD_SUPPLIER_ORDER = undefined;
    await order('48665367');
    expect(await pushSupplierOrderIds()).toBe(0);
    expect(await prisma.crmOutbox.count()).toBe(0);
  });
});
