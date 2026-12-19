import { Router } from 'express';
import { authenticate } from '@/shared/middlewares/authenticate';
import { validate } from '@/shared/middlewares/validate';
import { type AssistDto, assist, assistSchema, status } from './ai.service';

/** /api/ai - ИИ-помощник для шаблонов поставщиков (только пользователи панели) */
export const aiRouter = Router();

// Включён ли помощник (задан AI_API_KEY) и какая модель - панель прячет чат, если выключен
aiRouter.get('/status', authenticate({ allow: ['user'] }), (_req, res) => {
  res.json(status());
});

// Шаблоны меняет администратор - и помощник для него же (запросы к API стоят денег)
aiRouter.post(
  '/template-assist',
  authenticate({ allow: ['user'], roles: ['ADMIN'] }),
  validate({ body: assistSchema }),
  async (req, res) => {
    const userId = req.auth?.type === 'user' ? req.auth.userId : 0;
    res.json(await assist(req.validated.body as AssistDto, userId));
  }
);
