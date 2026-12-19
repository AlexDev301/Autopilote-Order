import { authenticate } from '@/shared/middlewares/authenticate';
import { validate } from '@/shared/middlewares/validate';
import { itemIdParamsSchema, type ItemIdParams } from '@/shared/schemas/search.schemas';
import { Router } from 'express';
import { z } from 'zod';
import { buildPlan } from '@/modules/templates/plan.service';
import * as checks from './checks.service';

// /api/checks - проверки заказа у поставщика для исполнителя (мониторинг статуса и ожидание ТТН)
const work = authenticate({ scopes: ['orders:write'] });

const claimSchema = z.object({
  // Только проверки этого поставщика
  supplierId: z.int().positive().optional(),
  // Только этот вид: STATUS - статус заказа, TTN - ТТН поставщика (по умолчанию - любой, сначала ТТН)
  kind: z.enum(['STATUS', 'TTN']).optional()
});
const resultSchema = z.object({
  checkToken: z.uuid(),
  success: z.boolean(),
  fields: z
    .object({
      // Текст статуса заказа на сайте поставщика, как есть («Скасовано»)
      supplierStatus: z.string().trim().min(1).max(200).optional(),
      ttnNumber: z.string().trim().min(5).max(64).optional(),
      carrier: z.enum(['novaposhta', 'ukrposhta', 'meest', 'rozetka_delivery']).optional()
    })
    .optional(),
  error: z.string().max(2000).optional(),
  screenshotKey: z.string().min(1).optional()
});

export const checksRouter = Router();
checksRouter.post('/claim', work, validate({ body: claimSchema }), async (req, res) => {
  const c = await checks.claim(req.validated.body as z.infer<typeof claimSchema>, req.auth);
  if (!c) {
    res.status(204).end();
    return;
  }
  // План по шаблону мониторинга (того же формата, что и план оформления)
  const plan = await buildPlan(c.orderId, req.auth, { kind: c.kind }).catch(err => ({ error: err instanceof Error ? err.message : String(err) }));
  res.json({ ...c, plan });
});
checksRouter.post('/:id/result', work, validate({ params: itemIdParamsSchema, body: resultSchema }), async (req, res) => {
  res.json(await checks.report((req.validated.params as ItemIdParams).id, req.validated.body as z.infer<typeof resultSchema>));
});
