import type { CrmSite } from '@/api/services';

export const catalogKey = ['crm', 'sites'] as const;
export const keyOf = (value: string) => value.trim().replace(/\s+/gu, ' ').toLowerCase();

export function marketNames(values: string[]) {
  const names = new Map<string, string>();
  for (const value of ['Prom', 'Rozetka', ...values]) {
    const key = keyOf(value);
    if (key && !names.has(key)) names.set(key, value.trim());
  }
  return [...names.values()];
}

// Идентичные названия допускаются для разных ID. Ручное название связываем
// только с единственным вариантом, если у него ещё нет ID.
export function mergeSites(current: CrmSite[], imported: CrmSite[]) {
  const byId = new Map(imported.map(row => [row.id, row]));
  const byName = new Map<string, CrmSite | null>();
  for (const row of imported) {
    const key = keyOf(row.name);
    byName.set(key, byName.has(key) ? null : row);
  }
  const existing = new Set(current.map(row => row.id));
  const result = current.map(row => {
    const match = row.id ? byId.get(row.id) : byName.get(keyOf(row.name));
    if (!match || (!row.id && existing.has(match.id))) return row.id ? { ...row, active: false } : row;
    byId.delete(match.id);
    return { ...match, marketplace: row.marketplace };
  });
  return [...result, ...byId.values()];
}
