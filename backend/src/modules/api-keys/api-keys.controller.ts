import type { ItemIdParams } from '@/shared/schemas/search.schemas';
import type { RequestHandler } from 'express';
import { API_KEY_SCOPES } from './api-key.scopes';
import type { CreateApiKeyDto, ListApiKeysQuery, UpdateApiKeyDto } from './api-keys.schema';
import * as apiKeysService from './api-keys.service';

export const scopes: RequestHandler = (_req, res) => {
  res.json(Object.entries(API_KEY_SCOPES).map(([scope, description]) => ({ scope, description })));
};

export const list: RequestHandler = async (req, res) => {
  res.json(await apiKeysService.list(req.validated.query as ListApiKeysQuery));
};

export const getById: RequestHandler = async (req, res) => {
  const { id } = req.validated.params as ItemIdParams;
  res.json(await apiKeysService.getById(id));
};

export const create: RequestHandler = async (req, res) => {
  const actorId = req.auth?.type === 'user' ? req.auth.userId : undefined;
  const created = await apiKeysService.create(req.validated.body as CreateApiKeyDto, actorId);
  res.status(201).json({
    ...created,
    warning: 'Сохраните ключ сейчас - повторно его получить нельзя, только перевыпустить.'
  });
};

export const update: RequestHandler = async (req, res) => {
  const { id } = req.validated.params as ItemIdParams;
  res.json(await apiKeysService.update(id, req.validated.body as UpdateApiKeyDto));
};

export const regenerate: RequestHandler = async (req, res) => {
  const { id } = req.validated.params as ItemIdParams;
  const result = await apiKeysService.regenerate(id);
  res.json({ ...result, warning: 'Старый ключ больше не действует. Сохраните новый.' });
};

export const revoke: RequestHandler = async (req, res) => {
  const { id } = req.validated.params as ItemIdParams;
  await apiKeysService.revoke(id);
  res.status(204).end();
};

/** Проверка ключа: BAS может дернуть, чтобы убедиться, что ключ рабочий и какие у него права */
export const whoami: RequestHandler = (req, res) => {
  res.json(req.auth);
};
