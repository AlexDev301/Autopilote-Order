import { authenticate } from '@/shared/middlewares/authenticate';
import { validate } from '@/shared/middlewares/validate';
import { itemIdParamsSchema, type ItemIdParams } from '@/shared/schemas/search.schemas';
import { Router } from 'express';
import { z } from 'zod';
import * as filesService from '@/modules/files/files.service';
import { upload } from '@/modules/files/upload.middleware';
import { HttpError } from '@/shared/errors/http-error';
import * as ticketsService from './tickets.service';
import { httpUrl } from '@/shared/schemas/url.schema';

const severity = z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
const ticketStatus = z.enum(['OPEN', 'PROCESSING', 'CLOSE']);

const createSchema = z.object({
  title: z.string().trim().min(3).max(250),
  message: z.string().max(10_000).optional(),
  severity: severity.default('MEDIUM'),
  orderId: z.int().positive().optional(),
  dedupeKey: z.string().max(200).optional(),
  // Скриншоты: внешние ссылки или ключи файлов, загруженных через POST /files
  screenshots: z
    .array(z.object({ url: httpUrl, name: z.string().optional(), originalName: z.string().optional() }))
    .max(10)
    .optional(),
  screenshotKeys: z.array(z.string().min(1)).max(10).optional()
});

/** Список через запятую: ?status=OPEN,PROCESSING */
const csv = <T extends z.ZodType>(item: T) =>
  z.preprocess(v => (typeof v === 'string' ? v.split(',').map(x => x.trim()).filter(Boolean) : v), z.array(item).min(1)).optional();

const listSchema = z.object({
  status: csv(ticketStatus),
  severity: csv(severity),
  source: z.enum(['PANEL', 'BAS', 'BACKEND']).optional(),
  orderId: z.coerce.number().int().positive().optional(),
  // Номер заявки в CRM (как в списке заданий: #1001)
  crmId: z.string().trim().regex(/^#?\d{1,20}$/, 'Номер заказа CRM - цифры').transform(v => v.replace('#', '')).optional(),
  // yes - только тикеты по заказам, no - общие (интеграции, сайт поставщика)
  hasOrder: z.enum(['yes', 'no']).optional(),
  // Поставщик заказа тикета
  supplierId: z.coerce.number().int().positive().optional(),
  // Тип проблемы (по ключу тикета): см. ticketsService.TICKET_KINDS
  kind: csv(z.enum(ticketsService.TICKET_KIND_KEYS)),
  // Поиск по заголовку и тексту; «#1001» или «1001» - ещё и по номеру заказа
  search: z.string().trim().min(1).max(200).optional(),
  createdFrom: z.coerce.date().optional(),
  createdTo: z.coerce.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50)
});

export const ticketsRouter = Router();

ticketsRouter.get(
  '/',
  authenticate({ scopes: ['tickets:read'] }),
  validate({ query: listSchema }),
  async (req, res) => {
    res.json(await ticketsService.list(req.validated.query as z.infer<typeof listSchema>));
  }
);

// Типы тикетов для фильтра в панели
ticketsRouter.get('/kinds', authenticate({ scopes: ['tickets:read'] }), (_req, res) => {
  res.json(Object.entries(ticketsService.TICKET_KINDS).map(([key, k]) => ({ key, label: k.label })));
});

const bulkIds = z.array(z.int().positive().max(2147483647)).min(1).max(100).transform(ids => [...new Set(ids)]);
const bulkBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('DELETE'), ids: bulkIds }),
  z.object({ action: z.literal('STATUS'), ids: bulkIds, status: ticketStatus })
]);
ticketsRouter.post('/bulk', authenticate({ allow: ['user'] }), validate({ body: bulkBody }), async (req, res) => {
  const body = req.validated.body as z.infer<typeof bulkBody>;
  if (body.action === 'DELETE' && (req.auth?.type !== 'user' || req.auth.role !== 'ADMIN'))
    throw HttpError.forbidden('Удалять тикеты может только администратор');
  res.json(await ticketsService.bulk(body.ids, body.action === 'DELETE' ? null : body.status));
});

ticketsRouter.get(
  '/:id',
  authenticate({ scopes: ['tickets:read'] }),
  validate({ params: itemIdParamsSchema }),
  async (req, res) => {
    res.json(await ticketsService.getById((req.validated.params as ItemIdParams).id));
  }
);

ticketsRouter.post(
  '/',
  authenticate({ scopes: ['tickets:write'] }),
  validate({ body: createSchema }),
  async (req, res) => {
    const { screenshotKeys, screenshots, ...dto } = req.validated.body as z.infer<typeof createSchema>;
    const ticket = await ticketsService.create({
      ...dto,
      screenshots: [...(screenshots ?? []), ...(screenshotKeys ?? []).map(storageKey => ({ storageKey }))],
      source: req.auth?.type === 'apiKey' ? 'BAS' : 'PANEL'
    });
    res.status(201).json(ticket);
  }
);

ticketsRouter.delete(
  '/:id',
  authenticate({ allow: ['user'], roles: ['ADMIN'] }),
  validate({ params: itemIdParamsSchema }),
  async (req, res) => {
    await ticketsService.remove((req.validated.params as ItemIdParams).id);
    res.status(204).end();
  }
);

ticketsRouter.patch(
  '/:id',
  authenticate({ allow: ['user'] }),
  validate({ params: itemIdParamsSchema, body: z.object({ status: ticketStatus }) }),
  async (req, res) => {
    const { id } = req.validated.params as ItemIdParams;
    const { status } = req.validated.body as { status: z.infer<typeof ticketStatus> };
    res.json(await ticketsService.setStatus(id, status));
  }
);

/** Загрузка скриншотов к тикету: multipart, поле `files` (до 10 картинок) - сразу в S3 */
ticketsRouter.post(
  '/:id/screenshots',
  authenticate({ scopes: ['tickets:write', 'files:write'] }),
  upload.array('files', 10),
  validate({ params: itemIdParamsSchema }),
  async (req, res) => {
    const { id } = req.validated.params as ItemIdParams;
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (!files.length) throw HttpError.badRequest('Передайте файлы в поле "files" (multipart/form-data)');
    await ticketsService.getById(id);
    const stored = [];
    for (const f of files) {
      stored.push(
        await filesService.store({ buffer: f.buffer, originalName: f.originalname, kind: 'SCREENSHOT', auth: req.auth })
      );
    }
    res.status(201).json(await ticketsService.addScreenshots(id, stored.map(f => ({ storageKey: f.key }))));
  }
);
