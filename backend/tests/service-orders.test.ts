import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAS_TEST_DB } from './setup';

// SalesDrive - заглушка: считаем вызовы
const calls = { create: [] as unknown[], update: [] as unknown[] };
let createResult: { crmId: string | null } = { crmId: '777' };
let failCreate = false;
vi.mock('@/modules/crm/salesdrive/salesdrive.client', async orig => ({
  ...(await orig<typeof import('@/modules/crm/salesdrive/salesdrive.client')>()),
  createOrder: async (products: unknown) => {
    if (failCreate) throw new Error('SalesDrive HTTP 500');
    calls.create.push(products);
    return { ...createResult, raw: {} };
  },
  updateOrder: async (id: string, data: unknown) => {
    calls.update.push({ id, data });
    return {};
  }
}));

const { prisma } = await import('@/lib/prisma');
const so = await import('@/modules/service-orders/service-orders.service');

describe('Расписание сервисных заявок (Europe/Kyiv)', () => {
  const tz = 'Europe/Kyiv';
  it('местное время → UTC, в т.ч. летнее время', () => {
    expect(so.zonedToUtc(2026, 12, 17, 9, 0, tz).toISOString()).toBe('2026-12-17T07:00:00.000Z');
    expect(so.zonedToUtc(2026, 7, 1, 9, 0, tz).toISOString()).toBe('2026-07-01T06:00:00.000Z');
  });
  it('каждый день: сегодня, если время не прошло, иначе завтра', () => {
    const from = new Date('2026-12-17T06:30:00Z'); // 08:30 по Киеву
    expect(so.nextRun({ scheduleType: 'DAILY', time: '09:00' }, from, tz)?.toISOString()).toBe('2026-12-17T07:00:00.000Z');
    expect(so.nextRun({ scheduleType: 'DAILY', time: '08:00' }, from, tz)?.toISOString()).toBe('2026-12-18T06:00:00.000Z');
  });
  it('дни недели: 17.12.2026 - четверг; только пн → 21.12', () => {
    const from = new Date('2026-12-17T06:30:00Z');
    expect(so.nextRun({ scheduleType: 'DAILY', time: '09:00', weekdays: [1] }, from, tz)?.toISOString()).toBe('2026-12-21T07:00:00.000Z');
    expect(so.nextRun({ scheduleType: 'DAILY', time: '09:00', weekdays: [4] }, from, tz)?.toISOString()).toBe('2026-12-17T07:00:00.000Z');
  });
  it('один раз: прошедшее время - запуска нет', () => {
    const from = new Date('2026-12-17T06:30:00Z');
    expect(so.nextRun({ scheduleType: 'ONCE', runAt: new Date('2026-12-17T06:00:00Z') }, from)).toBeNull();
    expect(so.nextRun({ scheduleType: 'ONCE', runAt: new Date('2026-12-18T06:00:00Z') }, from)?.toISOString()).toBe('2026-12-18T06:00:00.000Z');
  });
  it('валидация: товары, время', () => {
    expect(so.createTaskSchema.safeParse({ name: 'x', statusId: 1, items: [], scheduleType: 'DAILY', time: '09:00' }).success).toBe(false);
    expect(so.createTaskSchema.safeParse({ name: 'x', statusId: 1, items: [{ sku: 'A' }], scheduleType: 'DAILY' }).success).toBe(false);
    expect(so.createTaskSchema.safeParse({ name: 'x', statusId: 1, items: [{ sku: 'A' }], scheduleType: 'DAILY', time: '25:00' }).success).toBe(false);
    const ok = so.createTaskSchema.parse({ name: 'x', statusId: 1, items: [{ sku: 'A' }], scheduleType: 'DAILY', time: '09:00' });
    expect(ok.items[0]?.quantity).toBe(1);
  });
});

