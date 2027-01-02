import { saveSupplier } from '@/modules/crm/marketplace-directory';
import { replacementFields } from './ttn-replacement';
import * as marketplace from './marketplace';
import { claimProbe, reportProbe } from './balance-probe';
import { authenticate } from '@/shared/middlewares/authenticate';
import { validate } from '@/shared/middlewares/validate';
import { itemIdParamsSchema, type ItemIdParams } from '@/shared/schemas/search.schemas';
import { Router } from 'express';
import { z } from 'zod';
import * as suppliersService from './suppliers.service';
import { httpUrl } from '@/shared/schemas/url.schema';
import { unknownSources } from '@/modules/templates/templates.meta';
import * as supplierHealth from './supplier-health';
import { HttpError } from '@/shared/errors/http-error';
import * as supplierStatuses from './supplier-statuses.service';
import * as apiMonitor from './api/api-monitor.service';
import { getAdapter, listAdapters } from './api/registry';

// Приставка артикула и оплата поставщику
const supplierExtra = {
  checkCrmBeforeSubmit: z.boolean().optional(),
  // «(OD)» - в нашей базе «Jam331 (OD)», у поставщика «Jam331»: при передаче в BAS приставка убирается. Несколько - через запятую
  skuSuffix: z.string().trim().max(100).nullable().optional(),
  // NONE - при заказе не платим; BALANCE - списывается с баланса у поставщика; REQUISITES - платим по реквизитам
  paymentMode: z.enum(['NONE', 'BALANCE', 'REQUISITES']).optional(),
  paymentTicketExclusions: z
    .array(z.string().regex(/^(?:method:[1-9]\d{0,9}|group:[a-z0-9_-]{1,40})$/, 'Ожидается method:<ID> или group:<ключ>')
      .refine(t => !t.startsWith('method:') || Number(t.slice(7)) <= 2147483647, 'Слишком большой ID способа оплаты'))
    .max(150)
    .transform(values => [...new Set(values)])
    .optional(),
  // Реквизиты / условия оплаты (видны в плане BAS и в тикете «оплатить поставщику»)
  paymentNote: z.string().trim().max(2000).nullable().optional(),
  // Вести баланс кабинета поставщика: BAS присылает баланс и списания, панель показывает их
  trackBalance: z.boolean().optional(),
  codBalanceRequired: z.boolean().nullable().optional(),
  codPaymentCrmIds: z.array(z.int().positive().max(2147483647)).max(100).optional(),
  balanceFreshMin: z.int().min(1).max(1440).optional(),
  balanceRetryMin: z.int().min(1).max(1440).optional(),
  mutedBalanceAlerts: z.array(z.enum(['unknown', 'price', 'low', 'threshold'])).max(4).optional(),
  balanceAlertThreshold: z.number().nonnegative().max(999999999999.99)
    .refine(value => value === Number(value.toFixed(2)), 'Укажите сумму с точностью до копейки').nullable().optional(),
  // Варианты комментария поставщику (со {{источниками}}); при commentRotate чередуются по кругу вместо комментария шаблона
  commentVariants: z
    .array(z.string().trim().max(2000))
    .max(30)
    .transform(list => list.filter(Boolean))
    .superRefine((list, ctx) => {
      const bad = unknownSources(...list);
      if (bad.length) ctx.addIssue({ code: 'custom', message: `Неизвестные переменные: ${bad.map(v => `{{${v}}}`).join(', ')}` });
    })
    .optional(),
  commentRotate: z.boolean().optional(),
  // Авто-пауза: после стольких ошибок оформления подряд задания поставщика перестают выдаваться (null - выключено)
  failStreakLimit: z.int().min(1).max(100).nullable().optional(),
  // Мониторинг у поставщика: интервалы проверок (мин), сколько дней следить за статусом, сколько часов ждать ТТН
  statusCheckIntervalMin: z.int().min(5).max(1440).optional(),
  statusCheckDays: z.int().min(1).max(90).optional(),
  ttnCheckIntervalMin: z.int().min(5).max(1440).optional(),
  ttnWaitHours: z.int().min(1).max(720).optional(),
  // API поставщика: ключ адаптера (GET /suppliers/api-adapters) или null; токен - отдельно (PUT /:id/api-token)
  apiProvider: z
    .string()
    .trim()
    .refine(v => Boolean(getAdapter(v)), 'Неизвестный адаптер API')
    .nullable()
    .optional(),
  // Проверять статус и ТТН через API (вместо шаблонов мониторинга и исполнителя)
  apiMonitor: z.boolean().optional(),
  // ID поставщика в базе товаров (supplier_id товара): по нему проверка по базе назначает поставщика задания
  lookupSupplierId: z.int().positive().nullable().optional()
};

