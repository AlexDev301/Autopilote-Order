import { beforeEach, describe, expect, it, afterAll } from 'vitest';
import { HAS_TEST_DB } from './setup';

const { prisma } = await import('@/lib/prisma');
const orders = await import('@/modules/orders/orders.service');
const suppliers = await import('@/modules/suppliers/suppliers.service');
const { alarmBalance } = await import('@/modules/suppliers/balance-gate');
const { claimProbe, reportProbe } = await import('@/modules/suppliers/balance-probe');
const templates = await import('@/modules/templates/templates.service');
const { saveTemplateSchema } = await import('@/modules/templates/templates.schema');

describe.skipIf(!HAS_TEST_DB)('Контроль средств поставщика', () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE orders, order_items, customers, supplies, suppliers_templates, products, tickets, crm_outbox, app_settings RESTART IDENTITY CASCADE'
    );
  });
  afterAll(() => prisma.$disconnect());
  const supplier = (balance: number | null, paymentMode = 'BALANCE', trackBalance = true) =>
    prisma.supplier.create({ data: { name: 'Drop', paymentMode, trackBalance, balance, balanceAt: balance === null ? null : new Date() } });
  let seq = 10;
  async function add(supplierId: number, paymentAmount: number | null = 700, prices: (number | null)[] = [150.25]) {
    return prisma.order.create({
      data: {
        originalId: String(seq++),
        autoOrder: true,
        supplier: { connect: { id: supplierId } },
        ttnMode: 'SUPPLIER_TTN',
        paymentAmount,
        prepaymentAmount: 500,
        customer: { create: { first_name: 'X' } },
        items: {
          create: prices.map((purchasePrice, i) => ({
            quantity: i === 0 ? 2 : 1,
            price: 399,
            lineTotal: i === 0 ? 650 : 50,
            product: { create: { name: 'Example', price: 399 } },
            purchasePrice,
            purchaseCheckedAt: new Date()
          }))
        }
      }
    });
  }
  const take = (supplierId?: number) => orders.claimNext({ supplierId }, undefined);
  async function profile(id: number) {
    await templates.save(
      id,
      saveTemplateSchema.parse({
        searchStartUrl: 'https://shop.test/products',
        forms: [
          { name: 'Корзина', pageType: 'OTHER', steps: [{ name: 'Корзина', action: 'CLICK', selector: '#basket' }] },
          { name: 'Оформление', pageType: 'CHECKOUT', steps: [{ name: 'Отправить', action: 'CLICK', selector: '#submit' }] },
          {
            name: 'Профиль',
            pageType: 'OTHER',
            urlPattern: 'https://shop.test/profile',
            steps: [
              { name: 'Открыть', action: 'CLICK', selector: '#profile', required: false },
              {
                name: 'Баланс',
                action: 'READ',
                selector: '#balance',
                required: false,
                options: { var: 'balance', report: true, optionalBalancePage: true }
              }
            ]
          }
        ]
      })
    );
  }
  it.each([
    ['BALANCE', false],
    ['NONE', true],
    ['REQUISITES', true]
  ] as const)('без ограничения %s %s', async (mode, track) => {
    const s = await supplier(0, mode, track);
    const o = await add(s.id);
    expect((await orders.getById(o.id)).balanceWait).toBeNull();
    expect((await take())?.id).toBe(o.id);
    expect((await prisma.supplier.findUniqueOrThrow({ where: { id: s.id } })).balanceAt).not.toBeNull();
  });
  it('цена закупки × количество, точная граница, очередь, тикет и автовозврат', async () => {
    const s = await supplier(300.49);
    const o = await add(s.id);
    expect(await take()).toBeNull();
    const info = await orders.getById(o.id);
    expect(info).toMatchObject({ taskStatus: 'NEW', attempts: 0, balanceWait: 'Ожидание пополнения' });
    expect(info.blockedReason).toContain('0.01');
    await alarmBalance();
    await alarmBalance();
    expect(await prisma.ticket.count({ where: { status: 'OPEN' } })).toBe(1);
    await suppliers.setBalance(s.id, '300,50');
    await alarmBalance();
    expect(await prisma.ticket.count({ where: { status: 'OPEN' } })).toBe(0);
    expect((await take())?.id).toBe(o.id);
  });
  it('при пропуске одной цены не использует CRM, цену продажи или сумму наложки', async () => {
    const s = await supplier(10000);
    const o = await add(s.id, 700, [80, null]);
    expect(await take(s.id)).toBeNull();
    expect((await orders.getById(o.id)).balanceWait).toBe('Ожидание цены');
    expect((await orders.getById(o.id)).attempts).toBe(0);
    await prisma.orderItem.updateMany({ where: { orderId: o.id, purchasePrice: null }, data: { purchasePrice: 150 } });
    expect((await take(s.id))?.id).toBe(o.id);
  });
  it('пропускает дорогие заказы и не блокирует других поставщиков, отключение сразу снимает ограничение', async () => {
    const a = await supplier(1),
      b = await supplier(0, 'BALANCE', false);
    const one = await add(a.id),
      two = await add(b.id);
    expect((await take())?.id).toBe(two.id);
    await suppliers.update(a.id, { trackBalance: false });
    expect((await take())?.id).toBe(one.id);
  });
  it('один остаток не используют два исполнителя, после оплаты нужен новый баланс', async () => {
    const a = await supplier(500);
    await add(a.id);
    await add(a.id);
    const got = (await Promise.all([take(), take(), take()])).filter(v => !!v);
    expect(got).toHaveLength(1);
    const task = got[0]!;
    await orders.reportPlacement(task.id, { success: true, claimToken: task.claimToken, supplierOrderId: 'P', retryable: false }, undefined);
    expect(await take()).toBeNull();
    await suppliers.setBalance(a.id, 400);
    expect(await take()).not.toBeNull();
  });
  it('проверка кабинета без оформления, токен одноразовый, пополнение возобновляет выдачу', async () => {
    const s = await supplier(null);
    const o = await add(s.id);
    await profile(s.id);
    expect(await take()).toBeNull();
    expect(await claimProbe(1, s.id + 1)).toBeNull();
    const probes = (await Promise.all([claimProbe(1), claimProbe(1)])).filter(v => !!v);
    expect(probes).toHaveLength(1);
    const probe = probes[0]!;
    expect(probe.plan.pages.map(p => p.name)).toEqual(['Профиль']);
    expect(JSON.stringify(probe.plan)).not.toContain('#submit');
    await expect(reportProbe(2, s.id, probe.token, '500')).rejects.toMatchObject({ status: 409 });
    await expect(reportProbe(1, s.id, probe.token, '500 грн 900 грн')).rejects.toMatchObject({ status: 400 });
    await reportProbe(1, s.id, probe.token, '2\u00a0662.27 грн');
    await expect(reportProbe(1, s.id, probe.token, '0')).rejects.toMatchObject({ status: 409 });
    expect((await take())?.id).toBe(o.id);
  });
  it('малый остаток проверяется повторно, но не чаще двух минут, пауза сохраняется', async () => {
    const s = await supplier(0);
    await add(s.id);
    await profile(s.id);
    expect(await claimProbe(1)).toBeNull();
    await prisma.supplier.update({ where: { id: s.id }, data: { balanceAt: new Date(Date.now() - 130000) } });
    const probe = (await claimProbe(1))!;
    expect(probe.supplierId).toBe(s.id);
    await reportProbe(1, s.id, probe.token, '0.00');
    expect(await take()).toBeNull();
    expect(await claimProbe(1)).toBeNull();
    await prisma.supplier.update({ where: { id: s.id }, data: { pausedAt: new Date(), balanceProbeAt: null, balanceAt: null } });
    expect(await claimProbe(1)).toBeNull();
    await suppliers.setBalance(s.id, 800);
    expect(await take()).toBeNull();
  });
  it('устаревший баланс и недостающая цена не дают стартовать, пока учёт включён', async () => {
    const s = await supplier(1000);
    const o = await add(s.id);
    await profile(s.id);
    await prisma.supplier.update({ where: { id: s.id }, data: { balanceAt: new Date(Date.now() - 16 * 60000) } });
    expect(await take()).toBeNull();
    expect((await orders.getById(o.id)).balanceWait).toBe('Ожидание баланса');
    await prisma.orderItem.updateMany({ where: { orderId: o.id }, data: { purchasePrice: null } });
    expect(await claimProbe(1)).toBeNull();
    await suppliers.update(s.id, { trackBalance: false });
    expect((await take())?.id).toBe(o.id);
  });
  it('ручной ввод защищён от опоздавшей проверки, выключенный учёт не запускает опрос', async () => {
    const s = await supplier(null);
    await add(s.id);
    await profile(s.id);
    const p = (await claimProbe(3))!;
    await suppliers.setBalance(s.id, 500);
    await expect(reportProbe(3, s.id, p.token, '0')).rejects.toMatchObject({ status: 409 });
    await suppliers.update(s.id, { trackBalance: false });
    expect(await claimProbe(3)).toBeNull();
  });
});