describe.skipIf(!HAS_TEST_DB)('Сервисные заявки: создание в CRM', () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE service_order_tasks, products, tickets RESTART IDENTITY CASCADE');
    calls.create.length = 0;
    calls.update.length = 0;
    createResult = { crmId: '777' };
    failCreate = false;
  });
  afterAll(() => prisma.$disconnect());

  it('товар по артикулу из базы: ID в CRM, название, цена; цена из задачи важнее', async () => {
    await prisma.product.create({ data: { name: 'Кросівки', article: 'AB-1', crmId: '555', price: 1200 } });
    const r = await so.resolveItems([
      { sku: 'ab-1', quantity: 2 },
      { sku: 'AB-1', quantity: 1, price: 999 },
      { sku: 'NONE-9', quantity: 1, price: null }
    ]);
    expect(r[0]).toMatchObject({ name: 'Кросівки', crmProductId: '555', price: 1200, quantity: 2, source: 'crm' });
    expect(r[1]?.price).toBe(999);
    expect(r[2]).toMatchObject({ name: 'NONE-9', crmProductId: null, price: 0, source: 'none' });
  });

  it('по расписанию: заявка создана, статус поставлен, журнал; повторно - нет', async () => {
    await prisma.product.create({ data: { name: 'Кросівки', article: 'AB-1', crmId: '555', price: 1200 } });
    const t = await so.create({ name: 'Ежедневная', enabled: true, statusId: 12, items: [{ sku: 'AB-1', quantity: 2 }, { sku: 'X-2', quantity: 1, price: 50 }], scheduleType: 'DAILY', time: '09:00', weekdays: [] });
    expect(t.nextRunAt).toBeInstanceOf(Date);
    const at = new Date(t.nextRunAt!.getTime() + 1000);
    expect(await so.processDue(at)).toBe(1);
    expect(await so.processDue(at)).toBe(0); // уже сдвинута на следующий день
    expect(calls.create[0]).toEqual([
      { id: '555', name: 'Кросівки', sku: 'AB-1', costPerItem: 1200, amount: 2 },
      { id: 'X-2', name: 'X-2', sku: 'X-2', costPerItem: 50, amount: 1 }
    ]);
    expect(calls.update[0]).toEqual({ id: '777', data: { statusId: 12 } });
    const after = await prisma.serviceOrderTask.findUniqueOrThrow({ where: { id: t.id } });
    expect(after).toMatchObject({ lastOk: true, lastCrmId: '777', runsCount: 1, enabled: true });
    expect(after.nextRunAt!.getTime() - t.nextRunAt!.getTime()).toBe(86_400_000);
    expect((await so.runs(t.id))[0]).toMatchObject({ ok: true, crmOrderId: '777', manual: false });
  });

  it('один раз: после запуска выключается; ошибка CRM - тикет; без номера заявки - предупреждение', async () => {
    const runAt = new Date(Date.now() + 60_000);
    const t = await so.create({ name: 'Разовая', enabled: true, statusId: 3, items: [{ sku: 'A', quantity: 1 }], scheduleType: 'ONCE', runAt, weekdays: [] });
    failCreate = true;
    expect(await so.processDue(new Date(runAt.getTime() + 1000))).toBe(1);
    const after = await prisma.serviceOrderTask.findUniqueOrThrow({ where: { id: t.id } });
    expect(after).toMatchObject({ enabled: false, nextRunAt: null, lastOk: false });
    expect(after.lastError).toContain('500');
    expect(await prisma.ticket.count({ where: { dedupeKey: `service-order:${t.id}` } })).toBe(1);

    failCreate = false;
    createResult = { crmId: null };
    const r = await so.runNow(t.id);
    expect(r.ok).toBe(false);
    expect(r.error).toContain('номер');
    expect(calls.update).toHaveLength(0);
  });

  it('разовая на прошедшее время не создаётся; правка пересчитывает следующий запуск', async () => {
    await expect(
      so.create({ name: 'x', enabled: true, statusId: 1, items: [{ sku: 'A', quantity: 1 }], scheduleType: 'ONCE', runAt: new Date(Date.now() - 1000), weekdays: [] })
    ).rejects.toMatchObject({ status: 400 });
    const t = await so.create({ name: 'x', enabled: true, statusId: 1, items: [{ sku: 'A', quantity: 1 }], scheduleType: 'DAILY', time: '09:00', weekdays: [] });
    const off = await so.update(t.id, { enabled: false });
    expect(off).toMatchObject({ enabled: false, nextRunAt: null });
    const on = await so.update(t.id, { enabled: true, time: '10:30' });
    expect(on.nextRunAt).toBeInstanceOf(Date);
    expect(on.time).toBe('10:30');
  });
});
