import type { Prisma } from '@/generated/prisma/client';
import { z } from 'zod';
import { env } from '@/config/env';
import { prisma } from '@/lib/prisma';
import { HttpError } from '@/shared/errors/http-error';

import { catalogKey, catalogSchema, marketName, normalize, type Site } from '@/modules/crm/sites';
const unique = (list: string[]) => new Set(list.map(normalize)).size === list.length;
const label = z.string().trim().min(1).max(250);
export const mappingSchema = z.object({
  promotions: z.array(label).max(200).refine(unique, 'Названия акций повторяются'),
  links: z
    .array(
      z.object({
        marketplace: marketName,
        supplierName: z.union([marketName, z.literal('')]).default(''),
        requireExternalId: z.boolean().default(true)
      })
    )
    .max(200)
    .refine(rows => unique(rows.map(r => r.marketplace)), 'Маркетплейс уже добавлен')
    .default([]),
  sites: z
    .array(z.object({ site: label, marketplace: marketName }))
    .max(200)
    .refine(rows => unique(rows.map(r => r.site)), 'Каждый сайт можно указать только один раз')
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
  return row ? mappingSchema.parse(row.value) : { sites: [], promotions: [], links: [] };
}

export async function saveMapping(id: number, value: Mapping, updatedById: number, db: Prisma.TransactionClient = prisma) {
  if (!(await db.supplier.count({ where: { id } }))) throw HttpError.notFound('Поставщик не найден');
  const key = settingKey(id);
  await db.appSetting.upsert({
    where: { key },
    create: { key, value, updatedById },
    update: { value, updatedById }
  });
}

// Один снимок для сайта и поставщика, даже если администратор одновременно переименовал площадку.
export async function orderMarkets(id: number, needMapping: boolean) {
  const key = settingKey(id);
  const rows = await prisma.appSetting.findMany({
    where: { key: { in: needMapping ? [catalogKey, key] : [catalogKey] } },
    select: { key: true, value: true }
  });
  const catalog = rows.find(r => r.key === catalogKey);
  const supplier = rows.find(r => r.key === key);
  return {
    sites: catalog ? catalogSchema.parse(catalog.value).sites : [],
    mapping: supplier ? mappingSchema.parse(supplier.value) : { sites: [], links: [], promotions: [] }
  };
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

// Числовой ID имеет приоритет. Название сайта тоже может быть числом.
export function resolveSite(catalog: Site[], payload: unknown) {
  const raw = (payload as Record<string, unknown> | null)?.[fieldNames().site];
  const keys = (value: unknown): string[] => {
    if (Array.isArray(value)) return value.flatMap(keys);
    if (value && typeof value === 'object') {
      const obj = value as Record<string, unknown>;
      const id = values(obj.value ?? obj.id);
      if (id.length && id.every(v => /^\d+$/u.test(v))) return id;
    }
    return values(value);
  };
  const distinct = [...new Set(keys(raw).map(normalize))];
  if (distinct.length !== 1) return null;
  const key = distinct[0];
  const matches = catalog.filter(row => (/^\d+$/u.test(key) ? row.id === key : normalize(row.name) === key));
  const site = matches.length === 1 ? matches[0] : null;
  const uniqueName =
    site &&
    !/^\d+$/u.test(site.name) &&
    catalog.filter(row => normalize(row.name) === normalize(site.name)).length === 1;
  // До появления справочника объект {value, text} сопоставлялся по подписи.
  // Оставляем такой вариант для прежних исключений, если ID ещё не загружен.
  const labels = [...new Set(values(raw).map(normalize))];
  const previousName = !matches.length && labels.length === 1 && !/^\d+$/u.test(labels[0]) ? labels[0] : null;
  return { key, site, nameKey: uniqueName ? normalize(site.name) : previousName };
}

export function resolveMarketplace(mapping: Mapping, payload: unknown, resolved = resolveSite([], payload)) {
  const fields = fieldNames();
  const raw = (payload ?? {}) as Record<string, unknown>;
  const promotions = values(raw[fields.promotion]);
  if (!mapping.promotions.some(p => promotions.some(v => normalize(v) === normalize(p)))) return null;
  // Ранее сохранённые сопоставления остаются исключениями конкретного поставщика.
  const override =
    mapping.sites.find(s => normalize(s.site) === resolved?.key) ??
    mapping.sites.find(s => normalize(s.site) === resolved?.nameKey);
  const market = override?.marketplace || resolved?.site?.marketplace;
  if (!market)
    return {
      error: `Акционная доставка. Проверьте поле ${fields.site} в CRM и сопоставление сайта в SalesDrive CRM → Сайты.`
    };
  const link = mapping.links.find(row => normalize(row.marketplace) === normalize(market));
  if (!override && !link) return { error: `Акционная доставка. Маркетплейс «${market}» не подключён у поставщика.` };
  const name = link?.supplierName || link?.marketplace || market;
  if (link?.requireExternalId === false) return { name, externalId: null };
  const id = raw[fields.externalId];
  const externalId = typeof id === 'string' ? id.trim() : Number.isSafeInteger(id) ? String(id) : '';
  if (!externalId || externalId.length > 200 || /[{}\r\n]/u.test(externalId)) {
    return {
      error: `Акционная доставка. Укажите корректный ID заказа на маркетплейсе в поле ${fields.externalId} в CRM.`
    };
  }
  return { name, externalId };
}
