import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { HAS_TEST_DB } from './setup';

// Импорты модулей - после setup (env задан)
const { prisma } = await import('@/lib/prisma');
const orders = await import('@/modules/orders/orders.service');
const sync = await import('@/modules/crm/crm-sync.service');
const { mapOrder } = await import('@/modules/crm/salesdrive/salesdrive.mapper');
const { sdOrderSchema } = await import('@/modules/crm/salesdrive/salesdrive.types');
const { HttpError } = await import('@/shared/errors/http-error');

type ApiKeyAuth = import('@/shared/types/express').ApiKeyAuth;
const bas: ApiKeyAuth = { type: 'apiKey', apiKeyId: 1, prefix: 'ao_test0001', name: 'BAS', scopes: ['*'] };

async function reset() {
  await prisma.$executeRawUnsafe(
    'TRUNCATE orders, order_items, products, customers, supplies, crm_outbox, tickets, "TicketScreenshot", app_settings, crm_sync_state RESTART IDENTITY CASCADE'
  );
}

async function supplier() {
  return prisma.supplier.create({ data: { name: 'Фортуна', crmId: 94, ttnMode: 'SUPPLIER_TTN' } });
}

/** Готовое к выдаче задание */
async function readyOrder(supplierId: number, crmId = String(1000 + Math.floor(Math.random() * 1e6))) {
  const customer = await prisma.customer.create({ data: { first_name: 'x' } });
  return prisma.order.create({
    data: { originalId: crmId, customerId: customer.id, taskStatus: 'NEW', autoOrder: true, supplierId, ttnMode: 'SUPPLIER_TTN' }
  });
}

const rawOrder = (id: number, updateAt: string, amount = 1) => ({
  id,
  statusId: 2,
  updateAt,
  avtozamovlenna_2: 1,
  primaryContact: { fName: 'Іван', lName: 'Петренко', phone: ['0501234567'] },
  products: [
    { productId: 55, text: 'Кросівки', sku: 'SH-1', parameter: '42', amount, price: 1000, postacalnik: 94 },
    { productId: 56, text: 'Шнурки', sku: 'SH-2', amount: 1, price: 50, postacalnik: 94 }
  ]
});

async function syncRaw(raw: ReturnType<typeof rawOrder>) {
  return sync.upsertOrder(mapOrder(sdOrderSchema.parse(raw)), raw);
}

async function expectStatus(p: Promise<unknown>, status: number) {
  const err = await p.then(() => null, e => e);
  expect(err, `ожидалась ошибка ${status}`).toBeInstanceOf(HttpError);
  expect((err as InstanceType<typeof HttpError>).status).toBe(status);
}

