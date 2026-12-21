import { beforeEach, describe, expect, it, afterAll } from 'vitest';
import { HAS_TEST_DB } from './setup';

const { prisma } = await import('@/lib/prisma');
const orders = await import('@/modules/orders/orders.service');
const suppliers = await import('@/modules/suppliers/suppliers.service');
const { appEvents } = await import('@/lib/events');
const { syncBalanceAlerts } = await import('@/modules/suppliers/balance-alert');
const { alarmBalance } = await import('@/modules/suppliers/balance-gate');
const { claimProbe, reportProbe } = await import('@/modules/suppliers/balance-probe');
const { buildPlan } = await import('@/modules/templates/plan.service');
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
  it('порог включается на точной границе, закрытие вручную и параллельные проверки не дублируют оповещение', async () => {
    const s = await supplier(1000.01);
    const dedupeKey = `supplier:${s.id}:low-balance`;
    const events: string[] = [];
    const listener = (ticket: { title: string }) => events.push(ticket.title);
    appEvents.on('ticket.created', listener);
    try {
      await suppliers.update(s.id, { balanceAlertThreshold: 1000 });
      expect(await prisma.ticket.count()).toBe(0);
      await Promise.all([suppliers.setBalance(s.id, 1000), suppliers.setBalance(s.id, '1 000,00')]);
      await Promise.all([syncBalanceAlerts(), syncBalanceAlerts(s.id), alarmBalance()]);
      const ticket = await prisma.ticket.findFirstOrThrow({ where: { dedupeKey } });
      expect(ticket).toMatchObject({ status: 'OPEN', severity: 'HIGH', orderId: null, title: 'Низкий баланс · Drop' });
      expect(ticket.massage).toContain('1000.00 грн');
      await prisma.ticket.update({ where: { id: ticket.id }, data: { status: 'CLOSE' } });
      await suppliers.setBalance(s.id, 700);
      await syncBalanceAlerts();
      expect(await prisma.ticket.count()).toBe(1);
      await suppliers.setBalance(s.id, 1000.01);
      await suppliers.setBalance(s.id, 999.99);
      await suppliers.setBalance(s.id, 1300);
      expect(await prisma.ticket.count({ where: { dedupeKey, status: 'CLOSE' } })).toBe(2);
      await new Promise(resolve => setImmediate(resolve));
      expect(events).toEqual(['Низкий баланс · Drop', 'Низкий баланс · Drop']);
    } finally {
      appEvents.off('ticket.created', listener);
    }
  });
  it('нулевой порог, устаревший остаток, отключение порога или учёта', async () => {
    const s = await supplier(0);
    await prisma.supplier.update({ where: { id: s.id }, data: { balanceAt: new Date(Date.now() - 960000) } });
    await suppliers.update(s.id, { balanceAlertThreshold: 0 });
    await syncBalanceAlerts();
    expect(await prisma.ticket.count()).toBe(0);
    await suppliers.setBalance(s.id, 0);
    expect(await prisma.ticket.count({ where: { status: 'OPEN' } })).toBe(1);
    await suppliers.update(s.id, { balanceAlertThreshold: null });
    await suppliers.setBalance(s.id, -1);
    expect(await prisma.ticket.count({ where: { status: 'OPEN' } })).toBe(0);
    await suppliers.update(s.id, { balanceAlertThreshold: 0 });
    expect(await prisma.ticket.count({ where: { status: 'OPEN' } })).toBe(1);
    await suppliers.update(s.id, { trackBalance: false });
    await syncBalanceAlerts();
    expect(await prisma.ticket.count({ where: { status: 'CLOSE' } })).toBe(2);
  });
  it('порог не блокирует выдачу, после оформления предупреждает по новому остатку', async () => {
    const s = await supplier(1200);
    await suppliers.update(s.id, { balanceAlertThreshold: 1000 });
    await add(s.id);
    const task = (await take())!;
    expect(await prisma.ticket.count()).toBe(0);
    await orders.reportPlacement(
      task.id,
      { success: true, claimToken: task.claimToken, supplierOrderId: 'P', retryable: false, vars: { balance: '899,50 грн' } },
      undefined
    );
    const ticket = await prisma.ticket.findFirstOrThrow({ where: { dedupeKey: `supplier:${s.id}:low-balance` } });
    expect(ticket.massage).toContain('899.50 грн');
    await add(s.id);
    expect(await take()).not.toBeNull();
    await syncBalanceAlerts();
    expect(await prisma.ticket.count({ where: { status: 'OPEN', dedupeKey: ticket.dedupeKey } })).toBe(1);
  });
  it('без заказов опрос раз в 15 минут только по включённому порогу с активным профилем', async () => {
    const s = await supplier(null, 'NONE');
    await profile(s.id);
    expect(await claimProbe(1)).toBeNull();
    await suppliers.update(s.id, { balanceAlertThreshold: 500.05 });
    expect(await prisma.ticket.count()).toBe(0);
    const p = (await claimProbe(1))!;
    expect(p.plan.pages.map(page => page.name)).toEqual(['Профиль']);
    await reportProbe(1, s.id, p.token, '500.05 грн');
    expect(await prisma.ticket.count({ where: { status: 'OPEN' } })).toBe(1);
    const age = (min: number) =>
      prisma.supplier.update({
        where: { id: s.id },
        data: { balanceAt: new Date(Date.now() - min * 60000), balanceProbeAt: new Date(Date.now() - min * 60000) }
      });
    await age(14);
    expect(await claimProbe(1)).toBeNull();
    await age(16);
    const topUp = (await claimProbe(1))!;
    await reportProbe(1, s.id, topUp.token, '500.06');
    expect(await prisma.ticket.count({ where: { status: 'CLOSE' } })).toBe(1);
    await age(16);
    await suppliers.update(s.id, { trackBalance: false });
    expect(await claimProbe(1)).toBeNull();
  });
  async function configure(supplierId: number, appliesTo: 'ALWAYS' | 'SUPPLIER_TTN' | 'OWN_TTN' | 'OWN_TTN_FILE', requiresBalance?: boolean) {
    const saved = await templates.save(
      supplierId,
      saveTemplateSchema.parse({
        appliesTo,
        requiresBalance,
        forms: [{ name: 'Оформление', pageType: 'CHECKOUT', steps: [{ name: 'Заказ', action: 'CLICK', selector: '#order' }] }]
      })
    );
    return saved.template;
  }
  async function ownOrder(supplierId: number, pdf = true) {
    const o = await add(supplierId);
    return prisma.order.update({
      where: { id: o.id },
      data: { ttnMode: 'OWN_TTN', deliveryNumber: '123', ttnFileRequired: pdf, ttnFileKey: pdf ? 'labels/test.pdf' : null }
    });
  }
  it('наложка без списания проходит без цен и остатка, не создаёт тикет и не запрашивает профиль', async () => {
    const s = await supplier(null);
    await profile(s.id);
    await configure(s.id, 'SUPPLIER_TTN', false);
    const o = await add(s.id, 700, [null]);
    const next = await add(s.id);
    await alarmBalance();
    expect(await claimProbe(1)).toBeNull();
    expect(await prisma.ticket.count()).toBe(0);
    expect((await orders.getById(o.id)).balanceWait).toBeNull();
    const got = await take(s.id);
    expect(got?.id).toBe(o.id);
    expect((await buildPlan(o.id)).supplierPayment.mode).toBe('NONE');
    expect(await take(s.id)).toBeNull();
    await orders.reportPlacement(o.id, { success: true, claimToken: got!.claimToken, retryable: false, supplierOrderId: 'COD1' }, undefined);
    expect((await take(s.id))?.id).toBe(next.id);
  });
  it('при нулевом балансе обходит платный заказ и выдаёт бесплатный, после пополнения выдаёт платный', async () => {
    const s = await supplier(0);
    await configure(s.id, 'SUPPLIER_TTN', false);
    await configure(s.id, 'OWN_TTN_FILE', true);
    const own = await ownOrder(s.id);
    const cod = await add(s.id);
    expect((await orders.getById(own.id)).balanceWait).toBe('Ожидание пополнения');
    await alarmBalance();
    expect((await prisma.ticket.findMany()).map(t => t.orderId)).toEqual([own.id]);
    const got = (await take())!;
    expect(got.id).toBe(cod.id);
    await orders.reportPlacement(cod.id, { success: true, claimToken: got.claimToken, retryable: false, supplierOrderId: 'X' }, undefined);
    expect((await suppliers.getById(s.id)).balanceAt).toEqual(s.balanceAt);
    expect(await take()).toBeNull();
    await suppliers.setBalance(s.id, 310);
    expect((await take())?.id).toBe(own.id);
  });
  it('варианты PDF → своя ТТН → универсальный, возврат старой версии и поведение по умолчанию', async () => {
    const s = await supplier(null);
    const o = await ownOrder(s.id);
    await configure(s.id, 'ALWAYS', false);
    expect((await orders.getById(o.id)).balanceWait).toBeNull();
    await configure(s.id, 'OWN_TTN', true);
    expect(await take()).toBeNull();
    const pdf = await configure(s.id, 'OWN_TTN_FILE', false);
    expect((await orders.getById(o.id)).balanceWait).toBeNull();
    expect((await configure(s.id, 'OWN_TTN_FILE')).requiresBalance).toBe(true);
    expect(await take()).toBeNull();
    await templates.activate(s.id, pdf.id);
    expect((await take())?.id).toBe(o.id);
    await templates.deactivateVariant(s.id, 'OWN_TTN_FILE');
    await expect(buildPlan(o.id)).rejects.toMatchObject({ status: 409 });
  });
  it('при отказе от списания сохраняет реальное показание и оповещение о низком остатке', async () => {
    const s = await supplier(500);
    await suppliers.update(s.id, { balanceAlertThreshold: 200 });
    await configure(s.id, 'ALWAYS', false);
    const o = await add(s.id);
    const got = (await take())!;
    await orders.reportPlacement(
      o.id,
      { success: true, claimToken: got.claimToken, retryable: false, supplierOrderId: 'COD2', balance: 150 },
      undefined
    );
    expect(Number((await suppliers.getById(s.id)).balance)).toBe(150);
    expect((await prisma.ticket.findMany()).map(t => t.dedupeKey)).toEqual([`supplier:${s.id}:low-balance`]);
  });
  it('разные поставщики, одинаковая наложка по ID CRM, правила важнее шаблона', async () => {
    const method = await prisma.paymentMethod.upsert({ where: { crmId: 8472 }, create: { crmId: 8472, name: 'Післяплата' }, update: {} });
    const a = await supplier(null),
      b = await supplier(null);
    await configure(a.id, 'SUPPLIER_TTN', true);
    await configure(b.id, 'SUPPLIER_TTN', false);
    await expect(suppliers.update(a.id, { codBalanceRequired: false })).rejects.toMatchObject({ status: 400 });
    await suppliers.update(a.id, { codBalanceRequired: false, codPaymentCrmIds: [8472] });
    await suppliers.update(b.id, { codBalanceRequired: true, codPaymentCrmIds: [8472] });
    const first = await add(a.id),
      second = await add(b.id),
      unknown = await add(a.id);
    await prisma.order.updateMany({ where: { id: { in: [first.id, second.id] } }, data: { paymentMethodId: method.id } });
    expect((await orders.getById(unknown.id)).balanceWait).toBe('Ожидание баланса');
    expect((await orders.getById(first.id)).balanceWait).toBeNull();
    expect((await orders.getById(second.id)).balanceWait).toBe('Ожидание баланса');
    expect(await take(b.id)).toBeNull();
    expect((await take(a.id))?.id).toBe(first.id);
    expect((await buildPlan(first.id)).supplierPayment.mode).toBe('NONE');
    await suppliers.update(b.id, { codBalanceRequired: null });
    expect((await take(b.id))?.id).toBe(second.id);
  });
  it('отключённые оповещения не скрывают причину в очереди и не мешают проверке', async () => {
    const s = await supplier(null);
    const o = await add(s.id);
    await profile(s.id);
    await suppliers.update(s.id, { mutedBalanceAlerts: ['unknown', 'price', 'low', 'threshold'], balanceAlertThreshold: 1000 });
    await alarmBalance();
    expect((await orders.getById(o.id)).balanceWait).toBe('Ожидание баланса');
    const p = (await claimProbe(2))!;
    await reportProbe(2, s.id, p.token, '100');
    await alarmBalance();
    expect((await orders.getById(o.id)).balanceWait).toBe('Ожидание пополнения');
    await add(s.id, 450, [null]);
    await alarmBalance();
    expect(await prisma.ticket.count()).toBe(0);
    await suppliers.update(s.id, { mutedBalanceAlerts: ['price', 'threshold'] });
    await alarmBalance();
    expect((await prisma.ticket.findMany()).map(t => t.dedupeKey)).toEqual([`supplier:${s.id}:funds:low`]);
    await suppliers.update(s.id, { mutedBalanceAlerts: ['price', 'low'] });
    await alarmBalance();
    expect((await prisma.ticket.findMany({ where: { status: 'OPEN' } })).map(t => t.dedupeKey)).toEqual([`supplier:${s.id}:low-balance`]);
    await suppliers.update(s.id, { mutedBalanceAlerts: ['price', 'low', 'threshold'] });
    expect(await prisma.ticket.count({ where: { status: 'OPEN' } })).toBe(0);
    expect(await take()).toBeNull();
  });
  it('отдельные интервалы свежести и повторной проверки не меняют срок токена', async () => {
    const s = await supplier(500);
    await profile(s.id);
    const o = await add(s.id);
    const age = async (min: number) =>
      prisma.supplier.update({
        where: { id: s.id },
        data: { balanceAt: new Date(Date.now() - min * 60000), balanceProbeAt: new Date(Date.now() - min * 60000) }
      });
    await suppliers.update(s.id, { balanceFreshMin: 30, balanceRetryMin: 7 });
    await age(22);
    expect((await orders.getById(o.id)).balanceWait).toBeNull();
    await age(31);
    expect((await orders.getById(o.id)).balanceWait).toBe('Ожидание баланса');
    const p = (await claimProbe(1))!;
    await reportProbe(1, s.id, p.token, '10');
    await age(4);
    expect(await claimProbe(1)).toBeNull();
    await age(8);
    const retry = (await claimProbe(1))!;
    await suppliers.update(s.id, { balanceRetryMin: 1 });
    await age(1.3);
    expect(await claimProbe(1)).toBeNull();
    await reportProbe(1, s.id, retry.token, '501');
    expect((await take())?.id).toBe(o.id);
  });
  it('фоновое чтение для порога следует сроку актуальности поставщика', async () => {
    const s = await supplier(500);
    await profile(s.id);
    await suppliers.update(s.id, { balanceAlertThreshold: 100, balanceFreshMin: 5 });
    await prisma.supplier.update({ where: { id: s.id }, data: { balanceAt: new Date(Date.now() - 6 * 60000) } });
    expect((await claimProbe(1))?.supplierId).toBe(s.id);
  });
});
