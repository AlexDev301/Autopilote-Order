import type { Prisma } from '@/generated/prisma/client';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { env } from '@/config/env';
import { prisma } from '@/lib/prisma';
import { HttpError } from '@/shared/errors/http-error';
import { assertManualAllowed } from '@/shared/utils/manual-throttle';
import * as sd from './salesdrive/salesdrive.client';

export const normalize = (s: string) => s.trim().replace(/\s+/gu, ' ').toLowerCase();
export const marketName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[\p{L}\p{N} ._+&'’()\/-]+$/u, 'Проверьте название маркетплейса');
const siteId = z
  .string()
  .trim()
  .regex(/^\d{1,30}$/);
const siteName = z.string().trim().min(1).max(250);
const siteSchema = z.object({
  id: z.union([siteId, z.literal('')]),
  name: siteName,
  active: z.boolean(),
  marketplace: z.union([marketName, z.literal('')])
});
export type Site = z.infer<typeof siteSchema>;
export const catalogSchema = z.object({
  field: z.string().min(1),
  version: z.uuid().nullable(),
  sites: z
    .array(siteSchema)
    .max(2000)
    .refine(rows => {
      const keys = rows.map(row => (row.id ? 'id:' + row.id : 'name:' + normalize(row.name)));
      return new Set(keys).size === rows.length;
    }, 'Повторяется ID сайта или название сайта без ID')
});
const field = env.SALESDRIVE_FIELD_SITE;
export const catalogKey = 'crm:sites:' + field;
const key = catalogKey;

export async function getCatalog() {
  const saved = await prisma.appSetting.findUnique({ where: { key } });
  return saved ? catalogSchema.parse(saved.value) : { field, version: null, sites: [] as Site[] };
}

export async function saveCatalog(data: z.infer<typeof catalogSchema>, updatedById: number, db: Prisma.TransactionClient = prisma) {
  const conflict = () => HttpError.conflict('Справочник сайтов изменился. Обновите страницу и повторите сохранение.');
  if (data.field !== field) throw conflict();
  const value = { ...data, version: randomUUID() };
  if (data.version === null) {
    const result = await db.appSetting.createMany({ data: [{ key, value, updatedById }], skipDuplicates: true });
    if (!result.count) throw conflict();
  } else {
    const result = await db.appSetting.updateMany({
      where: { key, value: { path: ['version'], equals: data.version } },
      data: { value, updatedById }
    });
    if (!result.count) throw conflict();
  }
  return value;
}

const option = z.object({
  value: z.union([siteId, z.int().nonnegative()]).transform(String),
  text: siteName,
  active: z.union([z.boolean(), z.literal([0, 1, '0', '1'])]).optional()
});

// Ответ содержит персональные данные заявок. Возвращаем только справочник выбранного поля.
export function parseSites(meta: unknown, fieldName = field) {
  const fields = (meta as { fields?: Record<string, { options?: unknown }> } | null)?.fields;
  const parsed = z.array(option).min(1).max(2000).safeParse(fields?.[fieldName]?.options);
  if (!parsed.success)
    throw HttpError.badGateway(
      'В SalesDrive нет корректного списка сайтов для поля ' + fieldName + '. Проверьте SALESDRIVE_FIELD_SITE.'
    );
  const seen = new Map<string, Site>();
  for (const { value: id, text: name, active } of parsed.data) {
    const row = { id, name, active: active !== false && active !== 0 && active !== '0', marketplace: '' };
    const prev = seen.get(id);
    if (prev && (prev.name !== name || prev.active !== row.active)) {
      throw HttpError.badGateway('SalesDrive вернул разные сайты с одинаковым ID ' + id);
    }
    seen.set(id, row);
  }
  return [...seen.values()];
}

export async function previewSites() {
  if (!sd.isConfigured()) throw HttpError.serviceUnavailable('Не задан SALESDRIVE_API_KEY');
  assertManualAllowed('sites');
  const response = await sd.listOrders({ page: 1, limit: 1 }, { manual: true, noWait: true, operation: 'sites' });
  return { field, sites: parseSites(response.meta) };
}
