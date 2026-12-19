import { authenticate } from '@/shared/middlewares/authenticate';
import { validate } from '@/shared/middlewares/validate';
import { itemIdParamsSchema, type ItemIdParams } from '@/shared/schemas/search.schemas';
import type { UserAuth } from '@/shared/types/express';
import { Router } from 'express';
import { listUsersQuerySchema, updateUserSchema, type ListUsersQuery, type UpdateUserDto } from './users.schema';
import * as usersService from './users.service';

export const usersRouter = Router();
usersRouter.use(authenticate({ allow: ['user'], roles: ['ADMIN'] }));

usersRouter.get('/', validate({ query: listUsersQuerySchema }), async (req, res) => {
  res.json(await usersService.list(req.validated.query as ListUsersQuery));
});

usersRouter.patch(
  '/:id',
  validate({ params: itemIdParamsSchema, body: updateUserSchema }),
  async (req, res) => {
    const { id } = req.validated.params as ItemIdParams;
    res.json(
      await usersService.update((req.auth as UserAuth).userId, id, req.validated.body as UpdateUserDto)
    );
  }
);
