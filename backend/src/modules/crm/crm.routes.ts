import { history, historyQuery } from './request-history';
import * as stockCheck from '@/modules/product-lookup/stock-check.service';
import * as buyerCheck from '@/modules/blackbox/buyer-check.service';
import { env } from '@/config/env';
import * as dictionaries from './crm-dictionaries.service';
import { authenticate } from '@/shared/middlewares/authenticate';
import { validate } from '@/shared/middlewares/validate';
import { HttpError } from '@/shared/errors/http-error';
import { Router } from 'express';
import { z } from 'zod';
import * as sync from './crm-sync.service';
import * as writeback from './crm-writeback.service';
import * as taskStatus from './crm-task-status';
import * as refusals from './refusal-monitor.service';
import * as settingsSvc from '@/modules/settings/settings.service';
import { assertManualAllowed } from '@/shared/utils/manual-throttle';
import { itemIdParamsSchema, type ItemIdParams } from '@/shared/schemas/search.schemas';
import * as sites from './sites';
import * as markets from './marketplace-directory';
import * as sd from './salesdrive/salesdrive.client';

const settingsSchema = z.object({
  enabled: z.boolean().optional(),
  // Минимум 90 с: при 1000 запросах/сутки в SalesDrive опрос чаще не влезет в лимит
  intervalSec: z.int().min(90, 'Минимум 90 секунд (лимит SalesDrive 1000 запросов/сутки)').max(86_400).optional(),
  // Доп. фильтры SalesDrive: { "statusId": [1, 2], "organizationId": 3 }
  extraFilters: z.record(z.string(), z.unknown()).nullable().optional(),
  // Сбросить курсор: заново пройтись по заявкам с указанной даты (null - по умолчанию, lookback)
  resetCursor: z.coerce.date().nullable().optional(),
  // Сопоставление статусов с опциями списка в CRM: { "PLACED": 12, "OUT_OF_STOCK": 15 }
  taskStatusValues: z
    .partialRecord(z.enum(Object.keys(taskStatus.CRM_TASK_STATUSES) as [taskStatus.CrmTaskStatus, ...taskStatus.CrmTaskStatus[]]), z.union([z.int(), z.string().min(1)]))
    .nullable()
    .optional()
});

export const crmRouter = Router();

const siteAdmin = authenticate({ allow: ['user'], roles: ['ADMIN'] });
crmRouter.get('/requests', siteAdmin, validate({ query: historyQuery }), async (req, res) => {
  res.json(await history(req.validated.query as z.infer<typeof historyQuery>));
});
const rotation = z.object({ days: settingsSvc.crmHistorySchema.shape.days.removeDefault() });
crmRouter.put('/requests/rotation', siteAdmin, validate({ body: rotation }), async (req, res) => {
  if (req.auth?.type !== 'user') throw HttpError.forbidden();
  res.json(await settingsSvc.update('crmHistory', req.validated.body as { days: number }, req.auth.userId));
});

crmRouter.get('/marketplaces', siteAdmin, async (_req, res) => {
  res.json(await markets.listMarkets());
});
crmRouter.put('/marketplaces', siteAdmin, validate({ body: markets.changeSchema }), async (req, res) => {
  if (req.auth?.type !== 'user') throw HttpError.forbidden();
  res.json(await markets.changeMarket(req.validated.body as z.infer<typeof markets.changeSchema>, req.auth.userId));
});
crmRouter.get('/sites', siteAdmin, async (_req, res) => {
  res.json(await sites.getCatalog());
});
crmRouter.post('/sites/import', siteAdmin, async (_req, res) => {
  res.json(await sites.previewSites());
});
crmRouter.put('/sites', siteAdmin, validate({ body: sites.catalogSchema }), async (req, res) => {
  if (req.auth?.type !== 'user') throw HttpError.forbidden();
  res.json(await markets.saveSites(req.validated.body as z.infer<typeof sites.catalogSchema>, req.auth.userId));
});

crmRouter.get('/sync/status', authenticate({ scopes: ['crm:sync'] }), async (_req, res) => {
  res.json(await sync.getStatus());
});

// Ручные запуски тратят лимит SalesDrive: только ADMIN (или ключ с crm:sync), не чаще раза в минуту
const manualRun = authenticate({ roles: ['ADMIN'], scopes: ['crm:sync'] });

crmRouter.post('/sync/run', manualRun, async (_req, res) => {
  assertManualAllowed('sync');
  const result = await sync.runSync('manual');
  // Новые задания - сразу проверить по базе товаров и в BlackBox (как после автоматического опроса)
  if ('created' in result && result.created) {
    stockCheck.kick();
    buyerCheck.kick();
  }
  res.status(result.status === 'error' ? 502 : 200).json(result);
});

crmRouter.patch(
  '/sync/settings',
  authenticate({ allow: ['user'], roles: ['ADMIN'] }),
  validate({ body: settingsSchema }),
  async (req, res) => {
    const { taskStatusValues, ...rest } = req.validated.body as z.infer<typeof settingsSchema>;
    // Сопоставление колонки статуса хранится в настройках сервиса
    if (taskStatusValues !== undefined) {
      const userId = req.auth?.type === 'user' ? req.auth.userId : undefined;
      await settingsSvc.update('crmTaskStatusValues', { values: taskStatusValues ?? {} }, userId);
    }
    res.json(await sync.updateSettings(rest));
  }
);

