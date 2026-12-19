import { modals } from '@mantine/modals';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { broadcastAuthEvent, onAuthEvent, refreshSession, setSessionExpiredHandler } from '@/api/http';
import { authApi } from '@/api/services';
import { tokenStore } from '@/api/token-store';
import type { AuthSession, User, UserRole } from '@/api/types';
import { getHttpStatus } from '@/lib/errors';
import { notify } from '@/lib/notify';

import { AuthContext, type AuthContextValue, type AuthStatus, type LoginResult } from './auth-context';

/**
 * Восстановить сессию при загрузке страницы.
 * 4xx (нет cookie, сессия отозвана) - сразу «гость». Сбой сети, 5xx или 429 - не повод выкидывать
 * пользователя на страницу входа: повторяем с паузой (1 → 2 → 4 с).
 */
async function restoreSession(): Promise<AuthSession> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await refreshSession();
    } catch (e) {
      const status = getHttpStatus(e);
      const transient = status === undefined || status >= 500 || status === 429;
      if (!transient || attempt >= 3) throw e;
      await new Promise(r => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
}

interface State {
  status: AuthStatus;
  user: User | null;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<State>({ status: 'loading', user: null });
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const applySession = useCallback((session: AuthSession) => {
    tokenStore.set(session.accessToken);
    setState({ status: 'authenticated', user: session.user });
  }, []);

  /** Локальный выход: токен, кэш запросов (там чужие для следующего пользователя данные), состояние */
  const dropSession = useCallback(() => {
    // Открытые модалки относятся к прошлой сессии - закрываем (иначе висят поверх страницы входа)
    modals.closeAll();
    tokenStore.set(null);
    queryClient.clear();
    setState({ status: 'guest', user: null });
  }, [queryClient]);

  // Восстановление сессии при загрузке: access-токена в памяти нет, пробуем refresh-cookie
  useEffect(() => {
    let cancelled = false;
    restoreSession()
      .then(session => {
        if (!cancelled) setState({ status: 'authenticated', user: session.user });
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'guest', user: null });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Refresh отклонён посреди работы (сессия отозвана, истекла) - на страницу входа
  useEffect(() => {
    setSessionExpiredHandler(() => {
      dropSession();
      notify.info('Сессия завершена, войдите снова');
    });
    return () => setSessionExpiredHandler(null);
  }, [dropSession]);

  // Синхронизация вкладок: вышли в одной - выходим во всех; вошли - подхватываем сессию
  useEffect(
    () =>
      onAuthEvent(event => {
        if (event.type === 'logout') dropSession();
        // Другая вкладка обновила токен того же пользователя - используем его (свой мог устареть)
        if (event.type === 'token' && stateRef.current.user?.id === event.userId) tokenStore.set(event.accessToken);
        // Уже вошли в этой вкладке - лишний refresh не нужен
        if (event.type === 'login' && !tokenStore.get()) {
          refreshSession()
            .then(applySession)
            .catch(() => undefined);
        }
      }),
    [applySession, dropSession]
  );

  const login = useCallback(
    async (loginValue: string, password: string): Promise<LoginResult> => {
      const res = await authApi.login(loginValue, password);
      if ('twoFactorRequired' in res) return { kind: 'two-factor', challengeToken: res.challengeToken };
      applySession(res);
      broadcastAuthEvent({ type: 'login' });
      return { kind: 'done' };
    },
    [applySession]
  );

  const verifyTwoFactor = useCallback(
    async (challengeToken: string, code: string) => {
      applySession(await authApi.verifyTwoFactor(challengeToken, code));
      broadcastAuthEvent({ type: 'login' });
    },
    [applySession]
  );

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } finally {
      // Даже если сервер недоступен - локально выходим всё равно
      dropSession();
      broadcastAuthEvent({ type: 'logout' });
    }
  }, [dropSession]);

  const reloadUser = useCallback(async () => {
    const user = await authApi.me();
    setState(s => ({ ...s, user }));
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      ...state,
      login,
      verifyTwoFactor,
      logout,
      reloadUser,
      dropSession: () => {
        dropSession();
        broadcastAuthEvent({ type: 'logout' });
      },
      hasRole: (...roles: UserRole[]) => !!state.user && roles.includes(state.user.role)
    }),
    [state, login, verifyTwoFactor, logout, reloadUser, dropSession]
  );

  return <AuthContext value={value}>{children}</AuthContext>;
}
