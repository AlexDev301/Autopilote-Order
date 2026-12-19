import { z } from 'zod';

export const itemIdParamsSchema = z.object({
  id: z.coerce.number().int().positive()
});

export type ItemIdParams = z.infer<typeof itemIdParamsSchema>;
