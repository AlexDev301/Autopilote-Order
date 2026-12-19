import { ItemIdParams } from '@/shared/schemas/search.schemas';
import { RequestHandler } from 'express';
import {
  CreateDeliveryMethodDto,
  ListDeliveryMethodQuery,
  UpdateDeliveryMethodDto
} from './delivery-method.schema';
import * as deliveryMethodsService from './delivery-method.service';

export const list: RequestHandler = async (req, res) => {
  const query = req.validated.query as ListDeliveryMethodQuery;
  const deliveryMethods = await deliveryMethodsService.list(query);
  res.json(deliveryMethods);
};
export const getById: RequestHandler = async (req, res) => {
  const { id } = req.validated.params as ItemIdParams;
  const deliveryMethod = await deliveryMethodsService.getById(id);
  res.json(deliveryMethod);
};
export const getByCrmId: RequestHandler = async (req, res) => {
  const { id } = req.validated.params as ItemIdParams;
  const deliveryMethod = await deliveryMethodsService.getByCrmId(id);
  res.json(deliveryMethod);
};
export const create: RequestHandler = async (req, res) => {
  const dto = req.validated.body as CreateDeliveryMethodDto;
  const deliveryMethod = await deliveryMethodsService.create(dto);
  res.json(deliveryMethod);
};
export const update: RequestHandler = async (req, res) => {
  const { id } = req.validated.params as ItemIdParams;
  const dto = req.validated.body as UpdateDeliveryMethodDto;
  const deliveryMethod = await deliveryMethodsService.update(id, dto);
  res.json(deliveryMethod);
};
export const remove: RequestHandler = async (req, res) => {
  const { id } = req.validated.params as ItemIdParams;
  await deliveryMethodsService.remove(id);
  res.status(204).end();
};
