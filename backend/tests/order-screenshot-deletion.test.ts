import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAS_TEST_DB } from './setup';

const deleted: string[] = [];
vi.mock('@/lib/s3', async orig => ({
  ...(await orig<typeof import('@/lib/s3')>()),
  isS3Configured: () => true,
  s3Bucket: () => 'test',
  deleteObject: async (key: string) => {
    if (key === 'unavailable') throw new Error('storage unavailable');
    deleted.push(key);
  }
}));

const { prisma } = await import('@/lib/prisma');
const { removeOrderScreenshots } = await import('@/modules/files/files.service');
const { screenshots } = await import('@/modules/orders/orders.service');
const tickets = await import('@/modules/tickets/tickets.service');

describe.skipIf(!HAS_TEST_DB)('Удаление в панели', () => {
  let orderId: number;
  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE orders, customers, files, tickets RESTART IDENTITY CASCADE');
    deleted.length = 0;
    const buyer = await prisma.customer.create({ data: { first_name: 'Тест' } });
    const order = await prisma.order.create({ data: { originalId: '1001', customerId: buyer.id, taskStatus: 'COMPLETED' } });
    orderId = order.id;
    await prisma.order.create({ data: { originalId: '1002', customerId: buyer.id } });
  });
  afterAll(() => prisma.$disconnect());

  function file(key: string, props: { orderId?: number | null; kind?: 'TTN' | 'OTHER'; bucket?: string } = {}) {
    return prisma.storedFile.create({
      data: { key, orderId, bucket: 'test', kind: 'SCREENSHOT', originalName: 'a.png', mimeType: 'image/png', size: 100, sha256: 'x', ...props }
    });
  }

  it('удаляет только выбранные снимки и игнорирует повторный ID', async () => {
    const a = await file('a');
    const b = await file('b');
    const c = await file('later');
    expect(await removeOrderScreenshots(orderId, [a.id, a.id, b.id])).toEqual({ deleted: 2, detached: 0, failed: [] });
    expect(deleted.sort()).toEqual(['a', 'b']);
    expect((await screenshots(orderId)).map(s => s.id)).toEqual([c.id]);
  });

  it('отклоняет весь запрос до удаления, если указаны чужой файл, ТТН или пропавшая запись', async () => {
    const mine = await file('mine');
    const other = await file('other', { orderId: orderId + 1 });
    const ttn = await file('bill', { kind: 'TTN' });
    const orphan = await file('orphan', { orderId: null });
    for (const id of [other.id, ttn.id, orphan.id, 999]) {
      await expect(removeOrderScreenshots(orderId, [mine.id, id])).rejects.toMatchObject({ status: 409 });
    }
    expect(deleted).toEqual([]);
    expect(await prisma.storedFile.count()).toBe(4);
  });

  it('оставляет защищённые и не удалённые из хранилища файлы доступными для повторной попытки', async () => {
    const a = await file('ok');
    const b = await file('unavailable');
    const c = await file('ttn-image');
    const d = await file('old', { bucket: 'old-storage' });
    await prisma.order.update({ where: { id: orderId }, data: { ttnFileKey: c.key } });
    const res = await removeOrderScreenshots(orderId, [a.id, b.id, c.id, d.id]);
    expect(res.deleted).toBe(1);
    expect(res.failed.sort()).toEqual([b.id, c.id, d.id]);
    expect(deleted).toEqual(['ok']);
    expect(await prisma.storedFile.count()).toBe(3);
  });

  it('сохраняет снимок в тикетах, а удаление тикета не затрагивает другой тикет, задание или файлы', async () => {
    const shared = await file('shared');
    const untouched = await file('other-shot');
    const data = { source: 'PANEL' as const, severity: 'LOW' as const, orderId, title: 'Тест', screenshots: [{ storageKey: shared.key }] };
    const a = await tickets.create({ ...data, dedupeKey: 'duplicate' });
    const b = await tickets.create(data);
    expect(await removeOrderScreenshots(orderId, [shared.id])).toEqual({ deleted: 0, detached: 1, failed: [] });
    expect((await screenshots(orderId)).map(s => s.id)).toEqual([untouched.id]);
    expect((await tickets.getById(a.id)).screenshot[0].storageKey).toBe(shared.key);
    await tickets.remove(a.id);
    await expect(tickets.remove(a.id)).rejects.toMatchObject({ status: 404 });
    expect(await prisma.ticketScreenshot.count({ where: { ticketId: a.id } })).toBe(0);
    expect((await tickets.getById(b.id)).screenshot[0].storageKey).toBe(shared.key);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).toMatchObject({ taskStatus: 'COMPLETED' });
    expect(await prisma.storedFile.count()).toBe(2);
    expect(deleted).toEqual([]);
    expect((await tickets.create({ ...data, dedupeKey: 'duplicate' })).id).not.toBe(a.id);
  });
});
