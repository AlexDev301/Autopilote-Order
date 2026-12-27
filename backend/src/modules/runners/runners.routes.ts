import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { encrypt, decrypt, randomToken, sha256, blindIndex, safeEqual } from '@/lib/crypto';
import { hashPassword, verifyHash } from '@/lib/hash';
import { prisma } from '@/lib/prisma';
import { generateSecret, otpauthUrl, verifyTotp } from '@/lib/totp';
import * as keys from '@/modules/api-keys/api-keys.service';
import { authenticate } from '@/shared/middlewares/authenticate';
import { HttpError } from '@/shared/errors/http-error';
import { itemIdParamsSchema } from '@/shared/schemas/search.schemas';
import type { ApiKeyAuth, UserAuth } from '@/shared/types/express';

const prefix = 'runner.auth.v1.';
const sessionSeconds = 8 * 3600;
const username = z
  .string()
  .trim()
  .min(3)
  .max(64)
  .regex(/^[a-zA-Z0-9._@-]+$/);
const challengeSeconds = 180;
const lockMs = 5 * 60_000;
const password = z
  .string()
  .min(12)
  .max(72)
  .refine(s => Buffer.byteLength(s) <= 72 && s.trim().length >= 12);
const otp = z.string().regex(/^\d{6}$/);
const stateSchema = z.object({
  username: username.optional(),
  challenges: z
    .array(z.object({ hash: z.string(), expires: z.number(), prefix: z.string(), tries: z.number() }))
    .default([]),
  failures: z.array(z.number()).default([]),
  lockedUntil: z.number().default(0),
  passwordHash: z.string(),
  secret: z.string().nullable(),
  counter: z.number().nullable(),
  pending: z.object({ secret: z.string(), session: z.string(), expires: z.number() }).nullable(),
  sessions: z.array(z.object({ hash: z.string(), expires: z.number(), prefix: z.string() })),
  lastLogin: z.string().nullable()
});
type State = z.infer<typeof stateSchema>;
// У ранее подключённых серверов нет поля username. Стабильный логин виден администратору
// без миграции и не меняется при смене пароля или перевыпуске ключа.
const loginName = (state: State, id: number) =>
  state.username ?? 'runner-' + blindIndex('runner-login:v1:' + id)!.slice(0, 12);
const actor = (req: Request) => (req.auth as UserAuth).userId;
const machine = (req: Request) => req.auth as ApiKeyAuth;
const admin = authenticate({ allow: ['user'], roles: ['ADMIN'] });
const keyAuth = authenticate({ allow: ['apiKey'], scopes: ['orders:read', 'orders:write'] });
const limiter = rateLimit({
  windowMs: 60_000,
  limit: 10,
  skipSuccessfulRequests: true,
  keyGenerator: req => String(machine(req).apiKeyId),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Слишком много попыток. Подождите минуту' }
});
const denied = () => HttpError.forbidden('Исполнитель не подключён или доступ отозван');
const invalid = () => HttpError.unauthorized('Проверьте данные для входа');
const sessionHash = (req: Request) => sha256(req.get('X-Runner-Session') ?? '');
const requireSession = (state: State, key: ApiKeyAuth, hash: string) => {
  const session = state.sessions.find(s => s.hash === hash && s.prefix === key.prefix && s.expires > Date.now());
  if (!session) throw HttpError.unauthorized('Войдите в панель заново');
  return session;
};

async function readState(id: number) {
  const row = await prisma.appSetting.findUnique({ where: { key: prefix + id } });
  if (!row) throw denied();
  return stateSchema.parse(row.value);
}

// Одна блокировка на исполнителя. Счётчик TOTP и новый сеанс фиксируются вместе.
async function change<T>(id: number, fn: (state: State) => T, updatedById?: number, caller?: ApiKeyAuth) {
  return prisma.$transaction(async tx => {
    if (updatedById) {
      const active = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM api_keys
        WHERE id = ${id} AND revoked_at IS NULL FOR SHARE`;
      if (!active.length) throw HttpError.conflict('Ключ уже отозван');
    }
    if (caller) {
      const active = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM api_keys
        WHERE id = ${id} AND prefix = ${caller.prefix} AND is_active AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP) FOR SHARE`;
      if (!active.length) throw denied();
    }
    const [row] = await tx.$queryRaw<{ value: unknown }[]>`SELECT value FROM app_settings
      WHERE key = ${prefix + id} FOR UPDATE`;
    if (!row) throw denied();
    const state = stateSchema.parse(row.value);
    const result = fn(state);
    await tx.appSetting.update({ where: { key: prefix + id }, data: { value: state, updatedById } });
    return result;
  });
}

function consume(state: State, secret: string, code: string) {
  const counter = verifyTotp(decrypt(secret), code);
  if (counter === null || counter <= (state.counter ?? -1)) throw invalid();
  state.counter = counter;
}

export const runnersRouter = Router();
const r = runnersRouter;
r.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

