import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '@/shared/middlewares/authenticate';
import { validate } from '@/shared/middlewares/validate';
import { itemIdParamsSchema, type ItemIdParams } from '@/shared/schemas/search.schemas';
import * as service from './service-orders.service';

/** /api/service-orders - сервисные заявки в CRM по расписанию (панель: SalesDrive CRM → Сервисные заявки) */
export const serviceOrdersRouter = Router();
const user = authenticate({ allow: ['user'] });
const admin = authenticate({ allow: ['user'], roles: ['ADMIN'] });
const id = (req: { validated: { params?: unknown } }) => (req.validated.params as ItemIdParams).id;

serviceOrdersRouter.get('/', user, async (_req, res) => {
  res.json({ items: await service.list(), meta: service.status() });
});

// Проверить артикулы: что найдено в базе, название и цена (форма задачи)
const resolveSchema = z.object({
  items: z.array(z.object({ sku: z.string().trim().min(1).max(100), quantity: z.number().int().min(1).default(1), price: z.number().min(0).nullable().optional() })).min(1).max(50)
});
serviceOrdersRouter.post('/resolve', user, validate({ body: resolveSchema }), async (req, res) => {
  res.json(await service.resolveItems((req.validated.body as z.infer<typeof resolveSchema>).items));
});

serviceOrdersRouter.post('/', admin, validate({ body: service.createTaskSchema }), async (req, res) => {
  const userId = req.auth?.type === 'user' ? req.auth.userId : undefined;
  res.status(201).json(await service.create(req.validated.body as service.CreateTaskDto, userId));
});
serviceOrdersRouter.patch('/:id', admin, validate({ params: itemIdParamsSchema, body: service.updateTaskSchema }), async (req, res) => {
  res.json(await service.update(id(req), req.validated.body as service.UpdateTaskDto));
});
serviceOrdersRouter.delete('/:id', admin, validate({ params: itemIdParamsSchema }), async (req, res) => {
  await service.remove(id(req));
  res.status(204).end();
});
// Создать заявку сейчас (проверка задачи), расписание не меняется
serviceOrdersRouter.post('/:id/run', admin, validate({ params: itemIdParamsSchema }), async (req, res) => {
  res.json(await service.runNow(id(req)));
});
serviceOrdersRouter.get('/:id/runs', user, validate({ params: itemIdParamsSchema }), async (req, res) => {
  res.json(await service.runs(id(req)));
});
