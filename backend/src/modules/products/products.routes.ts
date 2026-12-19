import { validate } from '@/shared/middlewares/validate';
import { itemIdParamsSchema } from '@/shared/schemas/search.schemas';
import { Router } from 'express';
import * as productsController from './products.controller';
import {
  createProductSchema,
  listProductsQuerySchema,
  updateProductSchema
} from './products.schema';

export const productsRouter = Router();

productsRouter.get(
  '/',
  validate({ query: listProductsQuerySchema }),
  productsController.list
);
productsRouter.get(
  '/:id',
  validate({ params: itemIdParamsSchema }),
  productsController.getById
);
productsRouter.post(
  '/',
  validate({ body: createProductSchema }),
  productsController.create
);
productsRouter.patch(
  '/:id',
  validate({ params: itemIdParamsSchema, body: updateProductSchema }),
  productsController.update
);
productsRouter.delete(
  '/:id',
  validate({ params: itemIdParamsSchema }),
  productsController.remove
);
