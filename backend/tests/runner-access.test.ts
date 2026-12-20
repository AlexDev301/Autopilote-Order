import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { HAS_TEST_DB } from './setup';

const { prisma } = await import('@/lib/prisma');
const { signAccessToken } = await import('@/modules/auth/tokens');
const { createApp } = await import('@/app');
const { hotp } = await import('@/lib/totp');
const keys = await import('@/modules/api-keys/api-keys.service');
const username = 'example_user';
const password = 'runner-' + randomUUID();
let server: Server;
let url: string;
let admin: string, operator: string;
async function request(path: string, key: string, body?: object, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (key.startsWith('ao_')) headers['X-API-Key'] = key;
  else headers.Authorization = 'Bearer ' + key;
  if (token) headers['X-Runner-Session'] = token;
  const res = await fetch(url + path, {
    headers,
    method: body ? 'POST' : 'GET',
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: res.status === 204 ? null : await res.json() };
}
async function create() {
  const r = await request('/runners', admin, { name: 'Test server', username, password });
  expect(r.status).toBe(201);
  return r.data as { key: string; id: number };
}
const verify = (key: string, challenge: string, code: string) =>
  request('/runners/login/verify', key, { challenge, code });
async function login(key: string, code?: string) {
  const r = await request('/runners/login', key, { username, password });
  if (code && r.data.challenge) return verify(key, r.data.challenge, code);
  return r;
}
const manage = (id: number, action: string, pass?: string) =>
  request('/runners/' + id + '/manage', admin, { action, password: pass });

describe.skipIf(!HAS_TEST_DB)('Централизованный вход в исполнители', () => {
  beforeAll(async () => {
    const user = async (role: 'ADMIN' | 'OPERATOR') => {
      const id = randomUUID().slice(0, 12);
      return signAccessToken(
        await prisma.user.create({ data: { username: id, email: id + '@example.test', role, password: 'unused' } })
      );
    };
    admin = await user('ADMIN');
    operator = await user('OPERATOR');
    server = createApp().listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api';
  });
  afterAll(async () => {
    server?.close();
    await prisma.$disconnect();
  });

  it('только администратор может выдавать доступ, обычный ключ не открывает панель', async () => {
    expect((await request('/runners', operator, { name: 'test', password })).status).toBe(403);
    const old = await keys.create({ name: 'legacy', allowedIps: [] });
    expect((await request('/runners/status', old.key)).status).toBe(403);
    expect((await request('/api-keys/whoami', old.key)).status).toBe(200);
    expect((await manage(old.id, 'pause')).status).toBe(403);
  });
  it('отдельные сеансы, выход и смена пароля', async () => {
    const a = await create(),
      b = await create();
    const token = (await login(a.key)).data.token;
    expect((await request('/runners/session', b.key, undefined, token)).status).toBe(401);
    expect((await request('/runners/logout', a.key, {}, token)).status).toBe(204);
    expect((await request('/runners/session', a.key, undefined, token)).status).toBe(401);
    const next = (await login(a.key)).data.token;
    expect((await manage(a.id, 'password', password + 'x')).status).toBe(204);
    expect((await login(a.key)).status).toBe(401);
    expect((await request('/runners/session', a.key, undefined, next)).status).toBe(401);
    expect((await request('/runners/login', a.key, { username, password: password + 'x' })).status).toBe(200);
  });
  it('2FA, защита от повтора кода и скрытие секретов', async () => {
    const a = await create();
    const token = (await login(a.key)).data.token;
    const setup = await request('/runners/2fa/setup', a.key, { password }, token);
    expect(setup.status).toBe(200);
    const secret = setup.data.secret;
    const step = Math.floor(Date.now() / 30000);
    const code = hotp(secret, step);
    expect((await request('/runners/2fa/enable', a.key, { code }, token)).status).toBe(200);
    expect((await request('/runners/session', a.key, undefined, token)).status).toBe(401);
    const pending = await login(a.key);
    expect(pending.data).toMatchObject({ requires2fa: true, expiresIn: 180, loginVersion: 2 });
    expect(pending.data.token).toBeUndefined();
    expect((await request('/runners/session', a.key, undefined, pending.data.challenge)).status).toBe(401);
    expect((await verify(a.key, pending.data.challenge, code)).status).toBe(401);
    const one = hotp(secret, step + 1);
    const attempts = await Promise.all([login(a.key, one), login(a.key, one)]);
    expect(attempts.map(x => x.status).sort()).toEqual([200, 401]);
    const list = (await request('/runners', admin)).data;
    const state = await prisma.appSetting.findUniqueOrThrow({ where: { key: 'runner.auth.v1.' + a.id } });
    for (const value of [secret, password, token, a.key, pending.data.challenge]) {
      expect(JSON.stringify(list)).not.toContain(value);
      expect(JSON.stringify(state)).not.toContain(value);
    }
    expect(JSON.stringify((await request('/settings', operator)).data)).not.toContain('runner.auth');
    expect((await manage(a.id, 'reset-2fa')).status).toBe(204);
    expect((await login(a.key)).status).toBe(200);
  });
  it('выход из всех сеансов не отключает задания, пауза и отзыв отключают', async () => {
    const a = await create();
    const token = (await login(a.key)).data.token;
    expect((await manage(a.id, 'logout')).status).toBe(204);
    expect((await request('/runners/session', a.key, undefined, token)).status).toBe(401);
    expect((await request('/runners/status', a.key)).status).toBe(200);
    const fresh = (await login(a.key)).data.token;
    expect((await manage(a.id, 'pause')).status).toBe(204);
    expect((await request('/orders/claim', a.key, {})).status).toBe(401);
    expect((await manage(a.id, 'resume')).status).toBe(204);
    expect((await request('/runners/session', a.key, undefined, fresh)).status).toBe(401);
    expect((await login(a.key)).status).toBe(200);
    expect((await manage(a.id, 'revoke')).status).toBe(204);
    expect((await request('/orders/claim', a.key, {})).status).toBe(401);
    expect((await manage(a.id, 'resume')).status).toBe(409);
  });
  it('отзыв на другом экземпляре сервиса не ждёт истечения кэша', async () => {
    const a = await create();
    expect((await request('/runners/status', a.key)).status).toBe(200);
    await prisma.apiKey.update({ where: { id: a.id }, data: { isActive: false } });
    expect((await request('/runners/status', a.key)).status).toBe(401);
  });
  it('перевыпуск ключа закрывает старые сеансы, отзыв удаляет данные для входа', async () => {
    const a = await create();
    const token = (await login(a.key)).data.token;
    const fresh = await keys.regenerate(a.id);
    expect((await request('/runners/status', a.key)).status).toBe(401);
    expect((await request('/runners/session', fresh.key, undefined, token)).status).toBe(401);
    expect((await login(fresh.key)).status).toBe(200);
    await keys.revoke(a.id);
    const row = await prisma.appSetting.findUniqueOrThrow({ where: { key: 'runner.auth.v1.' + a.id } });
    expect(row.value).toMatchObject({ sessions: [], pending: null, secret: null, passwordHash: '' });
  });
  it('самостоятельное отключение требует пароль и новый код', async () => {
    const a = await create();
    const token = (await login(a.key)).data.token;
    const setup = await request('/runners/2fa/setup', a.key, { password }, token);
    const secret = setup.data.secret;
    const step = Math.floor(Date.now() / 30000);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
      const enable = await request('/runners/2fa/enable', a.key, { code: hotp(secret, step - 1) }, token);
      expect(enable.status).toBe(200);
      const next = (await login(a.key, hotp(secret, step))).data.token;
      const code = hotp(secret, step + 1);
      const disable = (pass: string) => request('/runners/2fa/disable', a.key, { password: pass, code }, next);
      expect((await disable(password + 'x')).status).toBe(401);
      expect((await disable(password)).status).toBe(200);
      expect((await request('/runners/session', a.key, undefined, next)).status).toBe(401);
      expect((await login(a.key)).status).toBe(200);
    } finally {
      clock.mockRestore();
    }
  });

  it('логин обязателен, смена закрывает сеансы, ошибки не раскрывают логин', async () => {
    const a = await create();
    const session = (await login(a.key)).data.token;
    const missing = await request('/runners/login', a.key, { password });
    expect(missing.status).toBe(401);
    const wrongUser = await request('/runners/login', a.key, { username: 'unknown', password });
    const wrongPassword = await request('/runners/login', a.key, { username, password: password + 'x' });
    expect(wrongUser.status).toBe(401);
    expect(wrongUser).toEqual(wrongPassword);
    const edit = '/runners/' + a.id + '/manage';
    expect((await request(edit, operator, { action: 'username', username: 'new-login' })).status).toBe(403);
    expect((await request(edit, admin, { action: 'username', username: 'new-login' })).status).toBe(204);
    expect((await request('/runners/session', a.key, undefined, session)).status).toBe(401);
    expect((await login(a.key)).status).toBe(401);
    expect((await request('/runners/login', a.key, { username: 'new-login', password })).data.token).toBeTruthy();
  });
  it('ранее созданный сервер получает стабильный логин без изменения его пароля', async () => {
    const a = await create();
    await prisma.$executeRaw`UPDATE app_settings SET value=value-'username'-'challenges'-'lockedUntil'-'failures'
      WHERE key=${'runner.auth.v1.' + a.id}`;
    const list = async () => (await request('/runners', admin)).data.find((x: { id: number }) => x.id === a.id);
    const legacy = (await list()).username;
    expect(legacy).toMatch(/^runner-[0-9a-f]{12}$/);
    expect((await request('/runners/login', a.key, { username: legacy, password })).data.token).toBeTruthy();
    expect((await list()).username).toBe(legacy);
    expect(JSON.stringify((await request('/runners/status', a.key)).data)).not.toContain(legacy);
  });
  it('пять ошибок блокируют вход, остальные серверы и получение заданий не затронуты', async () => {
    const a = await create(),
      b = await create();
    for (let i = 0; i < 5; i++) {
      const r = await request('/runners/login', a.key, { username: 'other' + i, password });
      expect(r.status).toBe(i === 4 ? 429 : 401);
    }
    expect((await login(a.key)).status).toBe(429);
    expect((await login(b.key)).status).toBe(200);
    expect((await request('/runners/status', a.key)).status).toBe(200);
    expect((await manage(a.id, 'unlock')).status).toBe(204);
    expect((await login(a.key)).status).toBe(200);
  });
  it('подтверждение привязано к серверу, ограничено по времени и одноразовое', async () => {
    const a = await create(),
      b = await create();
    const token = (await login(a.key)).data.token;
    const secret = (await request('/runners/2fa/setup', a.key, { password }, token)).data.secret;
    const now = Date.now();
    const step = Math.floor(now / 30000);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      expect((await request('/runners/2fa/enable', a.key, { code: hotp(secret, step - 1) }, token)).status).toBe(200);
      const challenge = (await login(a.key)).data.challenge;
      expect((await verify(b.key, challenge, hotp(secret, step))).status).toBe(409);
      expect((await verify(a.key, challenge, hotp(secret, step))).data.token).toBeTruthy();
      expect((await verify(a.key, challenge, hotp(secret, step + 1))).status).toBe(409);
      const second = (await login(a.key)).data.challenge;
      await manage(a.id, 'pause');
      await manage(a.id, 'resume');
      expect((await verify(a.key, second, hotp(secret, step + 1))).status).toBe(409);
      const third = (await login(a.key)).data.challenge;
      clock.mockReturnValue(now + 181000);
      expect((await verify(a.key, third, hotp(secret, step + 6))).status).toBe(409);
    } finally {
      clock.mockRestore();
    }
  });
});