const createSchema = z.object({
  name: z.string().trim().min(2).max(120),
  code: z.string().trim().max(20).optional(),
  // SUPPLIER_TTN - ТТН создаёт поставщик; OWN_TTN - отправка по нашей ТТН;
  // BOTH - оба варианта: есть ТТН в заявке - по нашей ТТН, нет - ТТН поставщика
  ttnMode: z.enum(['SUPPLIER_TTN', 'OWN_TTN', 'BOTH']).optional(),
  // Для OWN_TTN / BOTH (при отправке по нашей ТТН): поставщику нужен ещё и PDF-файл ТТН (иначе только номер)
  ttnFileRequired: z.boolean().optional(),
  siteUrl: httpUrl.optional(),
  loginUrl: httpUrl.optional(),
  ...supplierExtra,
  status: z.boolean().optional()
});
const updateSchema = z.object({
  ...replacementFields,
  name: z.string().trim().min(2).max(120).optional(),
  code: z.string().trim().max(20).nullable().optional(),
  ttnMode: z.enum(['SUPPLIER_TTN', 'OWN_TTN', 'BOTH']).optional(),
  ttnFileRequired: z.boolean().optional(),
  siteUrl: httpUrl.nullable().optional(),
  loginUrl: httpUrl.nullable().optional(),
  ...supplierExtra,
  status: z.boolean().optional()
});
const listSchema = z.object({
  status: z.stringbool().optional(),
  ttnMode: z.enum(['SUPPLIER_TTN', 'OWN_TTN', 'BOTH']).optional(),
  search: z.string().trim().optional()
});
const credentialsSchema = z.object({
  login: z.string().min(1).max(256),
  password: z.string().min(1).max(256)
});
// Cookies в любом формате, который удобен BAS (массив объектов, строка, JSON) - до 256 КБ
const cookiesSchema = z.object({
  cookies: z.unknown().refine(v => v !== undefined && JSON.stringify(v).length <= 262_144, 'cookies пусты или больше 256 КБ')
});

export const suppliersRouter = Router();
const id = (req: { validated: { params?: unknown } }) => (req.validated.params as ItemIdParams).id;

const read = authenticate({ scopes: ['suppliers:read'] });
const admin = authenticate({ allow: ['user'], roles: ['ADMIN'] });
// Секреты: администратор панели или ключ со scope suppliers:credentials
const secrets = authenticate({ roles: ['ADMIN'], scopes: ['suppliers:credentials'] });

suppliersRouter.get('/', read, validate({ query: listSchema }), async (req, res) => {
  res.json(await suppliersService.list(req.validated.query as z.infer<typeof listSchema>));
});
// Какие API поставщиков поддерживаются (адаптеры в коде)
suppliersRouter.get('/api-adapters', read, (_req, res) => {
  res.json(listAdapters());
});
suppliersRouter.get('/:id/marketplace', admin, validate({ params: itemIdParamsSchema }), async (req, res) => {
  await suppliersService.getById(id(req));
  res.json({ ...await marketplace.loadMapping(id(req)), fields: marketplace.fieldNames() });
});
suppliersRouter.put('/:id/marketplace', admin, validate({ params: itemIdParamsSchema, body: marketplace.mappingSchema }), async (req, res) => {
  if (req.auth?.type !== 'user') throw HttpError.forbidden();
  await saveSupplier(id(req), req.validated.body as z.infer<typeof marketplace.mappingSchema>, req.auth.userId);
  res.json({ ok: true });
});
const filterQuery = z.object({ supplierId: z.coerce.number().int().positive().optional() });
suppliersRouter.get('/status-options', read, validate({ query: filterQuery }), async (req, res) => {
  res.json(await supplierStatuses.filterOptions((req.validated.query as z.infer<typeof filterQuery>).supplierId));
});
suppliersRouter.get('/:id', read, validate({ params: itemIdParamsSchema }), async (req, res) => {
  res.json(await suppliersService.getById(id(req)));
});
suppliersRouter.post('/', admin, validate({ body: createSchema }), async (req, res) => {
  res.status(201).json(await suppliersService.create(req.validated.body as z.infer<typeof createSchema>));
});
suppliersRouter.patch('/:id', admin, validate({ params: itemIdParamsSchema, body: updateSchema }), async (req, res) => {
  res.json(await suppliersService.update(id(req), req.validated.body as z.infer<typeof updateSchema>));
});

