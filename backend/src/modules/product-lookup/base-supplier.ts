import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';

import type { BaseProduct } from './product-lookup.client';

// Поставщик товара - только из базы товаров (supplier_id). Поле CRM «Постачальник» не используется.
// Сопоставление: supplies.lookup_supplier_id («ID в базе товаров» в карточке поставщика).
//   все товары у одного поставщика          -> он назначается заданию;
//   товары у разных поставщиков             -> задание ждёт решения оператора (SUPPLIER_CHOICE);
//   у товара нет поставщика / не сопоставлен -> поставщик не назначен, тикет (назначить вручную или сопоставить).

type Db = Prisma.TransactionClient | typeof prisma;

/** supplier_id товара из результата поиска: найден - его; несколько кандидатов - если у всех один поставщик */
export function baseSupplierOf(match: { status: string; product: BaseProduct | null; candidates: BaseProduct[] }): number | null {
  if (match.product) return match.product.supplierId;
  if (match.status === 'AMBIGUOUS' && match.candidates.length) {
    const ids = new Set(match.candidates.map(c => c.supplierId));
    if (ids.size === 1) return [...ids][0] ?? null;
  }
  return null;
}

export type SupplierGroup = { supplierId: number; name: string; items: string[] };
export type BaseSupplierDecision =
  | { kind: 'ONE'; supplierId: number; name: string }
  | { kind: 'MANY'; groups: SupplierGroup[] }
  | { kind: 'NONE'; issue: string; unmapped: number[] };

/** Решить, какой поставщик у задания по товарам из базы */
export async function decide(items: Array<{ name: string; baseSupplierId: number | null }>, db: Db = prisma): Promise<BaseSupplierDecision> {
  if (!items.length) return { kind: 'NONE', issue: 'В заявке нет товаров', unmapped: [] };
  const ids = [...new Set(items.map(i => i.baseSupplierId).filter((x): x is number => x !== null))];
  const suppliers = ids.length
    ? await db.supplier.findMany({ where: { lookupSupplierId: { in: ids } }, select: { id: true, name: true, code: true, lookupSupplierId: true } })
    : [];
  const byBase = new Map(suppliers.map(s => [s.lookupSupplierId!, s]));

  const noSupplier = items.filter(i => i.baseSupplierId === null).map(i => i.name);
  const unmapped = ids.filter(id => !byBase.has(id));
  if (noSupplier.length || unmapped.length) {
    const parts = [
      noSupplier.length && `нет в базе товаров или не указан поставщик: ${noSupplier.join(', ')}`,
      unmapped.length &&
        `поставщик из базы не сопоставлен (ID ${unmapped.join(', ')}): ${items
          .filter(i => i.baseSupplierId !== null && unmapped.includes(i.baseSupplierId))
          .map(i => i.name)
          .join(', ')}`
    ].filter(Boolean);
    return { kind: 'NONE', issue: `Не удалось определить поставщика по базе товаров: ${parts.join('; ')}`, unmapped };
  }

  const groups = new Map<number, SupplierGroup>();
  for (const i of items) {
    const s = byBase.get(i.baseSupplierId!)!;
    const g = groups.get(s.id) ?? { supplierId: s.id, name: s.name ?? s.code ?? `#${s.id}`, items: [] };
    g.items.push(i.name);
    groups.set(s.id, g);
  }
  if (groups.size === 1) {
    const g = [...groups.values()][0]!;
    return { kind: 'ONE', supplierId: g.supplierId, name: g.name };
  }
  return { kind: 'MANY', groups: [...groups.values()] };
}

/** Кандидаты для выбора оператором (карточка задания, бот): поставщики товаров заявки по базе */
export async function candidatesFor(orderId: number, db: Db = prisma): Promise<SupplierGroup[]> {
  const items = await db.orderItem.findMany({
    where: { orderId },
    select: { name: true, baseSupplierId: true, product: { select: { name: true } } },
    orderBy: { id: 'asc' }
  });
  const d = await decide(items.map(i => ({ name: i.name ?? i.product.name ?? 'товар', baseSupplierId: i.baseSupplierId })), db);
  if (d.kind === 'MANY') return d.groups;
  if (d.kind === 'ONE') return [{ supplierId: d.supplierId, name: d.name, items: items.map(i => i.name ?? i.product.name ?? 'товар') }];
  return [];
}
