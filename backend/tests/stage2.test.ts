import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAS_TEST_DB } from './setup';

// Импорты модулей - после setup (env задан)
const { prisma } = await import('@/lib/prisma');
const orders = await import('@/modules/orders/orders.service');
const files = await import('@/modules/files/files.service');
const sync = await import('@/modules/crm/crm-sync.service');
const sd = await import('@/modules/crm/salesdrive/salesdrive.client');
const { mapOrder } = await import('@/modules/crm/salesdrive/salesdrive.mapper');
const { sdOrderSchema } = await import('@/modules/crm/salesdrive/salesdrive.types');
const { HttpError } = await import('@/shared/errors/http-error');

type ApiKeyAuth = import('@/shared/types/express').ApiKeyAuth;
const bas: ApiKeyAuth = { type: 'apiKey', apiKeyId: 1, prefix: 'ao_test0001', name: 'BAS', scopes: ['*'] };
const otherKey: ApiKeyAuth = { ...bas, apiKeyId: 2, prefix: 'ao_test0002' };
const ADMIN = { role: 'ADMIN' } as const;
const OPERATOR = { role: 'OPERATOR' } as const;

async function reset() {
  await prisma.$executeRawUnsafe(
    'TRUNCATE orders, order_items, products, customers, supplies, crm_outbox, tickets, "TicketScreenshot", app_settings, crm_sync_state, files RESTART IDENTITY CASCADE'
  );
}

async function supplier(name = 'Фортуна', crmId = 94) {
  return prisma.supplier.create({ data: { name, crmId, ttnMode: 'SUPPLIER_TTN' } });
}

async function readyOrder(supplierId: number, extra: Record<string, unknown> = {}) {
  const customer = await prisma.customer.create({ data: { first_name: 'x' } });
  return prisma.order.create({
    data: {
      originalId: String(1000 + Math.floor(Math.random() * 1e6)),
      customerId: customer.id,
      taskStatus: 'NEW',
      autoOrder: true,
      supplierId,
      ttnMode: 'SUPPLIER_TTN',
      ...extra
    }
  });
}

async function expectStatus(p: Promise<unknown>, status: number, message?: RegExp) {
  const err = await p.then(() => null, e => e);
  expect(err, `ожидалась ошибка ${status}`).toBeInstanceOf(HttpError);
  expect((err as InstanceType<typeof HttpError>).status).toBe(status);
  if (message) expect((err as Error).message).toMatch(message);
}

const rawProduct = (price: unknown) => ({ productId: 55, text: 'Кросівки', amount: 1, price, postacalnik: 94 });
const raw = (id: number, products: unknown[]) => ({ id, statusId: 2, updateAt: '2026-12-13 10:00:00', avtozamovlenna_2: 1, products });

// ---------------------------------------------------------------------------
// Без БД
// ---------------------------------------------------------------------------

describe('Задача 2: бесплатные позиции (mapOrder)', () => {
  const map = (products: unknown[]) => mapOrder(sdOrderSchema.parse(raw(1, products)));

  it('цена 0 - не проблема данных', () => {
    expect(map([rawProduct(0)]).dataIssue).toBeNull();
  });
  it('без цены - проблема', () => {
    const { productId, text, amount, postacalnik } = rawProduct(1);
    expect(map([{ productId, text, amount, postacalnik }]).dataIssue).toMatch(/нет цены/);
  });
  it('отрицательная цена - проблема', () => {
    expect(map([rawProduct(-1)]).dataIssue).toMatch(/цена -1/);
  });
  it('дробное количество - по-прежнему проблема', () => {
    expect(map([{ ...rawProduct(10), amount: 1.5 }]).dataIssue).toMatch(/количество 1.5/);
  });
});

// ---------------------------------------------------------------------------
// С БД
// ---------------------------------------------------------------------------

