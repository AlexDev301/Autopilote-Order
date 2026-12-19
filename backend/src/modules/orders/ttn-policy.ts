import type { Prisma } from '@/generated/prisma/client';
import type { SupplierTtnMode, TtnMode } from '@/generated/prisma/enums';
import { prisma } from '@/lib/prisma';

export type TtnPolicy = { ttnMode: TtnMode | null; ttnFileRequired: boolean };
type SupplierPolicy = { ttnMode: SupplierTtnMode; ttnFileRequired: boolean };

/**
 * Режим ТТН поставщика -> режим ТТН задания.
 * BOTH - поставщик принимает оба варианта; вариант для задания выбирается по тому, есть ли ТТН в заявке:
 * есть ТТН (hasTtn) - отправка по нашей ТТН (с PDF, если он нужен поставщику), нет ТТН - ТТН создаёт поставщик.
 * Файл имеет смысл только при отправке по нашей ТТН.
 */
export function policyFromSupplier(s: SupplierPolicy | null, hasTtn = false): TtnPolicy {
  if (!s) return { ttnMode: null, ttnFileRequired: false };
  const ttnMode: TtnMode = s.ttnMode === 'BOTH' ? (hasTtn ? 'OWN_TTN' : 'SUPPLIER_TTN') : s.ttnMode;
  return { ttnMode, ttnFileRequired: ttnMode === 'OWN_TTN' && s.ttnFileRequired };
}

export async function policyForSupplierId(
  supplierId: number | null | undefined,
  db: Prisma.TransactionClient | typeof prisma = prisma,
  hasTtn = false
): Promise<TtnPolicy> {
  if (!supplierId) return policyFromSupplier(null);
  const s = await db.supplier.findUnique({ where: { id: supplierId }, select: { ttnMode: true, ttnFileRequired: true } });
  return policyFromSupplier(s, hasTtn);
}

/** Режим задания зависит от наличия ТТН (поставщик принимает оба варианта) */
export async function dependsOnTtn(supplierId: number | null | undefined, db: Prisma.TransactionClient | typeof prisma = prisma) {
  if (!supplierId) return false;
  const s = await db.supplier.findUnique({ where: { id: supplierId }, select: { ttnMode: true } });
  return s?.ttnMode === 'BOTH';
}

export const TTN_MODE_LABEL: Record<TtnMode, string> = {
  OWN_TTN: 'по нашей ТТН',
  SUPPLIER_TTN: 'ТТН создаёт поставщик'
};

/** Режим ТТН задания - словами */
export function describePolicy(p: TtnPolicy) {
  if (!p.ttnMode) return '-';
  if (p.ttnMode === 'SUPPLIER_TTN') return TTN_MODE_LABEL.SUPPLIER_TTN;
  return `${TTN_MODE_LABEL.OWN_TTN} (${p.ttnFileRequired ? 'номер + PDF' : 'только номер'})`;
}

/** Что принимает поставщик - словами */
export function describeSupplierPolicy(s: SupplierPolicy) {
  const own = `${TTN_MODE_LABEL.OWN_TTN} (${s.ttnFileRequired ? 'номер + PDF' : 'только номер'})`;
  if (s.ttnMode === 'SUPPLIER_TTN') return TTN_MODE_LABEL.SUPPLIER_TTN;
  if (s.ttnMode === 'OWN_TTN') return own;
  return `оба варианта: ${own} (есть ТТН в заявке) или ТТН поставщика (ТТН нет)`;
}
