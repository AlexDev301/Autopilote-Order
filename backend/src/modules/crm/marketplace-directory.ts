import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { HttpError } from '@/shared/errors/http-error';
import { mappingSchema, saveMapping } from '@/modules/suppliers/marketplace';
import { catalogSchema, marketName, normalize, saveCatalog } from './sites';

type Tx = Prisma.TransactionClient;
const key = 'crm:marketplaces';
const stored = z.object({ version: z.uuid(), names: z.array(marketName) });
const version = z.uuid().nullable();
export const changeSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add'), name: marketName, version }),
  z.object({ action: z.literal('rename'), name: marketName, previous: marketName, version }),
  z.object({ action: z.literal('delete'), previous: marketName, version })
]);
const stale = () => HttpError.conflict('Справочник маркетплейсов изменился. Обновите страницу и проверьте привязки.');

// Читаем также старые привязки без отдельного справочника. Ничего не записываем при просмотре.
async function read(db: Tx) {
  const settings = await db.appSetting.findMany({
    where: { OR: [{ key }, { key: { startsWith: 'crm:sites:' } }, { key: { startsWith: 'marketplace:' } }] },
    select: { key: true, value: true },
    orderBy: { key: 'asc' }
  });
  const entry = settings.find(s => s.key === key);
  const directory = entry ? stored.parse(entry.value) : { version: null, names: [] };
  const suppliers = new Map(
    (await db.supplier.findMany({ select: { id: true, name: true } })).map(s => [s.id, s.name || '#' + s.id])
  );
  const catalogs = settings
    .filter(s => s.key.startsWith('crm:sites:'))
    .map(s => ({ key: s.key, raw: s.value, data: catalogSchema.parse(s.value) }));
  const mappings = settings.flatMap(s => {
    if (!/^marketplace:\d+$/.test(s.key)) return [];
    const id = Number(s.key.split(':')[1]);
    if (!suppliers.has(id)) return [];
    return [{ key: s.key, raw: s.value, supplier: suppliers.get(id)!, data: mappingSchema.parse(s.value) }];
  });
  const entries = new Map<string, { name: string; sites: string[]; suppliers: string[] }>();
  function ensure(name: string) {
    const k = normalize(name);
    if (!entries.has(k)) entries.set(k, { name, sites: [], suppliers: [] });
    return entries.get(k)!;
  }
  for (const name of directory.names) ensure(name);
  for (const { data } of catalogs)
    for (const site of data.sites) {
      if (site.marketplace) ensure(site.marketplace).sites.push(site.id ? site.id + ' · ' + site.name : site.name);
    }
  for (const { supplier, data } of mappings) {
    const used = new Set([...data.links, ...data.sites].map(row => ensure(row.marketplace)));
    for (const item of used) item.suppliers.push(supplier);
  }
  return { version: directory.version, entries, catalogs, mappings };
}

export async function listMarkets(db: Tx = prisma) {
  const { version, entries } = await read(db);
  return { version, items: [...entries.values()] };
}

async function locked(db: Tx) {
  // Общая блокировка только для редких административных записей. Не блокируем оформление.
  await db.$executeRaw`SELECT pg_advisory_xact_lock(1842053117)`;
  return read(db);
}

async function persist(db: Tx, names: string[], updatedById: number) {
  const value = { version: randomUUID(), names };
  await db.appSetting.upsert({ where: { key }, create: { key, value, updatedById }, update: { value, updatedById } });
  return value.version;
}

// Обновляем только ссылки в исходном JSON. Сохраняем дополнительные поля и старый формат без links.
function renameReferences(raw: Prisma.JsonValue, previous: string, name: string) {
  const value = raw as Prisma.JsonObject;
  let changed = false;
  for (const section of ['sites', 'links']) {
    const rows = value[section];
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      if (typeof row.marketplace === 'string' && normalize(row.marketplace) === normalize(previous)) {
        row.marketplace = name;
        changed = true;
      }
    }
  }
  return changed ? value : null;
}

export function changeMarket(change: z.infer<typeof changeSchema>, updatedById: number) {
  return prisma.$transaction(async db => {
    const { entries, version, catalogs, mappings } = await locked(db);
    if (version !== change.version) throw stale();
    const old = change.action === 'add' ? null : entries.get(normalize(change.previous));
    if (change.action !== 'add' && old?.name !== change.previous) throw stale();
    if (change.action === 'delete') {
      if (old!.sites.length || old!.suppliers.length)
        throw HttpError.conflict('Перед удалением отвяжите сайты, поставщиков и исключения.');
      entries.delete(normalize(change.previous));
    } else {
      const duplicate = entries.get(normalize(change.name));
      if (duplicate && duplicate !== old) throw HttpError.conflict('Такой маркетплейс уже есть в справочнике.');
      if (change.action === 'add') {
        entries.set(normalize(change.name), { name: change.name, sites: [], suppliers: [] });
      } else {
        for (const { key, raw } of [...catalogs, ...mappings]) {
          const value = renameReferences(raw, change.previous, change.name);
          if (!value) continue;
          if (key.startsWith('crm:sites:')) value.version = randomUUID();
          await db.appSetting.update({ where: { key }, data: { value, updatedById } });
        }
        old!.name = change.name;
      }
    }
    const items = [...entries.values()];
    const next = await persist(
      db,
      items.map(item => item.name),
      updatedById
    );
    return { version: next, items };
  });
}

// Сначала сохраняем и унаследованные названия, чтобы отвязка последнего сайта их не удаляла.
async function validateMarkets(db: Tx, names: string[], user: number) {
  const { entries, version } = await locked(db);
  for (const name of names) if (name && !entries.has(normalize(name))) throw stale();
  if (!version && entries.size)
    await persist(
      db,
      [...entries.values()].map(item => item.name),
      user
    );
}

export function saveSites(data: z.infer<typeof catalogSchema>, user: number) {
  return prisma.$transaction(async db => {
    await validateMarkets(
      db,
      data.sites.map(row => row.marketplace),
      user
    );
    return saveCatalog(data, user, db);
  });
}

export function saveSupplier(id: number, data: z.infer<typeof mappingSchema>, user: number) {
  return prisma.$transaction(async db => {
    await validateMarkets(
      db,
      [...data.links, ...data.sites].map(row => row.marketplace),
      user
    );
    return saveMapping(id, data, user, db);
  });
}
