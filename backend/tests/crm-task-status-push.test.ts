import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { HAS_TEST_DB } from './setup';

const { prisma } = await import('@/lib/prisma');
const { env } = await import('@/config/env');
const settings = await import('@/modules/settings/settings.service');
const taskStatus = await import('@/modules/crm/crm-task-status');

describe.skipIf(!HAS_TEST_DB)('Колонка «Статус автозаказа»: выключение и выбор статусов', () => {
  const saved = {
    w: env.SALESDRIVE_WRITEBACK_ENABLED,
    k: env.SALESDRIVE_API_KEY,
    f: env.SALESDRIVE_FIELD_TASK_STATUS
  };
  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE orders, customers, crm_outbox, app_settings RESTART IDENTITY CASCADE');
    settings.invalidateCache();
    Object.assign(env, { SALESDRIVE_WRITEBACK_ENABLED: true, SALESDRIVE_API_KEY: env.SALESDRIVE_API_KEY || 'test-key', SALESDRIVE_FIELD_TASK_STATUS: 'statusAvtozamovlenna' });
  });
  afterAll(async () => {
    Object.assign(env, { SALESDRIVE_WRITEBACK_ENABLED: saved.w, SALESDRIVE_API_KEY: saved.k, SALESDRIVE_FIELD_TASK_STATUS: saved.f });
    await prisma.$disconnect();
  });

  // Задание без поставщика - статус для CRM «NO_SUPPLIER»
  const order = async () => {
    const c = await prisma.customer.create({ data: { first_name: 'x' } });
    return prisma.order.create({ data: { originalId: String(Math.floor(Math.random() * 1e6)), customerId: c.id, autoOrder: true, taskStatus: 'NEW' } });
  };
  const outbox = () => prisma.crmOutbox.count({ where: { kind: 'TASK_STATUS' } });

  it('по умолчанию передаётся', async () => {
    const o = await order();
    expect(await taskStatus.pushTaskStatuses()).toBe(1);
    expect(await outbox()).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).crmTaskStatus).toBe('NO_SUPPLIER');
  });

  it('выключено - ни одного запроса; включили - отправляется актуальный статус', async () => {
    await settings.update('crmTaskStatusValues', { enabled: false });
    const o = await order();
    expect(await taskStatus.pushTaskStatuses()).toBe(0);
    expect(await outbox()).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).crmTaskStatus).toBeNull();

    // PATCH только со значениями не включает передачу обратно
    await settings.update('crmTaskStatusValues', { values: { NEW: 5 } });
    expect((await settings.get('crmTaskStatusValues')).enabled).toBe(false);

    await settings.update('crmTaskStatusValues', { enabled: true });
    expect(await taskStatus.pushTaskStatuses()).toBe(1);
  });

  it('статус в списке «не передавать» - без запроса, но отмечен обработанным (не проверяется каждый раз)', async () => {
    await settings.update('crmTaskStatusValues', { skip: ['NO_SUPPLIER'] });
    const o = await order();
    expect(await taskStatus.pushTaskStatuses()).toBe(0);
    expect(await outbox()).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).crmTaskStatus).toBe('NO_SUPPLIER');
  });
});
