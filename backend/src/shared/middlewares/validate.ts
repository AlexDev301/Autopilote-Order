import type { RequestHandler } from 'express';
import { z } from 'zod';

type Schemas = {
  body?: z.ZodType;
  params?: z.ZodType;
  query?: z.ZodType;
};

const parts = ['params', 'query', 'body'] as const;

export const validate =
  (schemas: Schemas): RequestHandler =>
  (req, res, next) => {
    req.validated = {};
    const errors: Record<string, Record<string, string[] | undefined>> = {};

    for (const part of parts) {
      const schema = schemas[part];
      if (!schema) continue;

      const result = schema.safeParse(req[part]);

      if (result.success) {
        req.validated[part] = result.data;
      } else {
        errors[part] = z.flattenError(result.error).fieldErrors;
      }
    }

    if (Object.keys(errors).length > 0) {
      res.status(400).json({ message: 'Validation failed', errors });
      return;
    }

    next();
  };
