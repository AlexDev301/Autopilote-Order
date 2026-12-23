import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { HAS_TEST_DB } from './setup';

const { prisma } = await import('@/lib/prisma');
const orders = await import('@/modules/orders/orders.service');
const checks = await import('@/modules/orders/checks.service');
const plan = await import('@/modules/templates/plan.service');
const templates = await import('@/modules/templates/templates.service');
const health = await import('@/modules/suppliers/supplier-health');
const statuses = await import('@/modules/suppliers/supplier-statuses.service');
const ttnPdf = await import('@/modules/orders/ttn-pdf.service');
const { saveTemplateSchema } = await import('@/modules/templates/templates.schema');

type ApiKeyAuth = import('@/shared/types/express').ApiKeyAuth;
const bas: ApiKeyAuth = { type: 'apiKey', apiKeyId: 1, prefix: 'ao_test0001', name: 'BAS', scopes: ['*'] };

describe('Ссылка на PDF ТТН по способу доставки', () => {
  it('своя ссылка способа доставки важнее .env; без неё - только Новая почта', () => {
    expect(ttnPdf.pdfUrlTemplateFor({ deliveryProvider: 'ukrposhta', deliveryMethod: { ttnPdfUrl: '{base}/ukrposhta/print/{ttn}' } })).toBe(
      '{base}/ukrposhta/print/{ttn}'
    );
    expect(ttnPdf.pdfUrlTemplateFor({ deliveryProvider: 'novaposhta', deliveryMethod: { ttnPdfUrl: null } })).toContain('{ttn}');
    expect(ttnPdf.pdfUrlTemplateFor({ deliveryProvider: 'ukrposhta', deliveryMethod: null })).toBeNull();
    expect(ttnPdf.ttnPdfUrl('20450001', 'https://x.test/p/{ttn}.pdf')).toBe('https://x.test/p/20450001.pdf');
  });
  it('{delivery_code}: код страницы способа доставки; Новая почта без кода - nova-poshta; без кода - ссылки нет', async () => {
    const { env } = await import('@/config/env');
    const before = env.SALESDRIVE_TTN_PDF_URL;
    env.SALESDRIVE_TTN_PDF_URL = '{base}/{delivery_code}/print-marking/{ttn}/1/?formId=1';
    try {
      const t = (provider: string | null, method: { ttnPdfUrl: string | null; ttnPdfCode?: string | null } | null) =>
        ttnPdf.pdfUrlTemplateFor({ deliveryProvider: provider, deliveryMethod: method });
      expect(t('ukrposhta', { ttnPdfUrl: null, ttnPdfCode: 'ukrposhta' })).toBe('{base}/ukrposhta/print-marking/{ttn}/1/?formId=1');
      expect(t('novaposhta', { ttnPdfUrl: null, ttnPdfCode: null })).toBe('{base}/nova-poshta/print-marking/{ttn}/1/?formId=1');
      // Свой код у способа Новой почты (например, другая страница) - важнее значения по умолчанию
      expect(t('novaposhta', { ttnPdfUrl: null, ttnPdfCode: 'np-express' })).toBe('{base}/np-express/print-marking/{ttn}/1/?formId=1');
      expect(t('meest', { ttnPdfUrl: null, ttnPdfCode: null })).toBeNull();
      // Своя полная ссылка важнее кода
      expect(t('ukrposhta', { ttnPdfUrl: 'https://x.test/{ttn}', ttnPdfCode: 'ukrposhta' })).toBe('https://x.test/{ttn}');
      // Старая общая ссылка без {delivery_code} - только Новая почта, как раньше
      env.SALESDRIVE_TTN_PDF_URL = '{base}/nova-poshta/print-marking/{ttn}/1/?formId=1';
      expect(t('ukrposhta', { ttnPdfUrl: null, ttnPdfCode: 'ukrposhta' })).toBeNull();
      expect(t('novaposhta', null)).toBe('{base}/nova-poshta/print-marking/{ttn}/1/?formId=1');
    } finally {
      env.SALESDRIVE_TTN_PDF_URL = before;
    }
  });
  it('ключ статуса без регистра, пробелов и точки в конце', () => {
    expect(statuses.statusKey('  Скасовано. ')).toBe(statuses.statusKey('скасовано'));
  });
});

