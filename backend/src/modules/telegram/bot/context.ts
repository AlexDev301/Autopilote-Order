import type { UserRole } from '@/generated/prisma/enums';
import type { Context } from 'grammy';

export type BotUser = {
  linkId: number;
  userId: number;
  username: string;
  role: UserRole;
  notify: boolean;
  mutedKinds?: string[];
  minSeverity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
};

export type BotContext = Context & { user?: BotUser };

export function isAdmin(ctx: BotContext) {
  return ctx.user?.role === 'ADMIN';
}