r.get('/', admin, async (_req, res) => {
  const rows = await prisma.appSetting.findMany({ where: { key: { startsWith: prefix } } });
  const states = new Map(rows.map(row => [Number(row.key.slice(prefix.length)), stateSchema.parse(row.value)]));
  const list = await keys.list({ includeRevoked: true });
  res.json(
    list
      .filter(k => states.has(k.id))
      .map(k => {
        const state = states.get(k.id)!;
        return {
          ...k,
          username: loginName(state, k.id),
          lockedUntil: state.lockedUntil > Date.now() ? new Date(state.lockedUntil).toISOString() : null,
          twoFactor: !!state.secret,
          lastLogin: state.lastLogin,
          sessions:
            !k.isActive || k.revokedAt || (k.expiresAt && k.expiresAt <= new Date())
              ? 0
              : state.sessions.filter(s => s.expires > Date.now() && s.prefix === k.prefix).length
        };
      })
  );
});

r.post('/', admin, async (req, res) => {
  const input = z.object({ name: z.string().trim().min(3).max(64), username, password }).parse(req.body);
  const passwordHash = await hashPassword(input.password);
  const created = await prisma.$transaction(async tx => {
    const key = await keys.create({ name: input.name, allowedIps: [] }, actor(req), tx);
    const state: State = {
      username: input.username,
      challenges: [],
      failures: [],
      lockedUntil: 0,
      passwordHash,
      secret: null,
      counter: null,
      pending: null,
      sessions: [],
      lastLogin: null
    };
    await tx.appSetting.create({ data: { key: prefix + key.id, value: state, updatedById: actor(req) } });
    return key;
  });
  res.status(201).json(created);
});

r.post('/:id/manage', admin, async (req, res) => {
  const { id } = itemIdParamsSchema.parse(req.params);
  const input = z
    .discriminatedUnion('action', [
      z.object({ action: z.literal('username'), username }),
      z.object({ action: z.literal('password'), password }),
      z.object({ action: z.enum(['pause', 'resume', 'revoke', 'logout', 'reset-2fa', 'unlock']) })
    ])
    .parse(req.body);
  await readState(id);
  const key = await keys.getById(id);
  if (key.revokedAt) throw HttpError.conflict('Ключ уже отозван');
  if (input.action === 'pause' || input.action === 'resume') {
    await keys.update(id, { isActive: input.action === 'resume' });
  } else if (input.action === 'revoke') {
    await keys.revoke(id);
  } else {
    const hash = input.action === 'password' ? await hashPassword(input.password) : null;
    await change(
      id,
      state => {
        if (input.action === 'username') state.username = input.username;
        if (input.action === 'unlock' || input.action === 'username' || input.action === 'password') {
          state.lockedUntil = 0;
          state.failures = [];
        }
        if (input.action === 'unlock') return;
        if (hash) state.passwordHash = hash;
        if (input.action === 'reset-2fa') {
          state.secret = null;
          state.counter = null;
        }
        state.pending = null;
        state.sessions = [];
        state.challenges = [];
      },
      actor(req)
    );
  }
  res.status(204).end();
});

r.get('/status', keyAuth, async (req, res) => {
  const key = machine(req);
  const state = await readState(key.apiKeyId);
  res.json({ id: key.apiKeyId, name: key.name, ok: true });
});

function ensureUnlocked(state: State) {
  if (state.lockedUntil > Date.now())
    throw HttpError.tooManyRequests('Вход временно заблокирован', {
      retryAfter: Math.ceil((state.lockedUntil - Date.now()) / 1000)
    });
}

// Возвращаем ошибку из транзакции, чтобы счётчик сохранился и при неудаче.
function failure(state: State, error = invalid()) {
  const now = Date.now();
  state.failures = state.failures.filter(t => t > now - lockMs);
  state.failures.push(now);
  if (state.failures.length >= 5) {
    state.challenges = [];
    state.failures = [];
    state.lockedUntil = now + lockMs;
    return HttpError.tooManyRequests('Вход временно заблокирован', { retryAfter: lockMs / 1000 });
  }
  return error;
}

function startSession(state: State, key: ApiKeyAuth) {
  const now = Date.now();
  const token = randomToken();
  state.failures = [];
  state.lockedUntil = 0;
  state.lastLogin = new Date(now).toISOString();
  state.sessions = state.sessions.filter(s => s.expires > now && s.prefix === key.prefix).slice(-4);
  state.sessions.push({ hash: sha256(token), prefix: key.prefix, expires: now + sessionSeconds * 1000 });
  return { loginVersion: 2, token, expiresIn: sessionSeconds };
}

