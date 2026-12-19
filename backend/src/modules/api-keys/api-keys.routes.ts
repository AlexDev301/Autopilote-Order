import { authenticate } from '@/shared/middlewares/authenticate';
import { validate } from '@/shared/middlewares/validate';
import { itemIdParamsSchema } from '@/shared/schemas/search.schemas';
import { Router } from 'express';
import * as c from './api-keys.controller';
import { createApiKeySchema, listApiKeysQuerySchema, updateApiKeySchema } from './api-keys.schema';

export const apiKeysRouter = Router();

// Проверка своего ключа - доступна по самому ключу
apiKeysRouter.get('/whoami', authenticate({ allow: ['apiKey'] }), c.whoami);

// Управление ключами - только администраторы панели (JWT)
const admin = authenticate({ allow: ['user'], roles: ['ADMIN'] });

apiKeysRouter.get('/scopes', admin, c.scopes);
apiKeysRouter.get('/', admin, validate({ query: listApiKeysQuerySchema }), c.list);
apiKeysRouter.get('/:id', admin, validate({ params: itemIdParamsSchema }), c.getById);
apiKeysRouter.post('/', admin, validate({ body: createApiKeySchema }), c.create);
apiKeysRouter.patch('/:id', admin, validate({ params: itemIdParamsSchema, body: updateApiKeySchema }), c.update);
apiKeysRouter.post('/:id/regenerate', admin, validate({ params: itemIdParamsSchema }), c.regenerate);
apiKeysRouter.delete('/:id', admin, validate({ params: itemIdParamsSchema }), c.revoke);
