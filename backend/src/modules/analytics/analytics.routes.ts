import { Router } from 'express';
import { z } from 'zod';

import { authenticate } from '@/shared/middlewares/authenticate';
import { validate } from '@/shared/middlewares/validate';
import { CALL_REASONS, CALL_STATUSES } from '@/modules/calls/call-list.service';

import * as analytics from './analytics.service';

// Аналитика и обзвон - только для пользователей панели (в списке обзвона телефоны покупателей)
export const analyticsRouter = Router();
const panel = authenticate({ allow: ['user'] });

const tzSchema = z
  .string()
  .regex(/^[A-Za-z_]+(\/[A-Za-z_+-]+)*$/)
  .max(64)
  .optional();

const periodSchema = z.object({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  tz: tzSchema,
  supplierId: z.coerce.number().int().positive().optional()
});

// ?callStatus=TO_CALL&callStatus=WAIT или ?callStatus=TO_CALL,WAIT
const statusList = z
  .union([z.string(), z.array(z.string())])
  .transform(v => (Array.isArray(v) ? v : v.split(',')).filter(Boolean))
  .pipe(z.array(z.enum(CALL_STATUSES)))
  .optional();

const callsSchema = z.object({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  tz: tzSchema,
  supplierId: z.coerce.number().int().positive().optional(),
  callStatus: statusList,
  reason: z.enum(CALL_REASONS).optional(),
  q: z.string().trim().max(40).optional(),
  // all=1 - все пометки без фильтра по периоду
  all: z.enum(['0', '1']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50)
});

type CallsQuery = z.infer<typeof callsSchema>;

function toCallQuery(q: CallsQuery) {
  const allTime = q.all === '1' || !q.from || !q.to;
  return {
    from: q.from ?? '',
    to: q.to ?? '',
    tz: q.tz,
    supplierId: q.supplierId,
    callStatus: q.callStatus,
    reason: q.reason,
    q: q.q,
    page: q.page,
    pageSize: q.limit,
    allTime
  };
}

analyticsRouter.get('/summary', panel, validate({ query: periodSchema }), async (req, res) => {
  res.json(await analytics.summary(req.validated.query as z.infer<typeof periodSchema>));
});

analyticsRouter.get('/calls', panel, validate({ query: callsSchema }), async (req, res) => {
  res.json(await analytics.callList(toCallQuery(req.validated.query as CallsQuery)));
});

analyticsRouter.get('/calls.csv', panel, validate({ query: callsSchema }), async (req, res) => {
  const q = req.validated.query as CallsQuery;
  const csv = await analytics.callListCsv(toCallQuery(q), q.tz);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="obzvon-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(csv);
});
