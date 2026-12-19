import { z } from 'zod';

export const createDeliveryMethodSchema = z.object({
  name: z
    .string()
    .min(5, 'Слишком короткое название для способа доставки')
    .max(32, 'Слишком длинное название для способа доставки'),
  crmId: z
    .int('ID способа доставки должно быть числом')
    .positive('ID должно быть больше 0'),
  isActive: z.boolean('Значение должно быть true или false').optional(),
  // Ссылка на PDF ТТН для этого способа доставки: {base} - адрес SalesDrive, {ttn} - номер ТТН.
  // Пусто - для Новой почты берётся SALESDRIVE_TTN_PDF_URL из .env, для остальных PDF не скачивается
  ttnPdfUrl: z
    .string()
    .trim()
    .max(500)
    .refine(v => v.includes('{ttn}'), 'В ссылке нужен {ttn} - на его место подставится номер ТТН')
    .refine(v => /^(https?:\/\/|\{base\})/.test(v), 'Ссылка должна начинаться с http(s):// или {base}')
    .nullable()
    .optional(),
  // Код страницы службы доставки в SalesDrive для {delivery_code} в общей ссылке на PDF (SALESDRIVE_TTN_PDF_URL):
  // nova-poshta, ukrposhta, ... Пусто - для Новой почты nova-poshta, для остальных PDF не скачивается (если нет своей ссылки)
  ttnPdfCode: z
    .string()
    .trim()
    .max(60)
    .regex(/^[a-z0-9][a-z0-9_-]*$/i, 'Код страницы: латиница, цифры, - и _ (как в адресе SalesDrive, например ukrposhta)')
    .nullable()
    .optional()
});
export const updateDeliveryMethodSchema = createDeliveryMethodSchema.partial();
export const listDeliveryMethodQuerySchema = z.object({
  isActive: z.stringbool().optional(),
  search: z.string().trim().optional()
});

export type CreateDeliveryMethodDto = z.infer<
  typeof createDeliveryMethodSchema
>;
export type UpdateDeliveryMethodDto = z.infer<
  typeof updateDeliveryMethodSchema
>;
export type ListDeliveryMethodQuery = z.infer<
  typeof listDeliveryMethodQuerySchema
>;
