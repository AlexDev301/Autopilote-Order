import { z } from 'zod';

export const updateUserSchema = z.object({
  role: z.enum(['ADMIN', 'OPERATOR']).optional(),
  isBanned: z.boolean().optional()
});

export const listUsersQuerySchema = z.object({
  search: z.string().trim().optional()
});

export type UpdateUserDto = z.infer<typeof updateUserSchema>;
export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;