/**
 * Проверка подключения: берёт 1 последнюю заявку как есть.
 * Удобно, чтобы посмотреть реальные имена полей (autoOrder).
 * Тратит 1 запрос из лимита SalesDrive.
 */
crmRouter.get('/sync/test', authenticate({ allow: ['user'], roles: ['ADMIN'] }), async (_req, res) => {
  if (!sd.isConfigured()) throw HttpError.serviceUnavailable('SALESDRIVE_API_KEY is not set');
  const data = await sd.listOrders({ page: 1, limit: 1 }, { operation: 'test' });
  const sample = data.data[0] as Record<string, unknown> | undefined;
  res.json({
    ok: true,
    pagination: data.pagination,
    expectedFields: {
      [env.SALESDRIVE_FIELD_AUTO_ORDER]: sample ? sample[env.SALESDRIVE_FIELD_AUTO_ORDER] ?? '(нет поля)' : null,
      [env.SALESDRIVE_FIELD_SUPPLIER_TTN]: sample ? sample[env.SALESDRIVE_FIELD_SUPPLIER_TTN] ?? '(нет поля)' : null,
      [env.SALESDRIVE_FIELD_TASK_ID]: sample ? sample[env.SALESDRIVE_FIELD_TASK_ID] ?? '(нет поля)' : null
    },
    sampleKeys: sample ? Object.keys(sample) : [],
    sample
  });
});

// ---------------------------------------------------------------------------
// Очередь записи в CRM
// ---------------------------------------------------------------------------

const outboxListSchema = z.object({
  status: z.enum(['PENDING', 'SENT', 'FAILED']).optional(),
  orderId: z.coerce.number().int().positive().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50)
});

crmRouter.get('/outbox', authenticate({ scopes: ['crm:sync'] }), validate({ query: outboxListSchema }), async (req, res) => {
  const q = req.validated.query as z.infer<typeof outboxListSchema>;
  res.json({ ...(await writeback.list(q)), counts: await writeback.counts() });
});

crmRouter.post(
  '/outbox/:id/retry',
  authenticate({ allow: ['user'], roles: ['ADMIN'] }),
  validate({ params: itemIdParamsSchema }),
  async (req, res) => {
    res.json(await writeback.retry((req.validated.params as ItemIdParams).id));
  }
);

/** Отправить очередь сейчас (не дожидаясь воркера) */
crmRouter.post('/outbox/flush', manualRun, async (_req, res) => {
  assertManualAllowed('flush');
  const statuses = await taskStatus.pushTaskStatuses();
  const supplierOrders = await taskStatus.pushSupplierOrderIds();
  res.json({ ...(await writeback.processOutbox(20, { manual: true })), statusesQueued: statuses, supplierOrdersQueued: supplierOrders });
});

/**
 * Записать в CRM заново ID автозаказа, статус автозаказа и ТТН по всем заданиям
 * (после исправления формата PUT: старые записи SalesDrive принял, но не применил)
 */
crmRouter.post('/outbox/resend-all', authenticate({ allow: ['user'], roles: ['ADMIN'] }), async (_req, res) => {
  const r = await writeback.resendAll();
  const statuses = await taskStatus.pushTaskStatuses(5000);
  res.json({ ...r, statusesQueued: statuses });
});

/** Статусы автозаказа для колонки в CRM: коды, значения, сопоставление с опциями списка */
crmRouter.get('/task-statuses', authenticate({ scopes: ['crm:sync'] }), async (_req, res) => {
  res.json(await taskStatus.listForSetup());
});

// ---------------------------------------------------------------------------
// Справочники из CRM: способы оплаты, доставки, статусы заявки
// ---------------------------------------------------------------------------

const importSchema = z.preprocess(
  v => v ?? {},
  z.object({
    // Что загрузить; по умолчанию - всё (3 запроса из лимита SalesDrive)
    what: z.array(z.enum(dictionaries.DICTIONARIES)).min(1).default([...dictionaries.DICTIONARIES])
  })
);

crmRouter.post('/dictionaries/import', manualRun, validate({ body: importSchema }), async (req, res) => {
  assertManualAllowed('dictionaries');
  if (!sd.isConfigured()) throw HttpError.serviceUnavailable('SALESDRIVE_API_KEY is not set');
  const { what } = req.validated.body as z.infer<typeof importSchema>;
  const userId = req.auth?.type === 'user' ? req.auth.userId : undefined;
  res.json(await dictionaries.importDictionaries(what, { manual: true, userId }));
});

// ---------------------------------------------------------------------------
// Мониторинг отказов (настройки - PATCH /api/settings { refusalMonitoring })
// ---------------------------------------------------------------------------

crmRouter.get('/refusals/status', authenticate({ scopes: ['crm:sync'] }), async (_req, res) => {
  res.json(await refusals.monitorStatus());
});

crmRouter.post('/refusals/run', manualRun, async (_req, res) => {
  assertManualAllowed('refusals');
  res.json(await refusals.runMonitor({ manual: true }));
});
