import type { UserRole } from '@/generated/prisma/enums';

export type UserAuth = {
  type: 'user';
  userId: number;
  username: string;
  role: UserRole;
};

export type ApiKeyAuth = {
  type: 'apiKey';
  apiKeyId: number;
  prefix: string;
  name: string;
  scopes: string[];
};

export type AuthContext = UserAuth | ApiKeyAuth;

declare global {
  namespace Express {
    interface Request {
      validated: {
        body?: unknown;
        params?: unknown;
        query?: unknown;
      };
      auth?: AuthContext;
    }
  }
}

export {};
