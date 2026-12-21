import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';

/**
 * Деньги и скриншоты из отчётов BAS: списано с баланса поставщика, баланс кабинета,
 * привязка скриншотов к заданию.
 */

/** Сумма с сайта: 1250.5, "1 250,50 грн", "-250.00 ₴", "1.250,50" -> число; не разобрали -> null */
export function parseAmount(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
  if (typeof v !== 'string') return null;
  let s = v.replace(/[\s\u00a0\u202f]/g, '').replace(/[^\d.,-]/g, '');
  if (!/\d/.test(s)) return null;
  const neg = s.startsWith('-');
  s = s.replace(/-/g, '');
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  // Десятичный разделитель - последний из «,» и «.», если после него 1-2 цифры; остальные - разделители тысяч
  const sep = Math.max(lastComma, lastDot);
  if (sep >= 0 && s.length - sep - 1 <= 2) {
    s = s.slice(0, sep).replace(/[.,]/g, '') + '.' + s.slice(sep + 1);
  } else {
    s = s.replace(/[.,]/g, '');
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Math.round((neg ? -n : n) * 100) / 100;
}

// Имена переменных шаблона, которые понимаются как деньги (READ с options.var и report: true)
const CHARGED_VARS = ['charged', 'chargedAmount', 'supplierCharged'];
const BALANCE_VARS = ['balance', 'supplierBalance', 'balanceAfter'];

function firstVar(vars: Record<string, unknown> | undefined, names: string[]) {
  if (!vars) return undefined;
  for (const n of names) if (vars[n] !== undefined && vars[n] !== null && vars[n] !== '') return vars[n];
  return undefined;
}

/** Деньги из отчёта: явные поля charged / balance важнее переменных */
export function moneyFrom(dto: { charged?: unknown; balance?: unknown; vars?: Record<string, unknown> }) {
  const charged = parseAmount(dto.charged ?? firstVar(dto.vars, CHARGED_VARS));
  const balance = parseAmount(dto.balance ?? firstVar(dto.vars, BALANCE_VARS));
  // Списание присылают и со знаком минус («-250.00») - храним модуль
  return { charged: charged === null ? null : Math.abs(charged), balance };
}

/**
 * Записать деньги: в задание (списано, баланс после) и в поставщика (последний баланс),
 * если для поставщика включён учёт баланса.
 */
export async function applyMoney(
  orderId: number,
  supplierId: number | null | undefined,
  money: { charged: number | null; balance: number | null },
  db: Prisma.TransactionClient = prisma,
  invalidateMissingBalance = false
) {
  if (invalidateMissingBalance && supplierId && money.balance === null) {
    await db.supplier.updateMany({where: {id: supplierId, trackBalance: true, paymentMode: 'BALANCE'},
      data: {balanceAt: null, balanceProbeAt: null, balanceProbeToken: null}});
  }
  if (money.charged === null && money.balance === null) return;
  await db.order.update({
    where: { id: orderId },
    data: {
      ...(money.charged !== null && { supplierCharged: money.charged }),
      ...(money.balance !== null && { supplierBalance: money.balance })
    }
  });
  if (money.balance !== null && supplierId) {
    await db.supplier.updateMany({
      where: { id: supplierId, trackBalance: true },
      data: { balance: money.balance, balanceAt: new Date(), balanceProbeToken: null, balanceProbeAt: null }
    });
  }
}

/** Скриншот из отчёта об ошибке (screenshotKey) - привязать к заданию, если файл ещё не привязан */
export async function attachScreenshots(orderId: number, keys: (string | null | undefined)[], phase = 'ERROR') {
  const list = keys.filter((k): k is string => Boolean(k));
  if (!list.length) return;
  await prisma.storedFile.updateMany({
    where: { key: { in: list }, orderId: null },
    data: { orderId, phase }
  });
}
