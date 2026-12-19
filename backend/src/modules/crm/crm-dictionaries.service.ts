import { prisma } from '@/lib/prisma';
import * as sd from './salesdrive/salesdrive.client';
import { CrmRateLimitError } from './salesdrive/salesdrive.rate-limiter';
import * as settings from '@/modules/settings/settings.service';

/**
 * Импорт справочников из SalesDrive, чтобы не вводить вручную:
 *   способы оплаты   GET /api/payment-methods  -> payment_methods (по crmId)
 *   способы доставки GET /api/shipping-methods -> delivery_methods (по crmId)
 *   статусы заявки   GET /api/statuses         -> настройка crmStatuses (роли сохраняются)
 * Каждый справочник - 1 запрос из лимита SalesDrive. Ничего не удаляется: чего нет в CRM - остаётся как было.
 */
export const DICTIONARIES = ['paymentMethods', 'deliveryMethods', 'statuses'] as const;
export type DictionaryName = (typeof DICTIONARIES)[number];

export type ImportCounts = { total: number; created: number; updated: number; unchanged: number };
export type ImportResult = Partial<Record<DictionaryName, ImportCounts | { error: string }>>;

export async function importDictionaries(
  what: readonly DictionaryName[] = DICTIONARIES,
  opts: { manual?: boolean; userId?: number } = {}
): Promise<ImportResult> {
  const result: ImportResult = {};
  for (const name of what) {
    try {
      if (name === 'paymentMethods') result.paymentMethods = await importMethods('payment-methods', opts);
      if (name === 'deliveryMethods') result.deliveryMethods = await importMethods('shipping-methods', opts);
      if (name === 'statuses') result.statuses = await importStatuses(opts);
    } catch (err) {
      // Лимит SalesDrive - дальше тоже не получится, отдаём как есть
      if (err instanceof CrmRateLimitError) throw err;
      result[name] = { error: err instanceof Error ? err.message : String(err) };
    }
  }
  return result;
}

async function importMethods(kind: 'payment-methods' | 'shipping-methods', opts: { manual?: boolean }) {
  const items = await sd.getDictionary(kind, { manual: opts.manual });
  const model = kind === 'payment-methods' ? prisma.paymentMethod : prisma.deliveryMethod;
  const counts: ImportCounts = { total: items.length, created: 0, updated: 0, unchanged: 0 };
  for (const it of items) {
    // Обе модели одинаковы по полям - работаем через общий тип
    const m = model as typeof prisma.paymentMethod;
    const existing = await m.findUnique({ where: { crmId: it.id } });
    if (!existing) {
      await m.create({ data: { crmId: it.id, name: it.name, isActive: it.active ?? true } });
      counts.created++;
    } else if (existing.name !== it.name || (it.active !== undefined && existing.isActive !== it.active)) {
      await m.update({
        where: { crmId: it.id },
        data: { name: it.name, ...(it.active !== undefined && { isActive: it.active }) }
      });
      counts.updated++;
    } else {
      counts.unchanged++;
    }
  }
  return counts;
}

async function importStatuses(opts: { manual?: boolean; userId?: number }) {
  const fromCrm = await sd.getDictionary('statuses', { manual: opts.manual });
  const { items } = await settings.get('crmStatuses');
  const next = items.map(i => ({ ...i, roles: [...i.roles] }));
  const counts: ImportCounts = { total: fromCrm.length, created: 0, updated: 0, unchanged: 0 };
  const norm = (s: string) => s.trim().toLowerCase();

  for (const st of fromCrm) {
    const byId = next.find(i => i.id === st.id);
    if (byId) {
      if (byId.name !== st.name) {
        byId.name = st.name;
        counts.updated++;
      } else counts.unchanged++;
      continue;
    }
    // Статус, заведённый заранее без ID (напр. «Відмова») - проставляем ID по совпадению названия
    const byName = next.find(i => i.id === null && norm(i.name) === norm(st.name));
    if (byName) {
      byName.id = st.id;
      counts.updated++;
      continue;
    }
    next.push({ name: st.name, id: st.id, roles: [] });
    counts.created++;
  }
  if (counts.created || counts.updated) await settings.update('crmStatuses', { items: next }, opts.userId);
  return counts;
}
