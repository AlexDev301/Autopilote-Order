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
  const r = await request('/runners', admin, { name: 'Test server', password });
  expect(r.status).toBe(201);
  return r.data as { key: string; id: number };
}
const login = (key: string, code?: string) => request('/runners/login', key, { password, code });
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
    expect((await request('/runners/login', a.key, { password: password + 'x' })).status).toBe(200);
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
    expect((await login(a.key)).status).toBe(401);
    expect((await login(a.key, code)).status).toBe(401);
    const one = hotp(secret, step + 1);
    const attempts = await Promise.all([login(a.key, one), login(a.key, one)]);
    expect(attempts.map(x => x.status).sort()).toEqual([200, 401]);
    const list = (await request('/runners', admin)).data;
    const state = await prisma.appSetting.findUniqueOrThrow({ where: { key: 'runner.auth.v1.' + a.id } });
    for (const value of [secret, password, token, a.key]) {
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
});