describe.skipIf(!HAS_TEST_DB)('Этап 1: двойные заказы у поставщика', () => {
  beforeEach(reset);
  afterAll(() => prisma.$disconnect());

  it('два параллельных claimNext не получают одно задание', async () => {
    const s = await supplier();
    await readyOrder(s.id);
    const [a, b] = await Promise.all([orders.claimNext({}, bas), orders.claimNext({}, bas)]);
    expect([a, b].filter(Boolean)).toHaveLength(1);

    await readyOrder(s.id);
    await readyOrder(s.id);
    const [c, d] = await Promise.all([orders.claimNext({}, bas), orders.claimNext({}, bas)]);
    expect(c && d).toBeTruthy();
    expect(c!.id).not.toBe(d!.id);
    expect(c!.claimToken).not.toBe(d!.claimToken);
  });

  it('комментарий для поставщика из колонки CRM: сохраняется зашифрованным, пусто - null', async () => {
    const { env } = await import('@/config/env');
    (env as Record<string, unknown>).SALESDRIVE_FIELD_SUPPLIER_COMMENT = 'komentarPostachalnyku';
    try {
      const r = await syncRaw({ ...rawOrder(5003, '2026-12-13 10:00:00'), komentarPostachalnyku: '  Без дзвінка  ' } as never);
      const row = await prisma.order.findUniqueOrThrow({ where: { id: r.orderId! } });
      expect(row.supplierComment).not.toBe('Без дзвінка');
      expect((await orders.getById(r.orderId!)).supplierComment).toBe('Без дзвінка');
      await syncRaw({ ...rawOrder(5003, '2026-12-13 11:00:00'), komentarPostachalnyku: '' } as never);
      expect((await orders.getById(r.orderId!)).supplierComment).toBeNull();
    } finally {
      (env as Record<string, unknown>).SALESDRIVE_FIELD_SUPPLIER_COMMENT = undefined;
    }
  });

  it('поставщик из CRM («Постачальник») не назначается и не сопоставляется: задание без поставщика, тикета «не сопоставлен» нет', async () => {
    await prisma.supplier.create({ data: { name: 'Фортуна', crmId: 94 } });
    const r = await syncRaw(rawOrder(5002, '2026-12-13 10:00:00'));
    expect(await prisma.order.findUniqueOrThrow({ where: { id: r.orderId! } })).toMatchObject({ supplierId: null, errorMessage: null });
    expect(await prisma.ticket.count({ where: { dedupeKey: { startsWith: 'crm:supplier-unknown' } } })).toBe(0);
    expect(await prisma.ticket.count({ where: { dedupeKey: `order:${r.orderId}:supplier` } })).toBe(0);
    expect(await orders.claimNext({}, bas)).toBeNull();
  });

  it('claim → синхронизация: статус остаётся PROCESSING, позиции не пересоздаются', async () => {
    const s = await supplier();
    const created = await syncRaw(rawOrder(5001, '2026-12-13 10:00:00'));
    // Поставщика из CRM сервис не берёт - назначаем, как база товаров
    await prisma.order.update({ where: { id: created.orderId! }, data: { supplierId: s.id, ttnMode: 'SUPPLIER_TTN' } });
    const claimed = await orders.claimNext({}, bas);
    expect(claimed?.originalId).toBe('5001');
    const itemsBefore = (await prisma.orderItem.findMany({ where: { orderId: claimed!.id }, orderBy: { id: 'asc' } })).map(i => i.id);

    const res = await syncRaw(rawOrder(5001, '2026-12-13 11:00:00', 3));
    expect(res.outcome).toBe('updated');
    const after = await prisma.order.findUniqueOrThrow({ where: { id: claimed!.id }, include: { items: { orderBy: { id: 'asc' } } } });
    expect(after.taskStatus).toBe('PROCESSING');
    expect(after.claimToken).toBe(claimed!.claimToken);
    expect(after.items.map(i => i.id)).toEqual(itemsBefore);
    expect(after.items[0]!.quantity).toBe(1); // состав взятого задания не меняется
  });

  it('placement дважды с тем же токеном - оба 200, одна запись в crm_outbox', async () => {
    const s = await supplier();
    await readyOrder(s.id);
    const c = await orders.claimNext({}, bas);
    const dto = { success: true, supplierOrderId: 'S-1', claimToken: c!.claimToken, retryable: false } as const;
    const r1 = await orders.reportPlacement(c!.id, dto, bas);
    const r2 = await orders.reportPlacement(c!.id, dto, bas);
    expect(r1.taskStatus).toBe('WAITING_TTN');
    expect(r2.taskStatus).toBe('WAITING_TTN');
    expect(await prisma.crmOutbox.count({ where: { orderId: c!.id, kind: 'STATUS:placed' } })).toBe(1);
  });

  it('placement с чужим токеном → 409; два токена одного ключа не закрывают задания друг друга', async () => {
    const s = await supplier();
    await readyOrder(s.id);
    await readyOrder(s.id);
    const a = await orders.claimNext({}, bas);
    const b = await orders.claimNext({}, bas);
    await expectStatus(orders.reportPlacement(a!.id, { success: true, supplierOrderId: 'X', claimToken: b!.claimToken, retryable: false }, bas), 409);
    await expectStatus(orders.reportPlacement(a!.id, { success: true, supplierOrderId: 'X', claimToken: crypto.randomUUID(), retryable: false }, bas), 409);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a!.id } })).taskStatus).toBe('PROCESSING');
  });

  it('временная ошибка (retryable): в очередь с паузой - сразу не выдаётся; вернули вручную - выдаётся сразу', async () => {
    const s = await supplier();
    const o = await readyOrder(s.id);
    const first = await orders.claimNext({}, bas);
    const r = await orders.reportPlacement(first!.id, { success: false, error: 'таймаут сайта', retryable: true, claimToken: first!.claimToken }, bas);
    expect(r.taskStatus).toBe('NEW');
    expect(r.retryAt!.getTime()).toBeGreaterThan(Date.now() + 200_000); // 300 с x попытка 1
    expect(r.blockedReason).toMatch(/^Повтор после временной ошибки исполнителя - не раньше/);
    expect(await orders.claimNext({}, bas)).toBeNull();
    const back = await orders.retry(o.id, false, { role: 'OPERATOR' });
    expect(back.retryAt).toBeNull();
    expect((await orders.claimNext({}, bas))?.id).toBe(o.id);
  });

  it('прервано исполнителем вручную (ABORTED) - FAILED без автоповтора даже с retryable, паузу поставщика не считает', async () => {
    const s = await supplier();
    // Авто-пауза после первой же ошибки: ручная остановка ошибкой поставщика не считается
    await prisma.supplier.update({ where: { id: s.id }, data: { failStreakLimit: 1 } });
    const o = await readyOrder(s.id);
    const c = await orders.claimNext({}, bas);
    const r = await orders.reportPlacement(c!.id, { success: false, reason: 'ABORTED', error: 'остановлено оператором', retryable: true, claimToken: c!.claimToken }, bas);
    expect(r).toMatchObject({ taskStatus: 'FAILED', failReason: 'ABORTED', retryAt: null, errorMessage: 'Прервано исполнителем: остановлено оператором' });
    expect(await orders.claimNext({}, bas)).toBeNull();
    expect(await prisma.supplier.findUniqueOrThrow({ where: { id: s.id } })).toMatchObject({ pausedAt: null, failStreak: 0 });
    expect(await prisma.ticket.findFirst({ where: { orderId: o.id } })).toMatchObject({ severity: 'MEDIUM' });
  });

  it('старый токен после повторной выдачи задания → 409', async () => {
    const s = await supplier();
    await readyOrder(s.id);
    const first = await orders.claimNext({}, bas);
    await orders.reportPlacement(first!.id, { success: false, error: 'таймаут сайта', retryable: true, claimToken: first!.claimToken }, bas);
    // Повтор - после паузы (retry_at); в тесте пауза уже прошла
    await prisma.order.update({ where: { id: first!.id }, data: { retryAt: new Date(Date.now() - 1000) } });
    const second = await orders.claimNext({}, bas);
    expect(second!.id).toBe(first!.id);
    await expectStatus(
      orders.reportPlacement(first!.id, { success: true, supplierOrderId: 'S-2', claimToken: first!.claimToken, retryable: false }, bas),
      409
    );
  });

  it('retry: COMPLETED → 409; FAILED с supplierOrderId без force → 409, с force → NEW', async () => {
    const s = await supplier();
    const done = await readyOrder(s.id);
    await prisma.order.update({ where: { id: done.id }, data: { taskStatus: 'COMPLETED', supplierOrderId: 'S-9' } });
    await expectStatus(orders.retry(done.id), 409);

    const failed = await readyOrder(s.id);
    await prisma.order.update({ where: { id: failed.id }, data: { taskStatus: 'FAILED', supplierOrderId: 'S-10', placedAt: new Date() } });
    await expectStatus(orders.retry(failed.id), 409);
    const r = await orders.retry(failed.id, true, { role: 'ADMIN' }) // force - только ADMIN (этап 2, задача 5);
    expect(r.taskStatus).toBe('NEW');
  });

  it('watchdog при STALE_LOCK_REQUEUE=false → FAILED, не NEW; heartbeat продлевает', async () => {
    const s = await supplier();
    await readyOrder(s.id);
    await readyOrder(s.id);
    const a = await orders.claimNext({}, bas);
    const b = await orders.claimNext({}, bas);
    const old = new Date(Date.now() - 60 * 60_000);
    await prisma.order.updateMany({ where: { id: { in: [a!.id, b!.id] } }, data: { lockedAt: old } });
    await orders.heartbeat(b!.id, b!.claimToken); // b ещё жив
    await orders.releaseStaleLocks();
    const fa = await prisma.order.findUniqueOrThrow({ where: { id: a!.id } });
    const fb = await prisma.order.findUniqueOrThrow({ where: { id: b!.id } });
    expect(fa.taskStatus).toBe('FAILED');
    expect(fa.failReason).toBe('NO_RESPONSE');
    expect(fa.claimToken).toBeNull();
    expect(fb.taskStatus).toBe('PROCESSING');
    await expectStatus(orders.heartbeat(a!.id, a!.claimToken), 409);
  });

  it('ручное снятие не отменяется синхронизацией; снятое из CRM - возвращается', async () => {
    await supplier();
    await syncRaw(rawOrder(6001, '2026-12-13 10:00:00'));
    const o = await prisma.order.findUniqueOrThrow({ where: { originalId: '6001' } });
    await orders.update(o.id, { taskStatus: 'CANCELED' });
    await syncRaw(rawOrder(6001, '2026-12-13 11:00:00'));
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).taskStatus).toBe('CANCELED');

    // Сняли галочку в CRM, потом поставили снова
    await orders.retry(o.id);
    await syncRaw({ ...rawOrder(6001, '2026-12-13 12:00:00'), avtozamovlenna_2: 0 });
    const c = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect([c.taskStatus, c.canceledBy]).toEqual(['CANCELED', 'CRM']);
    await syncRaw(rawOrder(6001, '2026-12-13 13:00:00'));
    const n = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect([n.taskStatus, n.canceledBy]).toEqual(['NEW', null]);
  });
});
