import type { UserRole } from '@/generated/prisma/enums';
import { prisma } from '@/lib/prisma';
import { hasScopes, type ApiKeyScope } from '@/modules/api-keys/api-key.scopes';
import { verifyApiKey } from '@/modules/api-keys/api-keys.service';
import { verifyAccessToken } from '@/modules/auth/tokens';
import { HttpError } from '@/shared/errors/http-error';
import type { RequestHandler } from 'express';

type Options = {
  /** Кого пускаем: пользователей панели (JWT), API-ключи или обоих. По умолчанию - обоих. */
  allow?: Array<'user' | 'apiKey'>;
  /** Для пользователей: какие роли допустимы. Не задано - любая роль. */
  roles?: UserRole[];
  /** Для API-ключей: обязательные права. */
  scopes?: ApiKeyScope[];
};

// Короткий кэш статуса и роли пользователя: бан и смена роли срабатывают быстро,
// без похода в БД на каждый запрос. Роль берём из БД, а не из JWT (токен мог выпуститься до понижения).
// TODO(review): при нескольких инстансах сервиса вынести кэш в Redis (сейчас - память процесса)
const userCache = new Map<number, { banned: boolean; role: UserRole | null; at: number }>();

async function userState(userId: number) {
  const hit = userCache.get(userId);
  if (hit && Date.now() - hit.at < 15_000) return hit;
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { isBanned: true, role: true } });
  const state = { banned: !u || u.isBanned, role: u?.role ?? null, at: Date.now() };
  userCache.set(userId, state);
  return state;
}

function extractApiKey(req: Parameters<RequestHandler>[0]): string | undefined {
  const header = req.get('x-api-key');
  if (header) return header.trim();
  const auth = req.get('authorization');
  if (auth?.startsWith('ApiKey ')) return auth.slice(7).trim();
  return undefined;
}

export const authenticate =
  (options: Options = {}): RequestHandler =>
  async (req, _res, next) => {
    const allow = options.allow ?? ['user', 'apiKey'];
    const authHeader = req.get('authorization');
    const apiKey = extractApiKey(req);

    try {
      if (apiKey) {
        if (!allow.includes('apiKey')) throw HttpError.forbidden('API keys are not allowed here');
        const ctx = await verifyApiKey(apiKey, req.ip ?? '');
        if (options.scopes?.length && !hasScopes(ctx.scopes, options.scopes)) {
          throw HttpError.forbidden(`API key lacks scope: ${options.scopes.join(', ')}`);
        }
        req.auth = ctx;
        return next();
      }

      if (authHeader?.startsWith('Bearer ')) {
        if (!allow.includes('user')) throw HttpError.forbidden('Use an API key for this endpoint');
        const payload = verifyAccessToken(authHeader.slice(7).trim());
        const state = await userState(payload.userId);
        if (state.banned || !state.role) throw HttpError.forbidden('User is banned');
        if (options.roles?.length && !options.roles.includes(state.role)) {
          throw HttpError.forbidden('Insufficient role');
        }
        req.auth = { type: 'user', ...payload, role: state.role };
        return next();
      }

      throw HttpError.unauthorized('Authentication required');
    } catch (err) {
      next(err);
    }
  };

/** Не требует аутентификации, но если токен передан и валиден - заполняет req.auth */
export const optionalUser: RequestHandler = async (req, _res, next) => {
  const header = req.get('authorization');
  if (header?.startsWith('Bearer ')) {
    try {
      const payload = verifyAccessToken(header.slice(7).trim());
      const state = await userState(payload.userId);
      if (!state.banned && state.role) req.auth = { type: 'user', ...payload, role: state.role };
    } catch {
      /* игнорируем - эндпоинт сам решит */
    }
  }
  next();
};

export function invalidateUserCache(userId: number) {
  userCache.delete(userId);
}
