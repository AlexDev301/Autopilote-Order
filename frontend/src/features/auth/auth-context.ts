import { createContext, useContext } from 'react';

import type { User, UserRole } from '@/api/types';

export type AuthStatus = 'loading' | 'authenticated' | 'guest';

/** Результат первого шага входа: либо вошли, либо нужен код 2FA */
export type LoginResult = { kind: 'done' } | { kind: 'two-factor'; challengeToken: string };

export interface AuthContextValue {
  status: AuthStatus;
  user: User | null;
  login(login: string, password: string): Promise<LoginResult>;
  verifyTwoFactor(challengeToken: string, code: string): Promise<void>;
  logout(): Promise<void>;
  /** Перечитать профиль (после включения 2FA и т. п.) */
  reloadUser(): Promise<void>;
  /** Сбросить сессию локально (сервер её уже завершил: смена пароля, выход везде) */
  dropSession(): void;
  hasRole(...roles: UserRole[]): boolean;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth() вызван вне <AuthProvider>');
  return ctx;
}

/** Текущий пользователь на защищённых страницах (гарантированно не null) */
export function useCurrentUser(): User {
  const { user } = useAuth();
  if (!user) throw new Error('useCurrentUser() вызван на странице без авторизации');
  return user;
}
