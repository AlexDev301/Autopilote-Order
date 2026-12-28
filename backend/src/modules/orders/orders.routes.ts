import { bulkSchema, runBulk } from './bulk';
import { orderSelection } from './order-totals';
import { prisma } from '@/lib/prisma';
import type { ListOrdersQuery } from './orders.schema';
import {confirmInput,confirmTtn,requestSupplierCheck} from './supplier-review';
import { HttpError } from '@/shared/errors/http-error';
import { manualAction, manualChange } from './manual-actions';
import { authenticate } from '@/shared/middlewares/authenticate';
import { validate } from '@/shared/middlewares/validate';
import { itemIdParamsSchema, type ItemIdParams } from '@/shared/schemas/search.schemas';
import { upload } from '@/modules/files/upload.middleware';
import { Router } from 'express';
import { z } from 'zod';
import { removeOrderScreenshots } from '@/modules/files/files.service';
import * as c from './orders.controller';
import * as ordersService from './orders.service';
import {
  claimSchema,
  decisionSchema,
  crmIdParamsSchema,
  getOrderQuerySchema,
  listOrdersQuerySchema,
  placementResultSchema,
  heartbeatSchema,
  retrySchema,
  ttnWaitSchema,
  ttnSchema,
  unavailableSchema,
  updateOrderSchema,
  callSchema
} from './orders.schema';

export const ordersRouter = Router();

const read = authenticate({ scopes: ['orders:read'] });
const work = authenticate({ scopes: ['orders:write'] });
const panel = authenticate({ allow: ['user'] });

// Чтение (панель и BAS)
ordersRouter.get('/', read, validate({ query: listOrdersQuerySchema }), c.list);
ordersRouter.get('/stats', read, c.stats);
ordersRouter.get('/selection', panel, validate({ query: listOrdersQuerySchema }), async (req, res) => {
  res.set('Cache-Control','no-store').json(await orderSelection(prisma,req.validated.query as ListOrdersQuery));
});
ordersRouter.post('/bulk', panel, validate({ body: bulkSchema }), async (req, res) => {
  if (req.auth?.type !== 'user') throw HttpError.forbidden();
  res.json(await runBulk(req.validated.body as z.infer<typeof bulkSchema>, req.auth));
});
ordersRouter.get('/crm/:crmId', read, validate({ params: crmIdParamsSchema, query: getOrderQuerySchema }), c.getByCrmId);
ordersRouter.get('/:id', read, validate({ params: itemIdParamsSchema, query: getOrderQuerySchema }), c.getById);
// Скриншоты BAS по заданию (ссылки подписанные, только панели)
ordersRouter.get('/:id/screenshots', panel, validate({ params: itemIdParamsSchema }), async (req, res) => {
  res.json(await ordersService.screenshots((req.validated.params as ItemIdParams).id));
});

const removeShotsBody = z.object({ ids: z.array(z.int().positive().max(2147483647)).min(1).max(50) });
ordersRouter.post(
  '/:id/screenshots/remove',
  authenticate({ allow: ['user'], roles: ['ADMIN'] }),
  validate({ params: itemIdParamsSchema, body: removeShotsBody }),
  async (req, res) => {
    const { id } = req.validated.params as ItemIdParams;
    const { ids } = req.validated.body as z.infer<typeof removeShotsBody>;
    res.json(await removeOrderScreenshots(id, ids));
  }
);

