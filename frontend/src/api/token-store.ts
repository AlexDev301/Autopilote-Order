/**
 * Хранилище access-токена - только в памяти.
 *
 * Почему не localStorage: любой XSS прочитает localStorage и унесёт токен.
 * Переменная в модуле JS-коду страницы тоже доступна, но живёт только до перезагрузки,
 * а долгоживущий refresh-токен лежит в httpOnly-cookie, до которой JS не дотянется вовсе.
 * После перезагрузки страницы новый access-токен берём через POST /auth/refresh.
 */
type Listener = (token: string | null) => void;

let accessToken: string | null = null;
const listeners = new Set<Listener>();

export const tokenStore = {
  get(): string | null {
    return accessToken;
  },
  set(token: string | null): void {
    if (token === accessToken) return;
    accessToken = token;
    listeners.forEach(l => l(token));
  },
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
};
