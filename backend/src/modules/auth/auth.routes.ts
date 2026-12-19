import { authenticate, optionalUser } from '@/shared/middlewares/authenticate';
import { validate } from '@/shared/middlewares/validate';
import { env } from '@/config/env';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import * as c from './auth.controller';
import {
  changePasswordSchema,
  loginSchema,
  refreshSchema,
  registerSchema,
  twoFactorDisableSchema,
  twoFactorEnableSchema,
  twoFactorVerifySchema
} from './auth.schema';

export const authRouter = Router();

// Ограничение частоты на вход/2FA/refresh/регистрацию: AUTH_RATE_LIMIT_PER_MIN на IP в минуту
const authLimiter = rateLimit({
  windowMs: 60_000,
  limit: env.AUTH_RATE_LIMIT_PER_MIN,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Слишком много запросов, попробуйте через минуту' }
});
const user = authenticate({ allow: ['user'] });

// Первый пользователь - свободно (станет ADMIN), дальше - только ADMIN
authRouter.post('/register', authLimiter, optionalUser, validate({ body: registerSchema }), c.register);
authRouter.post('/login', authLimiter, validate({ body: loginSchema }), c.login);
authRouter.post('/2fa/verify', authLimiter, validate({ body: twoFactorVerifySchema }), c.verifyTwoFactor);
authRouter.post('/refresh', authLimiter, validate({ body: refreshSchema }), c.refresh);
authRouter.post('/logout', validate({ body: refreshSchema }), c.logout);

authRouter.post('/logout-all', user, c.logoutAll);
authRouter.get('/me', user, c.me);
authRouter.get('/sessions', user, c.sessions);
authRouter.post('/change-password', user, validate({ body: changePasswordSchema }), c.changePassword);

authRouter.post('/2fa/setup', user, c.setupTwoFactor);
authRouter.post('/2fa/enable', user, validate({ body: twoFactorEnableSchema }), c.enableTwoFactor);
authRouter.post('/2fa/disable', user, validate({ body: twoFactorDisableSchema }), c.disableTwoFactor);
