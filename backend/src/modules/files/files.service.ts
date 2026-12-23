import { env } from '@/config/env';
import type { FileKind } from '@/generated/prisma/enums';
import { prisma } from '@/lib/prisma';
import { deleteObject, getDownloadUrl, isS3Configured, putObject, s3Bucket } from '@/lib/s3';
import { HttpError } from '@/shared/errors/http-error';
import type { AuthContext } from '@/shared/types/express';
import crypto from 'node:crypto';

type Detected = { mime: string; ext: string };

/** Определяем тип по содержимому (magic bytes), а не по имени/заголовку от клиента */
export function detectType(buf: Buffer): Detected | null {
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf', ext: 'pdf' };
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { mime: 'image/png', ext: 'png' };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') {
    return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}

// Что разрешено загружать для каждого вида файла
const ALLOWED: Record<FileKind, string[]> = {
  TTN: ['application/pdf', 'image/png', 'image/jpeg'],
  SCREENSHOT: ['image/png', 'image/jpeg', 'image/webp'],
  OTHER: ['application/pdf', 'image/png', 'image/jpeg', 'image/webp']
};

export function uploaderId(auth: AuthContext | undefined) {
  if (!auth) return null;
  return auth.type === 'apiKey' ? `apikey:${auth.apiKeyId}` : `user:${auth.userId}`;
}

function safeName(name: string) {
  // multer отдаёт имя в latin1 - восстанавливаем UTF-8 (кириллица в именах файлов)
  const utf8 = Buffer.from(name, 'latin1').toString('utf8');
  const decoded = utf8.includes('�') ? name : utf8;
  return decoded.replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 200) || 'file';
}

export type UploadInput = {
  buffer: Buffer;
  originalName: string;
  kind: FileKind;
  auth?: AuthContext;
  /** Скриншот задания: к какому заданию и шагу относится (уже проверено вызывающим) */
  orderId?: number | null;
  stepName?: string | null;
  phase?: string | null;
};

export async function store(input: UploadInput) {
  if (!isS3Configured()) throw HttpError.serviceUnavailable('S3 не настроен (S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY)');
  if (!input.buffer.length) throw HttpError.badRequest('Пустой файл');

  const type = detectType(input.buffer);
  if (!type || !ALLOWED[input.kind].includes(type.mime)) {
    throw HttpError.badRequest(
      `Недопустимый тип файла для ${input.kind}. Разрешено: ${ALLOWED[input.kind].join(', ')}`
    );
  }

  const now = new Date();
  const key = [
    env.S3_KEY_PREFIX,
    input.kind.toLowerCase(),
    now.getUTCFullYear(),
    String(now.getUTCMonth() + 1).padStart(2, '0'),
    `${crypto.randomUUID()}.${type.ext}`
  ].join('/');
  const originalName = safeName(input.originalName);
  const sha256 = crypto.createHash('sha256').update(input.buffer).digest('hex');

  await putObject({
    key,
    body: input.buffer,
    contentType: type.mime,
    metadata: { kind: input.kind, sha256 }
  });

  const file = await prisma.storedFile.create({
    data: {
      key,
      bucket: s3Bucket(),
      kind: input.kind,
      originalName,
      mimeType: type.mime,
      size: input.buffer.length,
      sha256,
      uploadedBy: uploaderId(input.auth),
      orderId: input.orderId ?? null,
      stepName: input.stepName ?? null,
      phase: input.phase ?? null
    }
  });
  return withUrl(file);
}

export async function withUrl<T extends { key: string; originalName: string }>(file: T) {
  return { ...file, url: await getDownloadUrl(file.key, file.originalName) };
}

export async function getById(id: number) {
  const file = await prisma.storedFile.findUnique({ where: { id } });
  if (!file) throw HttpError.notFound('File not found');
  return withUrl(file);
}

/** Статусы задания, в которых BAS может скачать его файл ТТН */
const BAS_FILE_STATUSES = ['PROCESSING', 'WAITING_TTN', 'TTN_RECEIVED'] as const;

/**
 * Файл с учётом того, кто спрашивает. Пользователь панели - любой файл.
 * API-ключ - только файл ТТН задания в работе или файл, загруженный этим же ключом;
 * иначе 404 (не 403 - не раскрываем, что файл существует).
 */
