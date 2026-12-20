import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { encrypt, decrypt, randomToken, sha256 } from '@/lib/crypto';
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
const password = z
  .string()
  .min(12)
  .max(72)
  .refine(s => Buffer.byteLength(s) <= 72 && s.trim().length >= 12);
const otp = z.string().regex(/^\d{6}$/);
const stateSchema = z.object({
  passwordHash: z.string(),
  secret: z.string().nullable(),
  counter: z.number().nullable(),
  pending: z.object({ secret: z.string(), session: z.string(), expires: z.number() }).nullable(),
  sessions: z.array(z.object({ hash: z.string(), expires: z.number(), prefix: z.string() })),
  lastLogin: z.string().nullable()
});
type State = z.infer<typeof stateSchema>;
const actor = (req: Request) => (req.auth as UserAuth).userId;
const machine = (req: Request) => req.auth as ApiKeyAuth;
const admin = authenticate({ allow: ['user'], roles: ['ADMIN'] });
const keyAuth = authenticate({ allow: ['apiKey'], scopes: ['orders:read', 'orders:write'] });
const limiter = rateLimit({
  windowMs: 60_000,
  limit: 10,
  keyGenerator: req => String(machine(req).apiKeyId),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Слишком много попыток. Подождите минуту' }
});
const denied = () => HttpError.forbidden('Исполнитель не подключён или доступ отозван');
const invalid = () => HttpError.unauthorized('Проверьте пароль и одноразовый код');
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
  const input = z.object({ name: z.string().trim().min(3).max(64), password }).parse(req.body);
  const passwordHash = await hashPassword(input.password);
  const created = await prisma.$transaction(async tx => {
    const key = await keys.create({ name: input.name, allowedIps: [] }, actor(req), tx);
    const state: State = { passwordHash, secret: null, counter: null, pending: null, sessions: [], lastLogin: null };
    await tx.appSetting.create({ data: { key: prefix + key.id, value: state, updatedById: actor(req) } });
    return key;
  });
  res.status(201).json(created);
});

r.post('/:id/manage', admin, async (req, res) => {
  const { id } = itemIdParamsSchema.parse(req.params);
  const input = z
    .discriminatedUnion('action', [
      z.object({ action: z.literal('password'), password }),
      z.object({ action: z.enum(['pause', 'resume', 'revoke', 'logout', 'reset-2fa']) })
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
        if (hash) state.passwordHash = hash;
        if (input.action === 'reset-2fa') {
          state.secret = null;
          state.counter = null;
        }
        state.pending = null;
        state.sessions = [];
      },
      actor(req)
    );
  }
  res.status(204).end();
});

r.get('/status', keyAuth, async (req, res) => {
  const key = machine(req);
  const state = await readState(key.apiKeyId);
  res.json({ id: key.apiKeyId, name: key.name, twoFactor: !!state.secret, ok: true });
});

r.post('/login', keyAuth, limiter, async (req, res) => {
  const key = machine(req);
  const input = z.object({ password: z.string().min(1).max(72), code: otp.optional() }).parse(req.body);
  const initial = await readState(key.apiKeyId);
  if (Buffer.byteLength(input.password) > 72 || !(await verifyHash(input.password, initial.passwordHash)))
    throw invalid();
  const token = randomToken();
  await change(
    key.apiKeyId,
    state => {
      if (state.passwordHash !== initial.passwordHash) throw invalid();
      if (state.secret) consume(state, state.secret, input.code ?? '');
      const now = Date.now();
      state.lastLogin = new Date(now).toISOString();
      state.sessions = state.sessions.filter(s => s.expires > now && s.prefix === key.prefix).slice(-4);
      state.sessions.push({ hash: sha256(token), prefix: key.prefix, expires: now + sessionSeconds * 1000 });
    },
    undefined,
    key
  );
  res.json({ token, expiresIn: sessionSeconds });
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
        return { secret, otpauthUrl: otpauthUrl(secret, key.name + ' #' + key.apiKeyId, 'AutoOrder Runner') };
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
      return { twoFactor: !!state.secret };
    },
    undefined,
    key
  );
  res.json(result);
});
