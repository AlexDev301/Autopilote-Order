import { env } from '@/config/env';
import multer from 'multer';

// Файлы держим в памяти (лимит UPLOAD_MAX_MB) и сразу отправляем в S3 - на диск ничего не пишется
export const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: Math.round(env.UPLOAD_MAX_MB * 1024 * 1024),
    files: 10,
    fields: 20
  }
});