// Жизненный цикл задания (BAS по API-ключу; пользователь панели тоже может - вручную)
ordersRouter.post('/claim', work, validate({ body: claimSchema }), c.claim);
ordersRouter.post('/:id/placement', work, validate({ params: itemIdParamsSchema, body: placementResultSchema }), c.placementResult);
// BAS ещё работает с заданием - продлить блокировку (раз в 1-2 минуты)
ordersRouter.post('/:id/heartbeat', work, validate({ params: itemIdParamsSchema, body: heartbeatSchema }), c.heartbeat);
// Нет товара у поставщика / не найден / другая цена
ordersRouter.post('/:id/unavailable', work, validate({ params: itemIdParamsSchema, body: unavailableSchema }), c.unavailable);
ordersRouter.post('/:id/ttn', work, validate({ params: itemIdParamsSchema, body: ttnSchema }), c.setTtn);
// PDF ТТН: скачать заново из SalesDrive / получить ссылку
ordersRouter.post('/:id/ttn-file/fetch', authenticate({ scopes: ['orders:write', 'files:read'] }), validate({ params: itemIdParamsSchema }), c.fetchTtnPdf);
ordersRouter.get(
  '/:id/ttn-file',
  authenticate({ scopes: ['orders:read', 'files:read'] }),
  validate({ params: itemIdParamsSchema }),
  c.downloadTtnFile
);

// PDF ТТН от поставщика -> S3 (multipart, поле `file`)
ordersRouter.post(
  '/:id/ttn-file',
  authenticate({ scopes: ['orders:write', 'files:write'] }),
  upload.single('file'),
  validate({ params: itemIdParamsSchema }),
  c.uploadTtnFile
);

// Управление из панели
ordersRouter.post('/:id/manual', panel, validate({params:itemIdParamsSchema,body:manualAction}), async (req,res) => {
  if (req.auth?.type !== 'user') throw HttpError.forbidden();
  res.json(await manualChange((req.validated.params as ItemIdParams).id,req.validated.body as z.infer<typeof manualAction>,req.auth));
});
ordersRouter.patch('/:id', panel, validate({ params: itemIdParamsSchema, body: updateOrderSchema }), c.update);
ordersRouter.post('/:id/retry', panel, validate({ params: itemIdParamsSchema, body: retrySchema }), c.retry);
// ТТН не пришла вовремя - снова ждать её от поставщика (заказ у поставщика уже есть, в очередь оформления не возвращается)
// Повторно загрузить заявку из CRM (даже если в CRM она не менялась)
ordersRouter.post('/:id/crm-resync', panel, validate({ params: itemIdParamsSchema }), c.resyncFromCrm);
ordersRouter.post('/:id/ttn-wait', panel, validate({ params: itemIdParamsSchema, body: ttnWaitSchema }), c.resumeTtnWait);
// Товар есть на нашем складе: решение оператора и перепроверка по базе товаров
ordersRouter.post('/:id/decision', panel, validate({ params: itemIdParamsSchema, body: decisionSchema }), c.decide);
ordersRouter.post('/:id/stock-check', panel, validate({ params: itemIdParamsSchema }), c.recheckStock);
ordersRouter.post('/:id/stock-check/skip', panel, validate({ params: itemIdParamsSchema }), c.skipStockCheck);
// Проверка покупателя в BlackBox
ordersRouter.post('/:id/buyer-check', panel, validate({ params: itemIdParamsSchema }), c.recheckBuyer);
ordersRouter.post('/:id/buyer-check/skip', panel, validate({ params: itemIdParamsSchema }), c.skipBuyerCheck);
// Обзвон покупателя
ordersRouter.patch('/:id/call', panel, validate({ params: itemIdParamsSchema, body: callSchema }), c.setCall);

ordersRouter.post('/:id/supplier-check', panel, validate({params:itemIdParamsSchema}), async(req,res)=>{
  const { id } = req.validated.params as ItemIdParams;
  const result = await requestSupplierCheck(id);
  if(result.queued){res.json(result);return;}
  const state = await prisma.order.findUnique({where:{id},select:{
    supplierStatus:true,supplierTtnSeen:true,supplierStatusCheckError:true,supplierCanceledAt:true
  }});
  res.json({...result,state});
});
ordersRouter.post('/:id/confirm-supplier-ttn', authenticate({allow:['user'],roles:['ADMIN']}),validate({params:itemIdParamsSchema,body:confirmInput}),async(req,res)=>{
  if(req.auth?.type!=='user')throw HttpError.forbidden();
  res.json(await confirmTtn((req.validated.params as ItemIdParams).id,req.validated.body as z.infer<typeof confirmInput>,req.auth.userId));
});
