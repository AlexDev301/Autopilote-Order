import axios, { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';

import { tokenStore } from './token-store';
import type { AuthSession } from './types';

/** Базовый адрес API: по умолчанию тот же origin (/api), см. .env.example */
export const API_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? '/api';

/**
 * Основной клиент. withCredentials нужен, чтобы браузер отправлял httpOnly-cookie
 * с refresh-токеном (cookie ограничена путём /api/auth, на остальные запросы она не уходит).
 */
export const http = axios.create({
  baseURL: API_URL,
  withCredentials: true,
  timeout: 30_000,
  headers: { Accept: 'application/json' }
});

/**
 * Отдельный «голый» клиент для /auth/refresh: без интерцепторов,
 * иначе 401 от refresh снова запустил бы refresh - бесконечный цикл.
 */
const bare = axios.create({ baseURL: API_URL, withCredentials: true, timeout: 15_000 });

// ── События авторизации между вкладками ────────────────────────────────────
type AuthEvent =
  | { type: 'logout' }
  | { type: 'login' }
  /** Вкладка обновила токен: остальные берут его себе и не обновляются сами (меньше гонок за cookie) */
  | { type: 'token'; accessToken: string; userId: number };
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('ao-auth') : null;
const authEventListeners = new Set<(e: AuthEvent) => void>();

channel?.addEventListener('message', (msg: MessageEvent<AuthEvent>) => {
  authEventListeners.forEach(l => l(msg.data));
});

/** Сообщить остальным вкладкам (выход в одной - выход во всех) */
export function broadcastAuthEvent(event: AuthEvent): void {
  channel?.postMessage(event);
}
export function onAuthEvent(listener: (e: AuthEvent) => void): () => void {
  authEventListeners.add(listener);
  return () => authEventListeners.delete(listener);
}

/** Вызывается, когда сессию восстановить нельзя (refresh отклонён) */
let onSessionExpired: (() => void) | null = null;
export function setSessionExpiredHandler(handler: (() => void) | null): void {
  onSessionExpired = handler;
}

// ── Обновление токена ──────────────────────────────────────────────────────
let refreshPromise: Promise<AuthSession> | null = null;

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

async function doRefresh(): Promise<AuthSession> {
  let data: AuthSession;
  try {
    ({ data } = await bare.post<AuthSession>('/auth/refresh'));
  } catch (e) {
    // 401 бывает, когда другая вкладка (или окно) в этот момент получила новую cookie:
    // одна повторная попытка через полсекунды уже уйдёт со свежей cookie
    if (!(e instanceof AxiosError) || e.response?.status !== 401) throw e;
    await wait(500);
    ({ data } = await bare.post<AuthSession>('/auth/refresh'));
  }
  tokenStore.set(data.accessToken);
  broadcastAuthEvent({ type: 'token', accessToken: data.accessToken, userId: data.user.id });
  return data;
}

/**
 * Обновить access-токен по refresh-cookie.
 *
 * 1. Single-flight: десять параллельных запросов получили 401 - refresh уходит один раз,
 *    остальные ждут тот же промис.
 * 2. Web Locks: refresh-токен ротируется (старый становится недействительным), а cookie общая
 *    для всех вкладок. Если две вкладки обновятся одновременно со старой cookie, сервер увидит
 *    повторное использование и отзовёт всю цепочку сессий. Блокировка выстраивает вкладки в очередь.
 */
export function refreshSession(): Promise<AuthSession> {
  refreshPromise ??= (
    typeof navigator !== 'undefined' && 'locks' in navigator
      ? navigator.locks.request('ao-refresh', doRefresh)
      : doRefresh()
  ).finally(() => {
    refreshPromise = null;
  });
  return refreshPromise;
}

// ── Интерцепторы ───────────────────────────────────────────────────────────
http.interceptors.request.use(config => {
  const token = tokenStore.get();
  if (token) {
    config.headers = AxiosHeaders.from(config.headers);
    config.headers.set('Authorization', `Bearer ${token}`);
  }
  return config;
});

type RetriableConfig = InternalAxiosRequestConfig & { _retried?: boolean };

/** Эти запросы сами отвечают 401 по смыслу (неверный пароль/код) - их не повторяем */
const NO_REFRESH_URLS = ['/auth/login', '/auth/2fa/verify', '/auth/refresh', '/auth/logout'];

http.interceptors.response.use(undefined, async (error: unknown) => {
  if (!(error instanceof AxiosError) || !error.config) throw error;
  const config = error.config as RetriableConfig;
  const isAuthUrl = NO_REFRESH_URLS.some(u => config.url?.startsWith(u));

  if (error.response?.status !== 401 || config._retried || isAuthUrl) throw error;

  config._retried = true;
  try {
    await refreshSession();
  } catch {
    tokenStore.set(null);
    onSessionExpired?.();
    throw error;
  }
  // Повторяем исходный запрос уже с новым токеном (его подставит request-интерцептор)
  return http(config);
});