// Пауза выдачи заданий поставщика: вручную и снятие (в т.ч. авто-паузы после ошибок подряд)
const pauseSchema = z.object({ reason: z.string().trim().max(500).optional() });
suppliersRouter.post('/:id/pause', admin, validate({ params: itemIdParamsSchema, body: pauseSchema }), async (req, res) => {
  await supplierHealth.pause(id(req), (req.validated.body as z.infer<typeof pauseSchema>).reason);
  res.json(await suppliersService.getById(id(req)));
});
suppliersRouter.post('/:id/resume', admin, validate({ params: itemIdParamsSchema }), async (req, res) => {
  await supplierHealth.resume(id(req));
  res.json(await suppliersService.getById(id(req)));
});

suppliersRouter.put('/:id/credentials', admin, validate({ params: itemIdParamsSchema, body: credentialsSchema }), async (req, res) => {
  res.json(await suppliersService.setCredentials(id(req), req.validated.body as z.infer<typeof credentialsSchema>));
});
suppliersRouter.delete('/:id/credentials', admin, validate({ params: itemIdParamsSchema }), async (req, res) => {
  res.json(await suppliersService.clearCredentials(id(req)));
});
suppliersRouter.get('/:id/credentials', secrets, validate({ params: itemIdParamsSchema }), async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await suppliersService.getCredentials(id(req)));
});
// Токен API поставщика - шифруется, наружу не отдаётся (в карточке только hasApiToken)
const apiTokenSchema = z.object({ token: z.string().trim().min(1).max(2000) });
suppliersRouter.put('/:id/api-token', admin, validate({ params: itemIdParamsSchema, body: apiTokenSchema }), async (req, res) => {
  res.json(await suppliersService.setApiToken(id(req), (req.validated.body as z.infer<typeof apiTokenSchema>).token));
});
suppliersRouter.delete('/:id/api-token', admin, validate({ params: itemIdParamsSchema }), async (req, res) => {
  res.json(await suppliersService.setApiToken(id(req), null));
});
// Проверить подключение: один запрос к API (последний известный заказ поставщика)
suppliersRouter.post('/:id/api/test', admin, validate({ params: itemIdParamsSchema }), async (req, res) => {
  await suppliersService.getById(id(req));
  res.json(await apiMonitor.testConnection(id(req)));
});
// Проверить статус и ТТН заказов поставщика через API прямо сейчас (не дожидаясь интервала)
suppliersRouter.post('/:id/api/check', admin, validate({ params: itemIdParamsSchema }), async (req, res) => {
  await suppliersService.getById(id(req));
  res.json(await apiMonitor.runSupplier(id(req), { force: true }));
});

// Баланс кабинета поставщика: BAS прочитал его (вне задания, напр. при входе) или оператор ввёл вручную
const balanceSchema = z.object({ balance: z.union([z.number(), z.string().trim().min(1).max(64)]) });
suppliersRouter.put(
  '/:id/balance',
  authenticate({ scopes: ['orders:write'] }),
  validate({ params: itemIdParamsSchema, body: balanceSchema }),
  async (req, res) => {
    const { balance } = req.validated.body as z.infer<typeof balanceSchema>;
    res.json(await suppliersService.setBalance((req.validated.params as ItemIdParams).id, balance));
  }
);
suppliersRouter.put('/:id/cookies', secrets, validate({ params: itemIdParamsSchema, body: cookiesSchema }), async (req, res) => {
  res.json(await suppliersService.setCookies(id(req), (req.validated.body as { cookies: unknown }).cookies));
});
suppliersRouter.delete('/:id/cookies', secrets, validate({ params: itemIdParamsSchema }), async (req, res) => {
  await suppliersService.clearCookies(id(req));
  res.status(204).end();
});

