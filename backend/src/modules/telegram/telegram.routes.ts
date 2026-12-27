import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { kindKeys } from './notification-kinds';
import { authenticate } from '@/shared/middlewares/authenticate';
import { validate } from '@/shared/middlewares/validate';
import { HttpError } from '@/shared/errors/http-error';
import { itemIdParamsSchema, type ItemIdParams } from '@/shared/schemas/search.schemas';
import type { UserAuth } from '@/shared/types/express';
import { Router } from 'express';
import * as links from './telegram-links.service';
import { botUsername, isTelegramEnabled, telegramWebhook } from './telegram';

export const telegramRouter = Router();
const user = authenticate({ allow: ['user'] });
const admin = authenticate({ allow: ['user'], roles: ['ADMIN'] });

// Webhook от Telegram (используется при TELEGRAM_MODE=webhook)
telegramRouter.post('/webhook', telegramWebhook);

/** Код привязки: показать пользователю, он отправляет боту /start <код> (или открывает deepLink) */
telegramRouter.post('/link-code', user, async (req, res) => {
  if (!isTelegramEnabled()) throw HttpError.serviceUnavailable('Telegram-бот не настроен (TELEGRAM_BOT_TOKEN)');
  const { code, expiresAt } = await links.createLinkCode((req.auth as UserAuth).userId);
  const username = botUsername();
  res.json({
    code,
    expiresAt,
    command: `/start ${code}`,
    deepLink: username ? `https://t.me/${username}?start=${code}` : null
  });
});

/** Своя привязка */
telegramRouter.get('/me', user, async (req, res) => {
  res.json(await links.getForUser((req.auth as UserAuth).userId));
});
const preferences = z.object({
  notify: z.boolean().optional(),
  minSeverity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
  mutedKinds: z.array(z.enum(kindKeys)).max(kindKeys.length).transform(items => [...new Set(items)]).optional()
}).strict().refine(v => Object.keys(v).length > 0);
telegramRouter.patch('/me', user, validate({ body: preferences }), async (req, res) => {
  const userId = (req.auth as UserAuth).userId;
  const { count } = await prisma.telegramLink.updateMany({
    where: { userId }, data: req.validated.body as z.infer<typeof preferences>
  });
  if (!count) throw HttpError.notFound('Telegram не привязан');
  res.json(await links.getForUser(userId));
});
telegramRouter.delete('/me', user, async (req, res) => {
  await links.unlinkUser((req.auth as UserAuth).userId);
  res.status(204).end();
});

/** Все привязки (ADMIN) */
telegramRouter.get('/links', admin, async (_req, res) => {
  res.json(await links.list());
});
telegramRouter.delete('/links/:id', admin, validate({ params: itemIdParamsSchema }), async (req, res) => {
  await links.unlink((req.validated.params as ItemIdParams).id);
  res.status(204).end();
});