r.post('/login', keyAuth, limiter, async (req, res) => {
  const key = machine(req);
  const input = z
    .object({ username: z.string().trim().min(1).max(64), password: z.string().min(1).max(72) })
    .strict()
    .safeParse(req.body);
  if (!input.success) throw invalid();
  const initial = await readState(key.apiKeyId);
  ensureUnlocked(initial);
  const { username: entered, password: pass } = input.data;
  // Всегда проверяем bcrypt, в том числе при неверном логине.
  const matches = await verifyHash(pass, initial.passwordHash);
  const result = await change(
    key.apiKeyId,
    state => {
      ensureUnlocked(state);
      if (
        state.passwordHash !== initial.passwordHash ||
        state.username !== initial.username ||
        state.secret !== initial.secret
      )
        throw invalid();
      if (
        !safeEqual(sha256(entered), sha256(loginName(state, key.apiKeyId))) ||
        !matches ||
        Buffer.byteLength(pass) > 72
      )
        return failure(state);
      if (!state.secret) return startSession(state, key);
      const challenge = randomToken();
      const now = Date.now();
      state.challenges = state.challenges.filter(c => c.expires > now && c.prefix === key.prefix).slice(-4);
      state.challenges.push({
        hash: sha256(challenge),
        expires: now + challengeSeconds * 1000,
        prefix: key.prefix,
        tries: 0
      });
      return { loginVersion: 2, requires2fa: true, challenge, expiresIn: challengeSeconds };
    },
    undefined,
    key
  );
  if (result instanceof HttpError) throw result;
  res.json(result);
});

r.post('/login/verify', keyAuth, limiter, async (req, res) => {
  const key = machine(req);
  const input = z
    .object({ challenge: z.string().regex(/^[a-zA-Z0-9_-]{43}$/), code: otp })
    .strict()
    .safeParse(req.body);
  if (!input.success) throw invalid();
  const hash = sha256(input.data.challenge);
  const result = await change(
    key.apiKeyId,
    state => {
      ensureUnlocked(state);
      const ticket = state.challenges.find(c => c.hash === hash && c.prefix === key.prefix && c.expires > Date.now());
      const expired = () => HttpError.conflict('Начните вход заново');
      if (!ticket || !state.secret) throw expired();
      const counter = verifyTotp(decrypt(state.secret), input.data.code);
      if (counter === null || counter <= (state.counter ?? -1)) {
        ticket.tries++;
        if (ticket.tries >= 3) {
          state.challenges = state.challenges.filter(c => c !== ticket);
          return failure(state, expired());
        }
        return failure(state);
      }
      state.challenges = state.challenges.filter(c => c !== ticket);
      state.counter = counter;
      return startSession(state, key);
    },
    undefined,
    key
  );
  if (result instanceof HttpError) throw result;
  res.json(result);
});

r.get('/session', keyAuth, async (req, res) => {
  const key = machine(req);
  const state = await readState(key.apiKeyId);
  const session = requireSession(state, key, sessionHash(req));
  res.json({ ok: true, id: key.apiKeyId, name: key.name, twoFactor: !!state.secret, expires: session.expires });
});

r.post('/logout', keyAuth, async (req, res) => {
  const hash = sessionHash(req);
  await change(machine(req).apiKeyId, state => {
    state.sessions = state.sessions.filter(s => s.hash !== hash);
    if (state.pending?.session === hash) state.pending = null;
  });
  res.status(204).end();
});

r.post('/2fa/:action', keyAuth, limiter, async (req, res) => {
  const key = machine(req);
  const hash = sessionHash(req);
  const action = z.enum(['setup', 'enable', 'disable']).parse(req.params.action);
  const initial = await readState(key.apiKeyId);
  requireSession(initial, key, hash);
  if (action !== 'enable') {
    const pass = z.string().min(1).max(72).parse(req.body?.password);
    if (Buffer.byteLength(pass) > 72 || !(await verifyHash(pass, initial.passwordHash))) throw invalid();
  }
  const result = await change(
    key.apiKeyId,
    state => {
      requireSession(state, key, hash);
      if (state.passwordHash !== initial.passwordHash) throw invalid();
      if (action === 'setup') {
        if (state.secret) throw HttpError.conflict('2FA уже включена');
        const secret = generateSecret();
        state.pending = { secret: encrypt(secret), session: hash, expires: Date.now() + 600_000 };
        return { secret, otpauthUrl: otpauthUrl(secret, key.name + ' #' + key.apiKeyId, 'Autopilote Order Runner') };
      }
      const code = otp.parse(req.body?.code);
      if (action === 'enable') {
        const pending = state.pending;
        if (state.secret || !pending || pending.expires <= Date.now() || pending.session !== hash) {
          throw HttpError.conflict('Начните настройку 2FA заново');
        }
        consume(state, pending.secret, code);
        state.secret = pending.secret;
      } else {
        if (!state.secret) throw HttpError.conflict('2FA уже выключена');
        consume(state, state.secret, code);
        state.secret = null;
        state.counter = null;
      }
      state.pending = null;
      state.sessions = [];
      state.challenges = [];
      return { twoFactor: !!state.secret };
    },
    undefined,
    key
  );
  res.json(result);
});