describe.skipIf(!HAS_TEST_DB)('Поставщик: комментарии по кругу, авто-пауза, мониторинг', () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE orders, order_items, customers, supplies, suppliers_templates, supplier_statuses, tickets, crm_outbox, app_settings RESTART IDENTITY CASCADE'
    );
  });
  afterAll(() => prisma.$disconnect());

  const order = async (supplierId: number, extra: Record<string, unknown> = {}) => {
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
  };

  it('варианты комментария чередуются по кругу и закрепляются за заданием', async () => {
    const s = await prisma.supplier.create({
      data: { name: 'П', code: 'C1', commentRotate: true, commentVariants: ['A {{order.crmId}}', 'B', 'C'] }
    });
    await templates.save(s.id, saveTemplateSchema.parse({ commentTemplate: 'шаблон', forms: [{ name: 'О', pageType: 'CHECKOUT', steps: [{ name: 'к', action: 'CLICK', selector: '.x' }] }] }));
    const ids = [];
    for (let i = 0; i < 4; i++) ids.push((await order(s.id)).id);
    const got: string[] = [];
    for (let i = 0; i < 4; i++) {
      const c = (await orders.claimNext({}, bas))!;
      got.push((await plan.buildPlan(c.id)).comment!);
    }
    expect(got.map(c => c[0])).toEqual(['A', 'B', 'C', 'A']);
    // Повторная сборка плана (повтор задания) - тот же вариант
    expect((await plan.buildPlan(ids[1]!)).comment).toBe('B');
    // Галочка выключена - комментарий шаблона
    await prisma.supplier.update({ where: { id: s.id }, data: { commentRotate: false } });
    expect((await plan.buildPlan(ids[1]!)).comment).toBe('шаблон');
  });

  it('комментарий для поставщика из CRM заполнен - уходит он, вариант не берётся и очередь вариантов не сдвигается', async () => {
    const { encrypt } = await import('@/lib/crypto');
    const s = await prisma.supplier.create({ data: { name: 'П', code: 'C2', commentRotate: true, commentVariants: ['A', 'B'] } });
    await templates.save(s.id, saveTemplateSchema.parse({ commentTemplate: 'шаблон', forms: [{ name: 'О', pageType: 'CHECKOUT', steps: [{ name: 'к', action: 'CLICK', selector: '.x' }] }] }));
    const withCrm = await order(s.id, { supplierComment: encrypt('Відправити до 15:00, без передзвону') });
    const plain = await order(s.id);
    const c1 = (await orders.claimNext({}, bas))!;
    expect(c1.id).toBe(withCrm.id);
    const p1 = await plan.buildPlan(c1.id);
    expect(p1).toMatchObject({ comment: 'Відправити до 15:00, без передзвону', commentSource: 'CRM', commentVariant: null });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: c1.id } })).commentVariant).toBeNull();
    // Следующее задание без комментария CRM получает первый вариант: очередь не сдвинулась
    const c2 = (await orders.claimNext({}, bas))!;
    expect(c2.id).toBe(plain.id);
    expect(await plan.buildPlan(c2.id)).toMatchObject({ comment: 'A', commentSource: 'VARIANT' });
  });

  it('шаблон входит по логину, а доступы не заданы - задание ждёт (причина, тикет); задали доступы - выдаётся, тикет закрыт', async () => {
    const gate = await import('@/modules/suppliers/credentials-gate');
    const suppliersSvc = await import('@/modules/suppliers/suppliers.service');
    const s = await prisma.supplier.create({ data: { name: 'С логином', code: 'L1' } });
    await templates.save(
      s.id,
      saveTemplateSchema.parse({
        forms: [
          { name: 'Вход', pageType: 'LOGIN', steps: [{ name: 'логин', action: 'FILL', selector: '#login', valueSource: 'credentials.login' }] },
          { name: 'О', pageType: 'CHECKOUT', steps: [{ name: 'к', action: 'CLICK', selector: '.x' }] }
        ]
      })
    );
    // Поставщик без входа по логину - не блокируется
    const free = await prisma.supplier.create({ data: { name: 'Без логина', code: 'L2' } });
    await templates.save(free.id, saveTemplateSchema.parse({ forms: [{ name: 'О', pageType: 'CHECKOUT', steps: [{ name: 'к', action: 'CLICK', selector: '.x' }] }] }));

    const o = await order(s.id);
    expect(await orders.claimNext({ supplierId: s.id }, bas)).toBeNull();
    expect((await orders.getById(o.id)).blockedReason).toBe(gate.NO_CREDENTIALS_REASON);
    expect(await gate.alarmMissingCredentials()).toBe(1);
    expect(await prisma.ticket.findFirst({ where: { dedupeKey: `supplier:${s.id}:no-credentials`, status: 'OPEN' } })).toMatchObject({ severity: 'HIGH' });

    const f = await order(free.id);
    expect((await orders.claimNext({ supplierId: free.id }, bas))?.id).toBe(f.id);

    await suppliersSvc.setCredentials(s.id, { login: 'shop', password: 'secret123' });
    expect((await orders.getById(o.id)).blockedReason).toBeNull();
    expect((await orders.claimNext({ supplierId: s.id }, bas))?.id).toBe(o.id);
    await gate.alarmMissingCredentials();
    expect(await prisma.ticket.count({ where: { dedupeKey: `supplier:${s.id}:no-credentials`, status: 'OPEN' } })).toBe(0);
  });

  it('неподходящий способ оплаты сохраняется без автоповтора и без паузы поставщика', async () => {
    const supplier = await prisma.supplier.create({ data: { name: 'Тест', failStreakLimit: 1 } });
    await order(supplier.id);
    const task = (await orders.claimNext({}, bas))!;
    const result = await orders.reportPlacement(task.id, {
      claimToken: task.claimToken, success: false, reason: 'PAYMENT_METHOD_MISMATCH',
      retryable: true, error: 'Для способа оплаты «Картка» нужно указать свою ТТН в CRM.'
    }, bas);
    expect(result).toMatchObject({ taskStatus: 'FAILED', failReason: 'PAYMENT_METHOD_MISMATCH', retryAt: null });
    expect(await prisma.supplier.findUniqueOrThrow({ where: { id: supplier.id } })).toMatchObject({ failStreak: 0, pausedAt: null });
  });

  it('после N ошибок подряд поставщик на паузе: задания не выдаются; «нет товара» не считается; возобновление', async () => {
    const s = await prisma.supplier.create({ data: { name: 'П', code: 'P1', failStreakLimit: 2 } });
    for (let i = 0; i < 4; i++) await order(s.id);
    const fail = async (reason: 'SITE_CHANGED' | 'OUT_OF_STOCK') => {
      const c = (await orders.claimNext({}, bas))!;
      await orders.reportPlacement(c.id, { success: false, retryable: false, reason, error: 'нет кнопки', claimToken: c.claimToken }, bas);
    };
    await fail('SITE_CHANGED');
    await fail('OUT_OF_STOCK'); // не считается
    expect((await prisma.supplier.findUniqueOrThrow({ where: { id: s.id } })).pausedAt).toBeNull();
    await fail('SITE_CHANGED');
    const paused = await prisma.supplier.findUniqueOrThrow({ where: { id: s.id } });
    expect(paused.pausedAt).not.toBeNull();
    expect(paused.pauseReason).toMatch(/2 ошибок/);
    expect(await orders.claimNext({}, bas)).toBeNull();
    expect(await prisma.ticket.count({ where: { dedupeKey: `supplier:${s.id}:paused` } })).toBe(1);
    await health.resume(s.id);
    expect((await orders.claimNext({}, bas))?.supplierId).toBe(s.id);
  });

  it('без лимита правило не действует; успешное оформление сбрасывает счётчик', async () => {
    const s = await prisma.supplier.create({ data: { name: 'П', code: 'P2' } });
    for (let i = 0; i < 3; i++) await order(s.id);
    for (let i = 0; i < 2; i++) {
      const c = (await orders.claimNext({}, bas))!;
      await orders.reportPlacement(c.id, { success: false, retryable: false, reason: 'OTHER', error: 'x', claimToken: c.claimToken }, bas);
    }
    expect((await prisma.supplier.findUniqueOrThrow({ where: { id: s.id } })).failStreak).toBe(2);
    const c = (await orders.claimNext({}, bas))!;
    await orders.reportPlacement(c.id, { success: true, supplierOrderId: 'S-1', claimToken: c.claimToken }, bas);
    const after = await prisma.supplier.findUniqueOrThrow({ where: { id: s.id } });
    expect(after.failStreak).toBe(0);
    expect(after.pausedAt).toBeNull();
  });

  it('мониторинг: проверка ТТН и статуса, сопоставление, отмена поставщиком', async () => {
    const s = await prisma.supplier.create({ data: { name: 'Опт', code: 'M1', ttnCheckIntervalMin: 30, statusCheckIntervalMin: 60 } });
    const monitorTpl = (kind: 'STATUS' | 'TTN', field: string) =>
      saveTemplateSchema.parse({
        kind,
        forms: [
          {
            name: 'Мои заказы',
            pageType: 'OTHER',
            urlPattern: 'https://opt.test/orders?q={{order.supplierOrderId}}',
            steps: [{ name: 'Прочитать', action: 'READ', fieldKey: field, selectorType: 'XPATH', selector: "//tr[contains(., '{{order.supplierOrderId}}')]/td[3]" }]
          }
        ]
      });
    const saved = await templates.save(s.id, monitorTpl('STATUS', 'supplierStatus'));
    expect(saved.warnings).toEqual([]);
    await templates.save(s.id, monitorTpl('TTN', 'ttnNumber'));
    // Шаблон мониторинга не мешает шаблонам оформления
    expect((await templates.getActive(s.id)).template).toBeNull();

    // Размещён давно (первая проверка уже должна быть), ждёт ТТН
    const past = new Date(Date.now() - 2 * 3_600_000);
    const o = await order(s.id, { taskStatus: 'WAITING_TTN', supplierOrderId: 'OD-77', placedAt: past, claimToken: 'x' });

    // Сначала ТТН
    const c1 = (await checks.claim({}, bas))!;
    expect(c1.kind).toBe('TTN');
    const p1 = await plan.buildPlan(o.id, bas, { kind: 'TTN' });
    expect(p1.pages[0]!.url).toBe('https://opt.test/orders?q=OD-77');
    expect(p1.pages[0]!.steps![0]!.selector).toContain("'OD-77'");
    // Пока проверка выдана - вторую не дают
    const c2 = (await checks.claim({ kind: 'TTN' }, bas));
    expect(c2).toBeNull();
    await checks.report(o.id, { checkToken: c1.checkToken, success: true, fields: {} });
    // Следующая проверка ТТН - через интервал
    expect(await checks.claim({ kind: 'TTN' }, bas)).toBeNull();

    // Статус: новый статус добавляется в список без сопоставления
    const c3 = (await checks.claim({}, bas))!;
    expect(c3.kind).toBe('STATUS');
    const r3 = await checks.report(o.id, { checkToken: c3.checkToken, success: true, fields: { supplierStatus: 'В обробці', ttnNumber: '20450000111222' } });
    expect(r3.applied).toEqual(['ttn', 'status']);
    const afterTtn = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(afterTtn.deliveryNumber).toBe('20450000111222');
    expect(afterTtn.supplierStatus).toBe('В обробці');
    expect((await statuses.list(s.id)).map(x => [x.name, x.ordersNow])).toEqual([['В обробці', 1]]);

    // Сопоставляем «Скасовано»: статус CRM + отмена
    await statuses.create(s.id, { name: 'Скасовано', crmStatusId: 9, isCancel: true });
    await prisma.order.update({ where: { id: o.id }, data: { nextStatusCheckAt: new Date(Date.now() - 1000) } });
    const c4 = (await checks.claim({ kind: 'STATUS' }, bas))!;
    const r4 = await checks.report(o.id, { checkToken: c4.checkToken, success: true, fields: { supplierStatus: 'скасовано.' } });
    expect(r4.applied).toEqual(['status', 'crm-status', 'canceled']);
    const canceled = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(canceled.supplierCanceledAt).not.toBeNull();
    expect(canceled.statusMonitorDone).toBe(true);
    expect(await prisma.ticket.count({ where: { dedupeKey: `order:${o.id}:supplier-canceled` } })).toBe(1);
    // Отменённый заказ больше не проверяется
    await prisma.order.update({ where: { id: o.id }, data: { nextStatusCheckAt: new Date(Date.now() - 1000) } });
    expect(await checks.claim({}, bas)).toBeNull();
  });

  it('проверка: чужой токен - 409; неудача - один тикет на поставщика и вид', async () => {
    const s = await prisma.supplier.create({ data: { name: 'Опт', code: 'M2' } });
    await templates.save(
      s.id,
      saveTemplateSchema.parse({
        kind: 'STATUS',
        forms: [{ name: 'З', pageType: 'OTHER', urlPattern: 'https://o.test/{{order.supplierOrderId}}', steps: [{ name: 'С', action: 'READ', fieldKey: 'supplierStatus', selector: '.st' }] }]
      })
    );
    const past = new Date(Date.now() - 3_600_000);
    const o1 = await order(s.id, { taskStatus: 'COMPLETED', supplierOrderId: 'A1', placedAt: past });
    const o2 = await order(s.id, { taskStatus: 'COMPLETED', supplierOrderId: 'A2', placedAt: past });
    const c = (await checks.claim({}, bas))!;
    await expect(checks.report(c.orderId, { checkToken: crypto.randomUUID(), success: true })).rejects.toMatchObject({ status: 409 });
    await checks.report(c.orderId, { checkToken: c.checkToken, success: false, error: 'нет таблицы' });
    const c2 = (await checks.claim({}, bas))!;
    expect([o1.id, o2.id]).toContain(c2.orderId);
    expect(c2.orderId).not.toBe(c.orderId);
    await checks.report(c2.orderId, { checkToken: c2.checkToken, success: false, error: 'нет таблицы' });
    expect(await prisma.ticket.count({ where: { dedupeKey: `supplier:${s.id}:check:STATUS` } })).toBe(1);
  });

  it('шаблон мониторинга: только ALWAYS, предупреждения без поля и без номера заказа', async () => {
    expect(saveTemplateSchema.safeParse({ kind: 'TTN', appliesTo: 'OWN_TTN', forms: [{ name: 'x', steps: [] }] }).success).toBe(false);
    const s = await prisma.supplier.create({ data: { name: 'Опт', code: 'M3' } });
    const r = await templates.save(
      s.id,
      saveTemplateSchema.parse({ kind: 'TTN', forms: [{ name: 'З', pageType: 'OTHER', urlPattern: 'https://o.test/orders', steps: [{ name: 'С', action: 'READ', selector: '.ttn', options: { var: 'x' } }] }] })
    );
    expect(r.warnings.join()).toMatch(/fieldKey «ttnNumber»/);
    expect(r.warnings.join()).toMatch(/order\.supplierOrderId/);
  });
});
