import { z } from 'zod';

export const createPaymentMethodSchema = z.object({
  name: z
    .string()
    .min(5, 'Слишком короткое название для способа доставки')
    .max(32, 'Слишком длинное название для способа доставки'),
  crmId: z
    .int('ID способа доставки должно быть числом')
    .positive('ID должно быть больше 0'),
  isActive: z.boolean('Значение должно быть true или false').optional()
});
export const updatePaymentMethodSchema = createPaymentMethodSchema.partial();
export const listPaymentMethodsQuerySchema = z.object({
  search: z.string().trim().optional(),
  isActive: z.stringbool().optional()
});

export type CreatePaymentMethodDto = z.infer<typeof createPaymentMethodSchema>;
export type UpdatePaymentMethodDto = z.infer<typeof updatePaymentMethodSchema>;
export type ListPaymentMethodsQuery = z.infer<
  typeof listPaymentMethodsQuerySchema
>;
