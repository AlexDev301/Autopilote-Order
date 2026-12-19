import { Router } from 'express';
import { z } from 'zod';

import { authenticate } from '@/shared/middlewares/authenticate';
import { validate } from '@/shared/middlewares/validate';

import * as buyerCheck from './buyer-check.service';
import * as reports from './blackbox-report.service';

// BlackBox (чёрный список покупателей): состояние проверки и пробная проверка номера - для панели
export const blackboxRouter = Router();

const panel = authenticate({ allow: ['user'] });
// Пробная проверка тратит запрос BlackBox (если номера нет в кэше) - только администратор
const admin = authenticate({ allow: ['user'], roles: ['ADMIN'] });

blackboxRouter.get('/status', panel, async (_req, res) => {
  res.json(await buyerCheck.getStatus());
});

const testSchema = z.object({
  phone: z
    .string()
    .trim()
    .max(20, 'Слишком длинный номер')
    .refine(v => v.replace(/\D/g, '').length >= 9, 'Введите номер телефона: 0XXXXXXXXX или 380XXXXXXXXX'),
  // false - спросить BlackBox, даже если номер есть в кэше
  useCache: z.boolean().default(true)
});

blackboxRouter.post('/test', admin, validate({ body: testSchema }), async (req, res) => {
  const { phone, useCache } = req.validated.body as z.infer<typeof testSchema>;
  res.json(await buyerCheck.test(phone, useCache));
});

// Проверить ожидающие задания сейчас, не дожидаясь фоновой задачи
blackboxRouter.post('/run', admin, async (_req, res) => {
  res.json({ checked: await buyerCheck.runDue() });
});

// ---------------------------------------------------------------------------
// Отзыв о покупателе (API v2, method=add)
// ---------------------------------------------------------------------------

const orderIdParams = z.object({ orderId: z.coerce.number().int().positive() });

// Черновик отзыва из данных заказа (телефон, ТТН, ФИО, город, дата) - для формы
blackboxRouter.get('/reports/draft/:orderId', panel, validate({ params: orderIdParams }), async (req, res) => {
  res.json(await reports.draft((req.validated.params as z.infer<typeof orderIdParams>).orderId));
});

const reportSchema = z.object({
  orderId: z.number().int().positive().nullable().optional(),
  phone: z.string().trim().min(1, 'Укажите телефон').max(20),
  ttn: z
    .string()
    .trim()
    .regex(/^[0-9 ]{6,30}$/, 'Номер ТТН - только цифры'),
  lastName: z.string().trim().min(1, 'Укажите фамилию').max(100),
  firstName: z.string().trim().max(100).nullable().optional(),
  typeTrack: z.union([z.literal(1), z.literal(4)], { error: 'Служба доставки: 1 - Нова пошта, 4 - Delivery' }),
  comment: z.string().trim().max(500).nullable().optional(),
  city: z.string().trim().max(100).nullable().optional(),
  date: z
    .string()
    .trim()
    .regex(/^\d{2}\.\d{2}\.\d{4}$/, 'Дата отправки: ДД.ММ.ГГГГ')
    .nullable()
    .optional(),
  cost: z.number().min(0).max(1_000_000).nullable().optional()
});

// Отправить отзыв в BlackBox (тратит запрос; одну накладную - один раз)
blackboxRouter.post('/reports', panel, validate({ body: reportSchema }), async (req, res) => {
  const actor = req.auth?.type === 'user' ? { username: req.auth.username } : undefined;
  res.status(201).json(await reports.send(req.validated.body as z.infer<typeof reportSchema>, actor));
});

const listSchema = z.object({
  orderId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50)
});

blackboxRouter.get('/reports', panel, validate({ query: listSchema }), async (req, res) => {
  res.json(await reports.list(req.validated.query as z.infer<typeof listSchema>));
});
