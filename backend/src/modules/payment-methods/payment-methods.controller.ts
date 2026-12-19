import { ItemIdParams } from '@/shared/schemas/search.schemas';
import { RequestHandler } from 'express';
import {
  CreatePaymentMethodDto,
  ListPaymentMethodsQuery,
  UpdatePaymentMethodDto
} from './payment-methods.schema';
import * as paymentMethodsService from './payment-methods.service';

export const list: RequestHandler = async (req, res) => {
  const query = req.validated.query as ListPaymentMethodsQuery;
  const payments = await paymentMethodsService.list(query);
  res.json(payments);
};
export const getById: RequestHandler = async (req, res) => {
  const { id } = req.validated.params as ItemIdParams;
  const payment = await paymentMethodsService.getById(id);
  res.json(payment);
};
export const create: RequestHandler = async (req, res) => {
  const dto = req.validated.body as CreatePaymentMethodDto;
  const payment = await paymentMethodsService.create(dto);
  res.json(payment);
};
export const update: RequestHandler = async (req, res) => {
  const { id } = req.validated.params as ItemIdParams;
  const dto = req.validated.body as UpdatePaymentMethodDto;
  const payment = await paymentMethodsService.update(id, dto);
  res.json(payment);
};
export const remove: RequestHandler = async (req, res) => {
  const { id } = req.validated.params as ItemIdParams;
  await paymentMethodsService.remove(id);
  res.status(204).end();
};
