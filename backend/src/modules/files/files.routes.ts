import { authenticate } from '@/shared/middlewares/authenticate';
import { validate } from '@/shared/middlewares/validate';
import { HttpError } from '@/shared/errors/http-error';
import { itemIdParamsSchema, type ItemIdParams } from '@/shared/schemas/search.schemas';
import { Router, type Request } from 'express';
import { prisma } from '@/lib/prisma';
import { assertClaim } from '@/modules/orders/orders.service';
import { z } from 'zod';
import * as filesService from './files.service';
import * as rotationService from './screenshot-rotation.service';
import { screenshotRotationSchema } from '@/modules/settings/settings.service';
import { upload } from './upload.middleware';

const kindSchema = z.enum(['TTN', 'SCREENSHOT', 'OTHER']);

const uploadBodySchema = z.preprocess(
  v => v ?? {},
  z.object({
    kind: z.string().toUpperCase().pipe(kindSchema).default('OTHER'),
    // Скриншот задания: номер задания, шаг шаблона и когда снят (до / после шага, при ошибке)
    orderId: z.coerce.number().int().positive().optional(),
    step: z.string().trim().max(200).optional(),
    phase: z.string().toUpperCase().pipe(z.enum(['BEFORE', 'AFTER', 'ERROR', 'OTHER'])).optional(),
    claimToken: z.string().max(100).optional()
  })
);

/**
 * Можно ли привязать файл к заданию: задание есть, а API-ключ - тот, кто его взял (claimToken).
 * Нельзя - файл всё равно сохраняем (BAS не должен падать из-за скриншота), но без привязки.
 */
async function linkableOrder(orderId: number | undefined, req: Request, claimToken: string | undefined) {
  if (!orderId) return null;
  const exists = await prisma.order.count({ where: { id: orderId } });
  if (!exists) return null;
  try {
    await assertClaim(orderId, req.auth, claimToken ?? req.get('x-claim-token') ?? undefined);
    return orderId;
  } catch {
    return null;
  }
}

const listSchema = z.object({
  kind: z.string().toUpperCase().pipe(kindSchema).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50)
});

export const filesRouter = Router();

/**
 * Загрузка файла: multipart/form-data, поле `file`, поле `kind` = TTN | SCREENSHOT | OTHER.
 * Возвращает { id, key, url, ... } - key потом можно передать в /orders/:id/ttn или в тикет.
 */
filesRouter.post(
  '/',
  authenticate({ scopes: ['files:write'] }),
  upload.single('file'),
  validate({ body: uploadBodySchema }),
  async (req, res) => {
    if (!req.file) throw HttpError.badRequest('Передайте файл в поле "file" (multipart/form-data)');
    const body = req.validated.body as z.infer<typeof uploadBodySchema>;
    const orderId = await linkableOrder(body.orderId, req, body.claimToken);
    const file = await filesService.store({
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      kind: body.kind,
      auth: req.auth,
      orderId,
      stepName: orderId ? (body.step ?? null) : null,
      phase: orderId ? (body.phase ?? (body.kind === 'SCREENSHOT' ? 'OTHER' : null)) : null
    });
    res.status(201).json(file);
  }
);

// Ротация скриншотов: предпросмотр (можно с несохранёнными настройками) и запуск вручную
filesRouter.post(
  '/rotation/preview',
  authenticate({ allow: ['user'] }),
  validate({ body: z.preprocess(v => v ?? {}, z.object({ rotation: screenshotRotationSchema.optional() })) }),
  async (req, res) => {
    const { rotation } = req.validated.body as { rotation?: z.infer<typeof screenshotRotationSchema> };
    res.json(await rotationService.preview(rotation));
  }
);
filesRouter.post('/rotation/run', authenticate({ allow: ['user'], roles: ['ADMIN'] }), async (_req, res) => {
  res.json(await rotationService.run({ force: true }));
});

// Список (со ссылками на все файлы, включая PDF ТТН с ПДн) - только пользователям панели
filesRouter.get('/', authenticate({ allow: ['user'] }), validate({ query: listSchema }), async (req, res) => {
  res.json(await filesService.list(req.validated.query as z.infer<typeof listSchema>));
});

/** Метаданные + свежая подписанная ссылка. API-ключу - только файлы заданий в работе и свои загрузки */
filesRouter.get(
  '/:id',
  authenticate({ scopes: ['files:read'] }),
  validate({ params: itemIdParamsSchema }),
  async (req, res) => {
    res.json(await filesService.getForAuth((req.validated.params as ItemIdParams).id, req.auth));
  }
);

/** Редирект на файл (удобно открыть в браузере/скачать из BAS) */
filesRouter.get(
  '/:id/download',
  authenticate({ scopes: ['files:read'] }),
  validate({ params: itemIdParamsSchema }),
  async (req, res) => {
    const file = await filesService.getForAuth((req.validated.params as ItemIdParams).id, req.auth);
    res.redirect(302, file.url);
  }
);

filesRouter.delete(
  '/:id',
  authenticate({ allow: ['user'], roles: ['ADMIN'] }),
  validate({ params: itemIdParamsSchema }),
  async (req, res) => {
    await filesService.remove((req.validated.params as ItemIdParams).id);
    res.status(204).end();
  }
);
