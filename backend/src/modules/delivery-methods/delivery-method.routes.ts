import { validate } from '@/shared/middlewares/validate';
import { itemIdParamsSchema } from '@/shared/schemas/search.schemas';
import { Router } from 'express';
import * as deliveryMethodsController from './delivery-method.controller';
import {
  createDeliveryMethodSchema,
  listDeliveryMethodQuerySchema,
  updateDeliveryMethodSchema
} from './delivery-method.schema';

export const deliveryMethodsRouter = Router();

deliveryMethodsRouter.get(
  '/',
  validate({ query: listDeliveryMethodQuerySchema }),
  deliveryMethodsController.list
);
deliveryMethodsRouter.get(
  '/crm/:id',
  validate({ params: itemIdParamsSchema }),
  deliveryMethodsController.getByCrmId
);
deliveryMethodsRouter.get(
  '/:id',
  validate({ params: itemIdParamsSchema }),
  deliveryMethodsController.getById
);
deliveryMethodsRouter.post(
  '/',
  validate({ body: createDeliveryMethodSchema }),
  deliveryMethodsController.create
);
deliveryMethodsRouter.patch(
  '/:id',
  validate({ params: itemIdParamsSchema, body: updateDeliveryMethodSchema }),
  deliveryMethodsController.update
);
deliveryMethodsRouter.delete(
  '/:id',
  validate({ params: itemIdParamsSchema }),
  deliveryMethodsController.remove
);
