import { ItemIdParams } from '@/shared/schemas/search.schemas';
import { RequestHandler } from 'express';
import {
  CreateProductDto,
  ListProductsQuery,
  UpdateProductDto
} from './products.schema';
import * as productService from './products.service';

export const list: RequestHandler = async (req, res) => {
  const query = req.validated.query as ListProductsQuery;
  const products = await productService.list(query);
  res.json(products);
};
export const getById: RequestHandler = async (req, res) => {
  const { id } = req.validated.params as ItemIdParams;
  const product = await productService.getById(id);
  res.json(product);
};
export const create: RequestHandler = async (req, res) => {
  const dto = req.validated.body as CreateProductDto;
  const product = await productService.create(dto);
  res.json(product);
};
export const update: RequestHandler = async (req, res) => {
  const { id } = req.validated.params as ItemIdParams;
  const dto = req.validated.body as UpdateProductDto;
  const product = await productService.update(id, dto);
  res.json(product);
};
export const remove: RequestHandler = async (req, res) => {
  const { id } = req.validated.params as ItemIdParams;
  await productService.remove(id);
  res.status(204).end();
};
