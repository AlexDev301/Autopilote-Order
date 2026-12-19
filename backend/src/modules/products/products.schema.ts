import { z } from 'zod';

export const createProductSchema = z.object({
  name: z
    .string('Product name not specified')
    .min(3, 'The product name is too short, minimal is 3 charters')
    .max(120, 'The product name is too long, maximum is 120 characters'),
  model: z.string('Product model not specified'),
  article: z.string().optional(),
  price: z.float32('The price of the item must be a number').min(0),
  isActive: z.boolean('Specify the isActive as true or false').default(true),
  // Поставщик товара - только для справки: поставщика задания назначает база товаров (supplier_id) или оператор
  supplierId: z.int().positive().nullable().optional()
});
export const updateProductSchema = createProductSchema.partial();
export const listProductsQuerySchema = z.object({
  search: z.string().trim().optional(),
  isActive: z.stringbool().optional()
});

export type CreateProductDto = z.infer<typeof createProductSchema>;
export type UpdateProductDto = z.infer<typeof updateProductSchema>;
export type ListProductsQuery = z.infer<typeof listProductsQuerySchema>;