export async function getForAuth(id: number, auth: AuthContext | undefined) {
  const file = await prisma.storedFile.findUnique({ where: { id } });
  if (!file) throw HttpError.notFound('File not found');
  if (auth?.type !== 'user') {
    const own = auth !== undefined && file.uploadedBy === uploaderId(auth);
    const inWork =
      !own &&
      (await prisma.order.count({ where: { ttnFileKey: file.key, taskStatus: { in: [...BAS_FILE_STATUSES] } } })) > 0;
    if (!own && !inWork) throw HttpError.notFound('File not found');
  }
  return withUrl(file);
}

/** Находит ранее загруженный файл по ключу (BAS сначала грузит, потом ссылается на key) */
export async function getByKey(key: string, kind?: FileKind) {
  const file = await prisma.storedFile.findUnique({ where: { key } });
  if (!file || (kind && file.kind !== kind)) throw HttpError.badRequest(`Файл ${key} не найден`);
  return file;
}

export async function list(query: { kind?: FileKind; page: number; limit: number }) {
  const where = { kind: query.kind };
  const [items, total] = await Promise.all([
    prisma.storedFile.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (query.page - 1) * query.limit,
      take: query.limit
    }),
    prisma.storedFile.count({ where })
  ]);
  return { items: await Promise.all(items.map(withUrl)), total, page: query.page, limit: query.limit };
}

export async function remove(id: number) {
  const file = await prisma.storedFile.findUnique({ where: { id } });
  if (!file) throw HttpError.notFound('File not found');
  const usedByOrder = await prisma.order.count({ where: { ttnFileKey: file.key } });
  const usedByTicket = await prisma.ticketScreenshot.count({ where: { storageKey: file.key } });
  if (usedByOrder || usedByTicket) throw HttpError.conflict('Файл используется в задании или тикете');
  await deleteObject(file.key);
  await prisma.storedFile.delete({ where: { id } });
}

/** Удаляем только явно выбранные снимки этого задания. Новые снимки исполнителя в выборку не попадают. */
export async function removeOrderScreenshots(orderId: number, ids: number[]) {
  const selected = [...new Set(ids)];
  const scope = { orderId, kind: 'SCREENSHOT' as const };
  const rows = await prisma.storedFile.findMany({
    where: { ...scope, id: { in: selected } },
    select: { id: true, key: true, bucket: true }
  });
  if (!rows.length || rows.length !== selected.length) {
    throw HttpError.conflict('Список скриншотов изменился. Обновите задание и проверьте выбор.');
  }

  const result = { deleted: 0, detached: 0, failed: [] as number[] };
  // Проверяем все ключи за один запрос, чтобы не сканировать таблицу заказов для каждого снимка.
  const waybills = await prisma.order.findMany({
    where: { ttnFileKey: { in: rows.map(row => row.key) } },
    select: { ttnFileKey: true }
  });
  const protectedKeys = new Set(waybills.map(order => order.ttnFileKey));

  // Ограничиваем параллельные операции с хранилищем. Вложения проверяем перед каждой группой.
  for (let start = 0; start < rows.length; start += 4) {
    const group = rows.slice(start, start + 4);
    const attachments = await prisma.ticketScreenshot.findMany({
      where: { storageKey: { in: group.map(row => row.key) } },
      select: { storageKey: true }
    });
    const shared = new Set(attachments.map(row => row.storageKey));
    await Promise.all(
      group.map(async ({ id, key, bucket }) => {
        try {
          const where = { ...scope, id, key, bucket };
          if (protectedKeys.has(key)) {
            result.failed.push(id);
            return;
          }
          if (shared.has(key)) {
            // Снимок исчезает из задания, файл остаётся доступен в тикете.
            const { count } = await prisma.storedFile.updateMany({ where, data: { orderId: null } });
            if (count) result.detached++;
            else result.failed.push(id);
            return;
          }
          if (!isS3Configured() || bucket !== s3Bucket()) {
            result.failed.push(id);
            return;
          }
          await deleteObject(key);
          const { count } = await prisma.storedFile.deleteMany({ where });
          if (count) result.deleted++;
          else result.failed.push(id);
        } catch (error) {
          result.failed.push(id);
          console.error('[screenshots] Ошибка удаления', { orderId, id, error: error instanceof Error ? error.name : 'unknown' });
        }
      })
    );
  }
  return result;
}

/** Подписанная ссылка для ключа из S3 (или null) */
export async function urlForKey(key: string | null | undefined, fileName?: string) {
  if (!key || !isS3Configured()) return null;
  return getDownloadUrl(key, fileName);
}
