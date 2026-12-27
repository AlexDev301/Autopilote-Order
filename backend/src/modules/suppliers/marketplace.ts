import { z } from 'zod';
import { env } from '@/config/env';
import { prisma } from '@/lib/prisma';
import { HttpError } from '@/shared/errors/http-error';

const normalize = (text: string) => text.trim().replace(/\s+/gu, ' ').toLowerCase();
const unique = (list: string[]) => new Set(list.map(normalize)).size === list.length;
const label = z.string().trim().min(1).max(250);
export const mappingSchema = z.object({
  promotions: z.array(label).max(200).refine(unique, 'Названия акций повторяются'),
  sites: z
    .array(z.object({ site: label, marketplace: z.enum(['Prom', 'Rozetka']) }))
    .max(200)
    .refine((rows) => unique(rows.map((r) => r.site)), 'Каждый сайт можно указать только один раз')
});
type Mapping = z.infer<typeof mappingSchema>;
const settingKey = (id: number) => 'marketplace:' + id;

export function fieldNames() {
  return {
    promotion: env.SALESDRIVE_FIELD_PROMO_DELIVERY,
    site: env.SALESDRIVE_FIELD_SITE,
    externalId: env.SALESDRIVE_FIELD_EXTERNAL_ID
  };
}

export async function loadMapping(id: number): Promise<Mapping> {
  const row = await prisma.appSetting.findUnique({ where: { key: settingKey(id) } });
  return row ? mappingSchema.parse(row.value) : { sites: [], promotions: [] };
}

export async function saveMapping(id: number, value: Mapping, updatedById: number) {
  if (!(await prisma.supplier.count({ where: { id } }))) throw HttpError.notFound('Поставщик не найден');
  const key = settingKey(id);
  await prisma.appSetting.upsert({ where: { key }, create: { key, value, updatedById }, update: { value, updatedById } });
}

// SalesDrive может вернуть значение списка строкой, объектом или массивом.
function values(v: unknown): string[] {
  if (Array.isArray(v)) return v.flatMap(values);
  if (v && typeof v === 'object') {
    const rec = v as Record<string, unknown>;
    for (const k of ['name', 'text', 'label', 'title', 'value', 'id']) {
      const parts = values(rec[k]);
      if (parts.length) return parts;
    }
    return [];
  }
  const text = typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
  return text ? [text] : [];
}

export function resolveMarketplace(mapping: Mapping, payload: unknown) {
  const fields = fieldNames();
  const raw = (payload ?? {}) as Record<string, unknown>;
  const promotions = values(raw[fields.promotion]);
  if (!mapping.promotions.some((p) => promotions.some((v) => normalize(v) === normalize(p)))) return null;
  const sites = [...new Set(values(raw[fields.site]).map(normalize))];
  const match = sites.length === 1 && mapping.sites.find((s) => normalize(s.site) === sites[0]);
  if (!match) return { error: `Акционная доставка. Проверьте поле ${fields.site} в CRM и сопоставление сайта у поставщика.` };
  const id = raw[fields.externalId];
  const externalId = typeof id === 'string' ? id.trim() : Number.isSafeInteger(id) ? String(id) : '';
  if (!externalId || externalId.length > 200 || /[{}\r\n]/u.test(externalId)) {
    return { error: `Акционная доставка. Укажите корректный ID заказа на маркетплейсе в поле ${fields.externalId} в CRM.` };
  }
  return { name: match.marketplace, externalId };
}
