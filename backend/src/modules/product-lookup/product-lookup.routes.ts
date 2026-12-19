import { Router } from 'express';
import { z } from 'zod';

import { authenticate } from '@/shared/middlewares/authenticate';
import { validate } from '@/shared/middlewares/validate';

import * as stockCheck from './stock-check.service';

// База товаров (плагин OpenCart product_lookup_api): состояние проверки и пробный поиск - для панели
export const productLookupRouter = Router();

const panel = authenticate({ allow: ['user'] });
const admin = authenticate({ allow: ['user'], roles: ['ADMIN'] });

productLookupRouter.get('/status', panel, async (_req, res) => {
  res.json(await stockCheck.getStatus());
});

const testSchema = z.object({
  // Артикулы / модели для пробного поиска (как они записаны в CRM)
  q: z.array(z.string().trim().min(1).max(128)).min(1).max(20)
});

productLookupRouter.post('/test', panel, validate({ body: testSchema }), async (req, res) => {
  res.json(await stockCheck.test((req.validated.body as z.infer<typeof testSchema>).q));
});

// Проверить ожидающие задания сейчас, не дожидаясь фоновой задачи
productLookupRouter.post('/run', admin, async (_req, res) => {
  res.json({ checked: await stockCheck.runDue() });
});
