import { env } from '@/config/env';
import { HttpError } from '@/shared/errors/http-error';
import type { UserAuth } from '@/shared/types/express';
import type { CookieOptions, Request, RequestHandler, Response } from 'express';
import type { ChangePasswordDto, LoginDto, RegisterDto } from './auth.schema';
import * as authService from './auth.service';
import { REFRESH_RACE_MESSAGE } from './auth.service';

export const REFRESH_COOKIE = 'ao_rt';

const cookieOptions = (expires?: Date): CookieOptions => ({
  httpOnly: true,
  secure: env.COOKIE_SECURE,
  sameSite: env.COOKIE_SECURE ? 'none' : 'lax',
  path: '/api/auth',
  ...(expires && { expires })
});

const client = (req: Request) => ({ ip: req.ip ?? '', userAgent: req.get('user-agent') });
const currentUser = (req: Request) => req.auth as UserAuth;

function sendSession(res: Response, session: Awaited<ReturnType<typeof authService.refresh>>) {
  res.cookie(REFRESH_COOKIE, session.refreshToken, cookieOptions(session.refreshExpiresAt));
  res.json({
    accessToken: session.accessToken,
    tokenType: 'Bearer',
    expiresIn: env.JWT_ACCESS_TTL,
    user: session.user
  });
}

function readRefreshToken(req: Request): string | undefined {
  return (req.cookies?.[REFRESH_COOKIE] as string | undefined) ??
    (req.validated.body as { refreshToken?: string } | undefined)?.refreshToken;
}

export const register: RequestHandler = async (req, res) => {
  const user = await authService.register(
    req.validated.body as RegisterDto,
    req.auth?.type === 'user' ? req.auth : undefined,
    req.get('x-bootstrap-token') ?? undefined
  );
  res.status(201).json(user);
};

export const login: RequestHandler = async (req, res) => {
  const result = await authService.login(req.validated.body as LoginDto, client(req));
  if (result.twoFactorRequired) {
    res.json({ twoFactorRequired: true, challengeToken: result.challengeToken });
    return;
  }
  sendSession(res, result);
};

export const verifyTwoFactor: RequestHandler = async (req, res) => {
  const { challengeToken, code } = req.validated.body as { challengeToken: string; code: string };
  sendSession(res, await authService.verifyTwoFactorLogin(challengeToken, code, client(req)));
};

export const refresh: RequestHandler = async (req, res) => {
  const token = readRefreshToken(req);
  if (!token) throw HttpError.unauthorized('Refresh token missing');
  try {
    sendSession(res, await authService.refresh(token, client(req)));
  } catch (err) {
    // «Уже использован» - параллельный запрос этой же cookie только что получил новую: не стираем её,
    // иначе наш ответ придёт позже и удалит свежую cookie (выход во всех вкладках)
    const raced = err instanceof HttpError && err.message === REFRESH_RACE_MESSAGE;
    if (!raced) res.clearCookie(REFRESH_COOKIE, cookieOptions());
    throw err;
  }
};

export const logout: RequestHandler = async (req, res) => {
  await authService.logout(readRefreshToken(req));
  res.clearCookie(REFRESH_COOKIE, cookieOptions());
  res.status(204).end();
};

export const logoutAll: RequestHandler = async (req, res) => {
  await authService.logoutAll(currentUser(req).userId);
  res.clearCookie(REFRESH_COOKIE, cookieOptions());
  res.status(204).end();
};

export const me: RequestHandler = async (req, res) => {
  res.json(await authService.me(currentUser(req).userId));
};

export const sessions: RequestHandler = async (req, res) => {
  res.json(await authService.listSessions(currentUser(req).userId));
};

export const changePassword: RequestHandler = async (req, res) => {
  await authService.changePassword(currentUser(req).userId, req.validated.body as ChangePasswordDto);
  res.clearCookie(REFRESH_COOKIE, cookieOptions());
  res.status(204).end();
};

export const setupTwoFactor: RequestHandler = async (req, res) => {
  res.json(await authService.setupTwoFactor(currentUser(req).userId));
};

export const enableTwoFactor: RequestHandler = async (req, res) => {
  const { code } = req.validated.body as { code: string };
  await authService.enableTwoFactor(currentUser(req).userId, code);
  res.json({ twoFactorEnabled: true });
};

export const disableTwoFactor: RequestHandler = async (req, res) => {
  const { password, code } = req.validated.body as { password: string; code: string };
  await authService.disableTwoFactor(currentUser(req).userId, password, code);
  res.json({ twoFactorEnabled: false });
};
