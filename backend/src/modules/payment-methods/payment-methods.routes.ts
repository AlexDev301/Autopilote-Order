import { validate } from '@/shared/middlewares/validate';
import { itemIdParamsSchema } from '@/shared/schemas/search.schemas';
import { Router } from 'express';
import * as paymentMethodsController from './payment-methods.controller';
import {
  createPaymentMethodSchema,
  listPaymentMethodsQuerySchema,
  updatePaymentMethodSchema
} from './payment-methods.schema';

export const paymentMethodsRouter = Router();

paymentMethodsRouter.get(
  '/',
  validate({ query: listPaymentMethodsQuerySchema }),
  paymentMethodsController.list
);
paymentMethodsRouter.get(
  '/:id',
  validate({ params: itemIdParamsSchema }),
  paymentMethodsController.getById
);
paymentMethodsRouter.post(
  '/',
  validate({ body: createPaymentMethodSchema }),
  paymentMethodsController.create
);
paymentMethodsRouter.patch(
  '/:id',
  validate({ params: itemIdParamsSchema, body: updatePaymentMethodSchema }),
  paymentMethodsController.update
);
paymentMethodsRouter.delete(
  '/:id',
  validate({ params: itemIdParamsSchema }),
  paymentMethodsController.remove
);
