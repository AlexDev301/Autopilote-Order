import { env } from '@/config/env';
import type { UserRole } from '@/generated/prisma/enums';
import { HttpError } from '@/shared/errors/http-error';
import jwt from 'jsonwebtoken';

type AccessPayload = { sub: string; username: string; role: UserRole; typ: 'access' };
type ChallengePayload = { sub: string; typ: '2fa' };

export function signAccessToken(user: { id: number; username: string; role: UserRole }) {
  const payload: AccessPayload = {
    sub: String(user.id),
    username: user.username,
    role: user.role,
    typ: 'access'
  };
  return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    expiresIn: env.JWT_ACCESS_TTL as jwt.SignOptions['expiresIn'],
    issuer: env.JWT_ISSUER,
    algorithm: 'HS256'
  });
}

export function verifyAccessToken(token: string) {
  try {
    const p = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      issuer: env.JWT_ISSUER,
      algorithms: ['HS256']
    }) as jwt.JwtPayload & Partial<AccessPayload>;
    if (p.typ !== 'access' || !p.sub || !p.role || !p.username) {
      throw new Error('wrong token type');
    }
    return { userId: Number(p.sub), username: p.username, role: p.role };
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) throw HttpError.unauthorized('Token expired');
    throw HttpError.unauthorized('Invalid token');
  }
}

/** Короткоживущий токен между вводом пароля и вводом 2FA-кода */
export function signChallengeToken(userId: number) {
  const payload: ChallengePayload = { sub: String(userId), typ: '2fa' };
  return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    expiresIn: '5m',
    issuer: env.JWT_ISSUER,
    audience: '2fa',
    algorithm: 'HS256'
  });
}

export function verifyChallengeToken(token: string): number {
  try {
    const p = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      issuer: env.JWT_ISSUER,
      audience: '2fa',
      algorithms: ['HS256']
    }) as jwt.JwtPayload & Partial<ChallengePayload>;
    if (p.typ !== '2fa' || !p.sub) throw new Error('wrong token type');
    return Number(p.sub);
  } catch {
    throw HttpError.unauthorized('2FA challenge expired or invalid, log in again');
  }
}
