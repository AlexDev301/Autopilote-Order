import { env } from '@/config/env';
import { Prisma } from '@/generated/prisma/client';
import { CrmRateLimitError } from '@/modules/crm/salesdrive/salesdrive.rate-limiter';
import { SalesDriveError } from '@/modules/crm/salesdrive/salesdrive.client';
import { HttpError } from '@/shared/errors/http-error';
import type { ErrorRequestHandler } from 'express';
import multer from 'multer';
import { z } from 'zod';

export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  // Ответ уже начал отправляться - отдаём ошибку Express, он закроет соединение
  if (res.headersSent) {
    return next(err);
  }

  // Наши ошибки: throw HttpError.notFound('User not found')
  if (err instanceof HttpError) {
    const retryAfter = (err.details as { retryAfter?: number } | undefined)?.retryAfter;
    if (err.status === 429 && retryAfter) res.setHeader('Retry-After', retryAfter);
    res.status(err.status).json({
      message: err.message,
      ...(err.details !== undefined && { details: err.details })
    });
    return;
  }

  // Ошибки загрузки файлов
  if (err instanceof multer.MulterError) {
    res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({
      message: err.code === 'LIMIT_FILE_SIZE' ? `Файл больше ${env.UPLOAD_MAX_MB} МБ` : err.message,
      code: err.code,
      field: err.field
    });
    return;
  }

  // Ошибки интеграции с CRM
  if (err instanceof CrmRateLimitError) {
    res.setHeader('Retry-After', Math.max(1, Math.ceil((err.retryAt.getTime() - Date.now()) / 1000)));
    res.status(429).json({ message: err.message, retryAt: err.retryAt });
    return;
  }
  if (err instanceof SalesDriveError) {
    // Тело ответа SalesDrive может содержать данные заявок - только в лог
    console.error(`[SalesDrive] ${err.message}`, err.statusCode ?? '', err.body ?? '');
    res.status(502).json({ message: err.message, upstreamStatus: err.statusCode });
    return;
  }

  // Ошибка zod, если схему вызвали через .parse() вне middleware validate
  if (err instanceof z.ZodError) {
    res.status(400).json({
      message: 'Validation failed',
      details: z.flattenError(err).fieldErrors
    });
    return;
  }

  // Известные ошибки Prisma
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    switch (err.code) {
      case 'P2002': // нарушение @unique - какие поля, клиенту не сообщаем (только в лог)
        console.warn(`[prisma] P2002 ${req.method} ${req.path}`, err.meta?.target);
        res.status(409).json({ message: 'Record already exists' });
        return;
      case 'P2025': // запись не найдена (update/delete/findUniqueOrThrow)
        res.status(404).json({ message: 'Record not found' });
        return;
      case 'P2003': // нарушение внешнего ключа
        res.status(400).json({ message: 'Related record not found' });
        return;
    }
  }

  // Битый JSON в теле запроса (express.json)
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ message: 'Invalid JSON' });
    return;
  }

  // Слишком большое тело запроса
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ message: 'Payload too large' });
    return;
  }

  // Всё остальное - неожиданная ошибка
  console.error(`[${req.method} ${req.originalUrl}]`, err);

  res.status(500).json({
    message: 'Internal server error',
    ...(env.NODE_ENV !== 'production' && {
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined
    })
  });
};