describe.skipIf(!HAS_TEST_DB)('Этап 2', () => {
  beforeEach(reset);
  afterEach(() => vi.restoreAllMocks());
  afterAll(() => prisma.$disconnect());

  describe('Задача 1: курсор синхронизации', () => {
    const page = (n: number, pageCount: number) => ({
      status: 'success',
      data: [raw(n * 10 + 1, [rawProduct(100)]), raw(n * 10 + 2, [rawProduct(100)])],
      pagination: { pageCount, currentPage: n, perPage: 2, totalCount: pageCount * 2 }
    });

    it('прогон упёрся в лимит страниц - курсор не сдвигается, тикет crm:sync:incomplete', async () => {
      const list = vi.spyOn(sd, 'listOrders').mockImplementation(async p => page(p.page, 10) as never);
      await supplier();
      const cursor = new Date('2026-12-10T08:00:00Z');
      await sync.getState();
      await prisma.crmSyncState.update({ where: { id: 'salesdrive' }, data: { cursor } });

      const res = await sync.runSync();
      expect(res.status).toBe('ok');
      expect(list).toHaveBeenCalledTimes(3); // SALESDRIVE_MAX_PAGES_PER_RUN=3 из setup
      const state = await sync.getState();
      expect(state.cursor?.toISOString()).toBe(cursor.toISOString());
      const t = await prisma.ticket.findFirst({ where: { dedupeKey: 'crm:sync:incomplete' } });
      expect(t?.severity).toBe('HIGH');

      // Следующий прогон - снова с того же окна (не позже прежнего курсора)
      list.mockClear();
      await sync.runSync();
      const from = list.mock.calls[0]![0].filter?.updateAt as { from: string };
      expect(new Date(from.from.replace(' ', 'T') + 'Z').getTime()).toBeLessThanOrEqual(cursor.getTime() + 3 * 3_600_000);
      expect((await sync.getState()).cursor?.toISOString()).toBe(cursor.toISOString());
      // Тикет один (дедупликация)
      expect(await prisma.ticket.count({ where: { dedupeKey: 'crm:sync:incomplete' } })).toBe(1);
    });

    it('полный прогон - курсор уходит вперёд, тикета нет', async () => {
      vi.spyOn(sd, 'listOrders').mockImplementation(async p => page(p.page, 2) as never);
      await supplier();
      const before = new Date();
      await sync.runSync();
      expect((await sync.getState()).cursor!.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);
      expect(await prisma.ticket.count({ where: { dedupeKey: 'crm:sync:incomplete' } })).toBe(0);
    });
  });

  describe('Задача 4: поля задания в работе', () => {
    it('claim → смена ТТН → 409, ТТН не изменилась, в crm_outbox нет TTN', async () => {
      const s = await supplier();
      await readyOrder(s.id);
      const c = await orders.claimNext({}, bas);
      await expectStatus(orders.update(c!.id, { deliveryNumber: 'NEW123456' }, ADMIN), 409, /в работе у исполнителя/);
      const o = await prisma.order.findUniqueOrThrow({ where: { id: c!.id } });
      expect(o.deliveryNumber).toBeNull();
      expect(o.taskStatus).toBe('PROCESSING');
      expect(await prisma.crmOutbox.count({ where: { orderId: c!.id, kind: { startsWith: 'TTN' } } })).toBe(0);
    });

    it('смена поставщика у задания в работе → 409; у NEW - проходит', async () => {
      const s = await supplier();
      const s2 = await supplier('Ниягара', 91);
      await readyOrder(s.id);
      const c = await orders.claimNext({}, bas);
      await expectStatus(orders.update(c!.id, { supplierId: s2.id }, OPERATOR), 409);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: c!.id } })).supplierId).toBe(s.id);

      const n = await readyOrder(s.id);
      const r = await orders.update(n.id, { supplierId: s2.id }, OPERATOR);
      expect(r.supplierId).toBe(s2.id);
    });
  });

  describe('Задача 5: force - только ADMIN', () => {
    async function placedFailed() {
      const s = await supplier();
      return readyOrder(s.id, { taskStatus: 'FAILED', supplierOrderId: 'S-1', placedAt: new Date() });
    }

    it('OPERATOR + force → 403, статус не меняется', async () => {
      const o = await placedFailed();
      await expectStatus(orders.retry(o.id, true, OPERATOR), 403, /только администратору/);
      await expectStatus(orders.update(o.id, { taskStatus: 'NEW', force: true }, OPERATOR), 403);
      await expectStatus(orders.retry(o.id, true), 403); // без актора - тоже нельзя
      expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).taskStatus).toBe('FAILED');
    });

    it('ADMIN + force → NEW', async () => {
      const o = await placedFailed();
      expect((await orders.retry(o.id, true, ADMIN)).taskStatus).toBe('NEW');
    });

    it('OPERATOR без force повторяет неразмещённое задание', async () => {
      const s = await supplier();
      const o = await readyOrder(s.id, { taskStatus: 'FAILED' });
      expect((await orders.retry(o.id, false, OPERATOR)).taskStatus).toBe('NEW');
    });
  });

  describe('Задача 6: ручной поставщик', () => {
    it('конкретный поставщик → supplierManual; null → снимается; supplierAuto → снимается', async () => {
      const s = await supplier();
      const s2 = await supplier('Ниягара', 91);
      const o = await readyOrder(s.id);
      expect((await orders.update(o.id, { supplierId: s2.id }, OPERATOR)).supplierManual).toBe(true);
      expect((await orders.update(o.id, { supplierId: null }, OPERATOR)).supplierManual).toBe(false);

      await orders.update(o.id, { supplierId: s2.id }, OPERATOR);
      const r = await orders.update(o.id, { supplierAuto: true }, OPERATOR);
      expect(r.supplierManual).toBe(false);
      expect(r.supplierId).toBe(s2.id); // поставщика пересчитает синхронизация
    });
  });

  describe('Задача 8: /ttn до отчёта о размещении', () => {
    it('API-ключ из PROCESSING → 409 с подсказкой о порядке вызовов', async () => {
      const s = await supplier();
      await readyOrder(s.id);
      const c = await orders.claimNext({}, bas);
      await expectStatus(
        orders.setTtn(c!.id, { deliveryNumber: '20450000000001', claimToken: c!.claimToken }, bas),
        409,
        /Сначала отправьте результат размещения/
      );
    });
  });

  describe('Завершение оформления с ТТН', () => {
    it('своя ТТН завершает задачу даже при старой отметке в базе', async () => {
      const s = await supplier();
      const o = await readyOrder(s.id, { ttnMode: 'OWN_TTN', deliveryNumber: '20450000000002' });
      await prisma.$executeRaw`UPDATE orders SET setup_transport_number = true WHERE id = ${o.id}`;
      const c = await orders.claimNext({}, bas);
      expect(c).not.toHaveProperty('setupTransportNumber');
      expect(c).not.toHaveProperty('legacyTransportFlag');
      const dto = { success: true as const, supplierOrderId: 'S-2', claimToken: c!.claimToken, retryable: false };
      const r = await orders.reportPlacement(c!.id, dto, bas);
      expect(r).toMatchObject({ taskStatus: 'COMPLETED', lockedAt: null, lockedBy: null, deliveryNumber: '20450000000002' });
      expect((await orders.reportPlacement(c!.id, dto, bas)).taskStatus).toBe('COMPLETED');
      await expectStatus(orders.heartbeat(c!.id, c!.claimToken), 409);
      expect(await prisma.ticket.count()).toBe(0);
    });

    it('ТТН поставщика ожидается, записывается в очередь CRM ровно один раз и освобождает токен', async () => {
      const s = await supplier();
      const o = await readyOrder(s.id);
      await prisma.$executeRaw`UPDATE orders SET setup_transport_number = true WHERE id = ${o.id}`;
      const c = await orders.claimNext({}, bas);
      const r = await orders.reportPlacement(c!.id, { success: true, supplierOrderId: 'S-3', claimToken: c!.claimToken, retryable: false }, bas);
      expect(r.taskStatus).toBe('WAITING_TTN');
      expect(await orders.heartbeat(c!.id, c!.claimToken)).toMatchObject({ taskStatus: 'WAITING_TTN' });
      const dto = { deliveryNumber: '20450000000003', claimToken: c!.claimToken };
      for (let i = 0; i < 2; i++) {
        expect(await orders.setTtn(c!.id, dto, bas)).toMatchObject({ taskStatus: 'COMPLETED', lockedAt: null, lockedBy: null });
      }
      const writes = await prisma.crmOutbox.findMany({ where: { orderId: c!.id, kind: 'TTN' } });
      expect(writes).toHaveLength(1);
      expect(JSON.stringify(writes[0].data)).toContain(dto.deliveryNumber);
      await expectStatus(orders.heartbeat(c!.id, c!.claimToken), 409);
    });
  });

  describe('Задача 10: файлы по API-ключу', () => {
    async function file(key: string, uploadedBy: string | null) {
      return prisma.storedFile.create({
        data: { key, bucket: 'b', kind: 'TTN', originalName: 'ttn.pdf', mimeType: 'application/pdf', size: 1, sha256: 'x', uploadedBy }
      });
    }

    it('чужой файл → 404; свой - да; ТТН задания в работе - да, после завершения - 404; пользователю - всё', async () => {
      const s = await supplier();
      const foreign = await file('ttn/foreign.pdf', 'user:1');
      const own = await file('ttn/own.pdf', 'apikey:1');
      const ttn = await file('ttn/order.pdf', null);
      const o = await readyOrder(s.id, { taskStatus: 'WAITING_TTN', ttnFileKey: ttn.key });

      await expectStatus(files.getForAuth(foreign.id, bas), 404);
      expect((await files.getForAuth(own.id, bas)).url).toContain('ttn/own.pdf');
      await expectStatus(files.getForAuth(own.id, otherKey), 404);
      expect((await files.getForAuth(ttn.id, bas)).id).toBe(ttn.id);

      await prisma.order.update({ where: { id: o.id }, data: { taskStatus: 'COMPLETED' } });
      await expectStatus(files.getForAuth(ttn.id, bas), 404);
      expect((await files.getForAuth(foreign.id, { type: 'user', userId: 1, username: 'a', role: 'OPERATOR' })).id).toBe(foreign.id);
    });
  });
});