// Статусы заказа на сайте поставщика (собирает мониторинг) и их сопоставление с нашими
const statusParams = z.object({ id: z.coerce.number().int().positive(), statusId: z.coerce.number().int().positive() });
const statusBody = z.object({
  // Название для людей (можно по-русски)
  name: z.string().trim().min(1).max(200).optional(),
  // Значение, как его отдаёт API или сайт (по нему статус узнаётся); при создании не указано - как название
  code: z.string().trim().min(1).max(200).optional(),
  // Цвет в панели; null - авто (отмена красный, конечный зелёный, остальные синий)
  color: z.enum(supplierStatuses.STATUS_COLORS).nullable().optional(),
  // Статус SalesDrive, который выставить в заявке
  crmStatusId: z.int().positive().nullable().optional(),
  // Поставщик отменил заказ: тикет, Telegram, пометка в панели
  canCancel: z.boolean().optional(),
  isCancel: z.boolean().optional(),
  // Конечный статус: дальше не проверять
  isFinal: z.boolean().optional()
});
suppliersRouter.get('/:id/statuses', read, validate({ params: itemIdParamsSchema }), async (req, res) => {
  res.json(await supplierStatuses.list(id(req)));
});
// Какие статусы бывают в API поставщика (код + подпись): подсказка для поля «Значение в API»
suppliersRouter.get('/:id/statuses/known', read, validate({ params: itemIdParamsSchema }), async (req, res) => {
  const s = await suppliersService.getById(id(req));
  res.json(getAdapter(s.apiProvider)?.knownStatuses ?? []);
});
// Заполнить статусы из API: добавить все известные, которых ещё нет
suppliersRouter.post('/:id/statuses/import', admin, validate({ params: itemIdParamsSchema }), async (req, res) => {
  const s = await suppliersService.getById(id(req));
  const adapter = getAdapter(s.apiProvider);
  if (!adapter) throw HttpError.badRequest('У поставщика не выбран API');
  res.json(await supplierStatuses.importKnown(id(req), adapter.knownStatuses));
});
suppliersRouter.post(
  '/:id/statuses',
  admin,
  validate({ params: itemIdParamsSchema, body: statusBody.extend({ name: z.string().trim().min(1).max(200) }) }),
  async (req, res) => {
    res.status(201).json(await supplierStatuses.create(id(req), req.validated.body as z.infer<typeof statusBody> & { name: string }));
  }
);
suppliersRouter.patch('/:id/statuses/:statusId', admin, validate({ params: statusParams, body: statusBody }), async (req, res) => {
  const p = req.validated.params as z.infer<typeof statusParams>;
  res.json(await supplierStatuses.update(p.id, p.statusId, req.validated.body as z.infer<typeof statusBody>));
});
suppliersRouter.delete('/:id/statuses/:statusId', admin, validate({ params: statusParams }), async (req, res) => {
  const p = req.validated.params as z.infer<typeof statusParams>;
  await supplierStatuses.remove(p.id, p.statusId);
  res.status(204).end();
});

const probeAuth = authenticate({allow:['apiKey'], scopes:['orders:write','suppliers:credentials','suppliers:read']});
const probeInput = z.object({supplierId:z.int().positive().optional()});
const probeResult = z.object({token:z.uuid(),balance:z.string().trim().min(1).max(64)});
suppliersRouter.post('/balance/claim',probeAuth,validate({body:probeInput}),async(req,res)=>{
  if (req.auth?.type!=='apiKey') throw HttpError.forbidden('API key required');
  const probe=await claimProbe(req.auth.apiKeyId,(req.validated.body as z.infer<typeof probeInput>).supplierId);
  res.setHeader('Cache-Control','no-store');
  if (!probe) {res.status(204).end(); return;}
  res.json(probe);
});
suppliersRouter.post('/:id/balance/result',probeAuth,validate({params:itemIdParamsSchema,body:probeResult}),async(req,res)=>{
  if (req.auth?.type!=='apiKey') throw HttpError.forbidden('API key required');
  const input=req.validated.body as z.infer<typeof probeResult>;
  res.json(await reportProbe(req.auth.apiKeyId,id(req),input.token,input.balance));
});
