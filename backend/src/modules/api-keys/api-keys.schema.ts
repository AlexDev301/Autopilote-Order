import { isValidIpRule } from '@/shared/utils/ip';
import { z } from 'zod';
import { API_KEY_SCOPE_LIST } from './api-key.scopes';

const scopesSchema = z
  .array(z.enum(API_KEY_SCOPE_LIST), 'Укажите список прав (scopes)')
  .min(1, 'Нужно хотя бы одно право')
  .transform(s => [...new Set(s)]);

const allowedIpsSchema = z
  .array(
    z.string().trim().refine(isValidIpRule, 'Неверный IP или CIDR (пример: 1.2.3.4, 10.0.0.0/8)')
  )
  .max(50)
  .transform(s => [...new Set(s)]);

export const createApiKeySchema = z.object({
  name: z.string().trim().min(3, 'Название: минимум 3 символа').max(64),
  description: z.string().trim().max(500).optional(),
  scopes: scopesSchema.optional(),
  allowedIps: allowedIpsSchema.default([]),
  rateLimitPerMinute: z.int().min(1).max(10000).nullable().optional(),
  // Либо точная дата, либо через сколько дней истечёт
  expiresAt: z.coerce.date().nullable().optional(),
  expiresInDays: z.int().min(1).max(3650).optional()
});

export const updateApiKeySchema = z.object({
  name: z.string().trim().min(3).max(64).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  scopes: scopesSchema.optional(),
  allowedIps: allowedIpsSchema.optional(),
  rateLimitPerMinute: z.int().min(1).max(10000).nullable().optional(),
  isActive: z.boolean().optional(),
  expiresAt: z.coerce.date().nullable().optional()
});

export const listApiKeysQuerySchema = z.object({
  isActive: z.stringbool().optional(),
  includeRevoked: z.stringbool().default(false)
});

export type CreateApiKeyDto = z.infer<typeof createApiKeySchema>;
export type UpdateApiKeyDto = z.infer<typeof updateApiKeySchema>;
export type ListApiKeysQuery = z.infer<typeof listApiKeysQuerySchema>;
