import { authenticate } from '@/shared/middlewares/authenticate';
import { validate } from '@/shared/middlewares/validate';
import { itemIdParamsSchema, type ItemIdParams } from '@/shared/schemas/search.schemas';
import { Router } from 'express';
import { z } from 'zod';
import { buildPlan } from '@/modules/templates/plan.service';
import * as cancel from './cancellation.service';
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

// Deliberately separate from /claim so an older runner cannot execute a cancellation.
const cancelWork = authenticate({ allow: ['apiKey'], scopes: ['orders:write', 'suppliers:read', 'suppliers:credentials'] });
const guardSchema = z.object({
  checkToken: z.uuid(), supplierOrderId: z.string().min(1).max(128), supplierStatus: z.string().min(1).max(200)
});
checksRouter.post('/cancel/claim', cancelWork, validate({ body: claimSchema.pick({ supplierId: true }) }), async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const c = await cancel.claim((req.validated.body as { supplierId?: number }).supplierId, req.auth);
  if (!c) return void res.status(204).end();
  res.json(c);
});
checksRouter.post('/cancel/:id/authorize', cancelWork, validate({ params: itemIdParamsSchema, body: guardSchema }), async (req, res) => {
  res.json(await cancel.authorize((req.validated.params as ItemIdParams).id, req.validated.body as z.infer<typeof guardSchema>, req.auth));
});
checksRouter.post('/cancel/:id/result', cancelWork, validate({ params: itemIdParamsSchema, body: resultSchema }), async (req, res) => {
  res.json(await cancel.report((req.validated.params as ItemIdParams).id, req.validated.body as z.infer<typeof resultSchema>, req.auth));
});
