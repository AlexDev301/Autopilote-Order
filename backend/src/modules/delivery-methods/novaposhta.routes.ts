import { Router } from 'express';
import { z } from 'zod';

import { authenticate } from '@/shared/middlewares/authenticate';
import { validate } from '@/shared/middlewares/validate';

import * as np from './novaposhta.service';

// Справочник отделений Новой почты: состояние, загрузка вручную, поиск (что получит шаблон)
export const novaposhtaRouter = Router();

const panel = authenticate({ allow: ['user'] });
const admin = authenticate({ allow: ['user'], roles: ['ADMIN'] });

novaposhtaRouter.get('/status', panel, async (_req, res) => {
  res.json(await np.status());
});

// Загрузить справочник сейчас: запускается в фоне (несколько минут), ход - в GET /status (isRunning, lastError)
novaposhtaRouter.post('/sync', admin, async (_req, res) => {
  res.status(202).json(await np.startSync());
});

const searchQuery = z.object({ q: z.string().trim().min(1).max(200) });
novaposhtaRouter.get('/warehouses', panel, validate({ query: searchQuery }), async (req, res) => {
  const { q } = req.validated.query as z.infer<typeof searchQuery>;
  res.json((await np.search(q)).map(w => ({ ...w, prefix: np.branchPrefix(w.description) })));
});
