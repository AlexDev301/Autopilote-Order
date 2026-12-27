import { afterAll, expect, it, describe, vi } from 'vitest';
import { HAS_TEST_DB } from './setup';
import { prisma } from '@/lib/prisma';
import { notificationKind } from '@/modules/telegram/notification-kinds';
import { setBot, notifyTicket } from '@/modules/telegram/telegram';
import { bulk } from '@/modules/tickets/tickets.service';

it('отличает наличие, цену, низкий баланс и проверку баланса', () => {
  const kind = (dedupeKey: string, title = '') => notificationKind({ dedupeKey, title });
  expect(kind('order:1:unavailable', 'Нет товара у A')).toBe('unavailable');
  expect(kind('order:1:unavailable', 'Изменилась цена у A')).toBe('price');
  expect(kind('order:1:placement')).toBe('placement');
  expect(notificationKind({ title: 'Ошибка', dedupeKey: 'order:1:placement', productIssue: 'OUT_OF_STOCK' })).toBe('unavailable');
  expect(notificationKind({ title: 'Ошибка', dedupeKey: 'order:1:placement', productIssue: 'PRICE_CHANGED' })).toBe('price');
  expect(kind('supplier:1:funds:unknown')).toBe('verify');
  expect(kind('supplier:1:low-balance')).toBe('lowBalance');
  expect(kind('supplier:1:funds:low')).toBe('funds');
  expect(kind('order:1:refusal')).toBe('refusal');
  expect(kind('')).toBe('other');
});

describe.skipIf(!HAS_TEST_DB)('Групповые действия и уведомления', () => {
  afterAll(async () => {
    setBot(null);
    await prisma.user.deleteMany({ where: { username: { in: ['ao-notify1','ao-notify2'] } } });
    await prisma.$disconnect();
  });

  it('вид уведомления и порог применяются отдельно к каждому получателю', async () => {
    const sendMessage = vi.fn().mockResolvedValue({});
    setBot({ api: { sendMessage } } as unknown as Parameters<typeof setBot>[0]);
    for (const n of [1, 2]) {
      await prisma.user.create({ data: {
        username: 'ao-notify' + n, password: 'test', email: 'ao-notify'+n+'@example.test',
        telegramLink: { create: { telegramUserId: n, chatId: n, minSeverity: n === 1 ? 'LOW' : 'HIGH',
          ...(n === 1 && { mutedKinds: ['lowBalance'] }) } }
      } });
    }
    const ticket = { id: 12, title: 'test', orderId: null, massage: null, dedupeKey: 'supplier:1:low-balance' };
    await notifyTicket({ ...ticket, severity: 'HIGH' });
    await notifyTicket({ ...ticket, severity: 'MEDIUM' });
    await notifyTicket({ ...ticket, severity: 'MEDIUM', dedupeKey: 'order:5:placement' });
    expect(sendMessage.mock.calls.map(c => c[0]).filter(n => n === 1 || n === 2)).toEqual([2, 1]);
  });

  it('обновляет и удаляет только выбранные тикеты', async () => {
    const ids = [];
    for (const title of ['A','B','C']) {
      ids.push((await prisma.ticket.create({ data: { title, severity: 'HIGH', source: 'BACKEND' } })).id);
    }
    const pair = ids.slice(0, 2);
    await bulk(pair, 'CLOSE');
    expect(await prisma.ticket.count({ where: { id: { in: ids }, resolvedAt: { not: null } } })).toBe(2);
    await bulk(pair, 'PROCESSING');
    expect(await prisma.ticket.count({ where: { id: { in: ids }, resolvedAt: null } })).toBe(3);
    await bulk(pair, null);
    expect(await prisma.ticket.findMany({ where: { id: { in: ids } }, select: { title: true } })).toEqual([{ title: 'C' }]);
    await bulk(ids, null);
  });
});
