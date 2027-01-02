import { validateReplacement } from './ttn-replacement';
import { decryptJson, decryptOpt, encrypt, encryptJson } from '@/lib/crypto';
import { invalidateCredentialsCache } from './credentials-gate';
import { prisma } from '@/lib/prisma';
import type { SupplierTtnMode } from '@/generated/prisma/enums';
import { describeSupplierPolicy, policyFromSupplier } from '@/modules/orders/ttn-policy';
import * as ttnPdf from '@/modules/orders/ttn-pdf.service';
import { HttpError } from '@/shared/errors/http-error';
import { syncBalanceAlerts } from './balance-alert';
import { parseAmount } from '@/modules/orders/bas-report';

type SupplierRow = Awaited<ReturnType<typeof prisma.supplier.findUniqueOrThrow>>;

/** Наружу - без секретов, только признаки их наличия */
function present(s: SupplierRow) {
  const { authLogin, authPassword, cookies, apiToken, balanceAlertedAt: _alerted, balanceProbeToken: _probe, balanceProbeAt: _probeAt, ...rest } = s;
  return {
    ...rest,
    hasApiToken: Boolean(apiToken),
    ttnPolicy: describeSupplierPolicy(s),
    hasCredentials: Boolean(authLogin && authPassword),
    hasCookies: Boolean(cookies)
  };
}

async function findOrThrow(id: number) {
  const s = await prisma.supplier.findUnique({ where: { id } });
  if (!s) throw HttpError.notFound('Supplier not found');
  return s;
}

export async function list(query: { status?: boolean; ttnMode?: SupplierTtnMode; search?: string }) {
  const rows = await prisma.supplier.findMany({
    where: {
      status: query.status,
      ttnMode: query.ttnMode,
      ...(query.search && {
        OR: [
          { name: { contains: query.search, mode: 'insensitive' } },
          { crmLabel: { contains: query.search, mode: 'insensitive' } },
          { code: { equals: query.search, mode: 'insensitive' } }
        ]
      })
    },
    orderBy: { id: 'asc' }
  });
  // Списано с баланса за 30 дней - для поставщиков с учётом баланса
  const tracked = rows.filter(r => r.trackBalance).map(r => r.id);
  const charged = tracked.length
    ? await prisma.order.groupBy({
        by: ['supplierId'],
        where: { supplierId: { in: tracked }, supplierCharged: { not: null }, placedAt: { gte: new Date(Date.now() - 30 * 86_400_000) } },
        _sum: { supplierCharged: true },
        _count: { supplierCharged: true }
      })
    : [];
  return rows.map(r => {
    const c = charged.find(x => x.supplierId === r.id);
    return {
      ...present(r),
      charged30d: r.trackBalance ? { amount: c?._sum.supplierCharged ?? 0, orders: c?._count.supplierCharged ?? 0 } : null
    };
  });
}

/** Баланс кабинета: от BAS вне задания или вручную. Учёт должен быть включён у поставщика */
export async function setBalance(id: number, raw: number | string) {
  const s = await findOrThrow(id);
  if (!s.trackBalance) throw HttpError.conflict('Учёт баланса для этого поставщика выключен (карточка поставщика)');
  const balance = parseAmount(raw);
  if (balance === null) throw HttpError.badRequest(`Не удалось разобрать сумму: ${String(raw)}`);
  const saved = await prisma.supplier.update({ where: { id }, data: { balance, balanceAt: new Date(), balanceProbeToken: null, balanceProbeAt: null } });
  if (saved.balanceAlertThreshold !== null) await syncBalanceAlerts(id);
  return present(saved);
}

export async function getById(id: number) {
  return present(await findOrThrow(id));
}

type SupplierDto = {
  name?: string;
  code?: string | null;
  ttnMode?: SupplierTtnMode;
  ttnFileRequired?: boolean;
  siteUrl?: string | null;
  loginUrl?: string | null;
  skuSuffix?: string | null;
  paymentMode?: 'NONE' | 'BALANCE' | 'REQUISITES';
  paymentNote?: string | null;
  paymentTicketExclusions?: string[];
  trackBalance?: boolean;
  checkCrmBeforeSubmit?: boolean;
  codBalanceRequired?: boolean | null;
  codPaymentCrmIds?: number[];
  balanceFreshMin?: number;
  balanceRetryMin?: number;
  mutedBalanceAlerts?: string[];
  balanceAlertThreshold?: number | null;
  commentVariants?: string[];
  commentRotate?: boolean;
  failStreakLimit?: number | null;
  statusCheckIntervalMin?: number;
  ttnReplacementMode?: 'MANUAL'|'AUTO'|'UNTIL_STATUS';
  ttnStopKeys?: string[];
  ttnStopCrmIds?: number[];
  statusCheckDays?: number;
  ttnCheckIntervalMin?: number;
  ttnWaitHours?: number;
  apiProvider?: string | null;
  apiMonitor?: boolean;
  lookupSupplierId?: number | null;
  status?: boolean;
};

/** «ID в базе товаров» уникален: понятная ошибка вместо ошибки БД */
async function assertLookupIdFree(lookupSupplierId: number | null | undefined, selfId?: number) {
  if (lookupSupplierId == null) return;
  const other = await prisma.supplier.findFirst({ where: { lookupSupplierId, ...(selfId && { id: { not: selfId } }) }, select: { name: true } });
  if (other) throw HttpError.conflict(`ID ${lookupSupplierId} в базе товаров уже указан у поставщика «${other.name}»`);
}

/**
 * Сменили «ID в базе товаров»: задания, где поставщик по базе не определился (ID не был сопоставлен)
 * или ждут выбора поставщика, проверяются по базе заново (таймер проверки подхватит).
 * Решение «от поставщика / со склада» (fulfillment) не сбрасывается; назначенные вручную не трогаем.
 */
async function recheckForLookupIds(ids: number[]) {
  if (!ids.length) return;
  await prisma.order.updateMany({
    where: {
      supplierManual: false,
      stockCheckedAt: { not: null },
      items: { some: { baseSupplierId: { in: ids } } },
      OR: [{ taskStatus: 'NEW', supplierId: null }, { taskStatus: 'AWAITING_DECISION', decisionReasons: { has: 'SUPPLIER_CHOICE' } }]
    },
    data: { stockCheckedAt: null, stockCheckAttempts: 0, stockCheckNextAt: null, stockCheckError: null }
  });
}

function validateCod(dto: SupplierDto, before?: SupplierRow) {
  const rule = dto.codBalanceRequired === undefined ? before?.codBalanceRequired : dto.codBalanceRequired;
  if (rule != null && !(dto.codPaymentCrmIds ?? before?.codPaymentCrmIds)?.length) {
    throw HttpError.badRequest('Выберите в SalesDrive способы оплаты для наложенного платежа');
  }
}

export async function create(dto: SupplierDto & { name: string }) {
  validateCod(dto);
  await assertLookupIdFree(dto.lookupSupplierId);
  const created = await prisma.supplier.create({ data: dto });
  if (created.lookupSupplierId) await recheckForLookupIds([created.lookupSupplierId]);
  return present(created);
}

export async function update(id: number, dto: SupplierDto) {
  const before = await findOrThrow(id);
  validateCod(dto, before);
  await validateReplacement(id,dto);
  await assertLookupIdFree(dto.lookupSupplierId, id);
  const gateChanged = (dto.trackBalance !== undefined && dto.trackBalance !== before.trackBalance)
    || (dto.paymentMode !== undefined && dto.paymentMode !== before.paymentMode);
  const updated = await prisma.supplier.update({ where: { id }, data: {
    ...dto, ...(gateChanged && {balanceProbeToken: null, balanceProbeAt: null}),
    ...(dto.trackBalance === false && before.trackBalance && {balanceAt: null})
  } });
  if (updated.balanceAlertThreshold !== null || updated.balanceAlertedAt !== null) await syncBalanceAlerts(id);
  if (updated.lookupSupplierId !== before.lookupSupplierId) {
    await recheckForLookupIds([before.lookupSupplierId, updated.lookupSupplierId].filter((v): v is number => v !== null));
  }
  // Включили мониторинг через API: ТТН теперь ищет API - ждём её ttnWaitHours (раньше без шаблона ждали TTN_TIMEOUT_MIN)
  if (updated.apiMonitor && !before.apiMonitor) {
    await prisma.$executeRaw`
      UPDATE orders SET ttn_deadline = GREATEST(ttn_deadline, placed_at + make_interval(hours => ${updated.ttnWaitHours}))
       WHERE supplier_id = ${id} AND task_status = 'WAITING_TTN'::task_status AND placed_at IS NOT NULL`;
  }
  // Поменяли режим ТТН - применяем к заданиям поставщика, которые ещё в очереди
  if (updated.ttnMode !== before.ttnMode || updated.ttnFileRequired !== before.ttnFileRequired) {
    // При BOTH режим задания зависит от наличия ТТН в заявке - считаем отдельно для заданий с ТТН и без
    for (const hasTtn of [false, true]) {
      const policy = policyFromSupplier(updated, hasTtn);
      const queued = await prisma.order.findMany({
        where: { supplierId: id, taskStatus: 'NEW', deliveryNumber: hasTtn ? { not: null } : null },
        select: { id: true }
      });
      // Атомарно: только те, что всё ещё в очереди
      await prisma.order.updateMany({ where: { id: { in: queued.map(o => o.id) }, taskStatus: 'NEW' }, data: policy });
      if (policy.ttnFileRequired) for (const o of queued) await ttnPdf.schedule(o.id);
    }
  }
  return present(updated);
}

/** Токен API поставщика (null - удалить); при удалении мониторинг через API выключается */
export async function setApiToken(id: number, token: string | null) {
  await findOrThrow(id);
  return present(
    await prisma.supplier.update({
      where: { id },
      data: token ? { apiToken: encrypt(token), apiLastError: null, apiLastErrorAt: null } : { apiToken: null, apiMonitor: false }
    })
  );
}

/** Логин/пароль кабинета поставщика - шифруются AES-256-GCM. Смена пароля сбрасывает cookies. */
export async function setCredentials(id: number, dto: { login: string; password: string }) {
  await findOrThrow(id);
  // Задания, ждавшие доступов, выдаются сразу, без ожидания кэша
  invalidateCredentialsCache();
  return present(
    await prisma.supplier.update({
      where: { id },
      data: {
        authLogin: encrypt(dto.login),
        authPassword: encrypt(dto.password),
        cookies: null,
        cookiesUpdatedAt: null
      }
    })
  );
}

export async function clearCredentials(id: number) {
  await findOrThrow(id);
  invalidateCredentialsCache();
  return present(
    await prisma.supplier.update({
      where: { id },
      data: { authLogin: null, authPassword: null, cookies: null, cookiesUpdatedAt: null }
    })
  );
}

/** Расшифрованные доступы - для BAS (авторизация в кабинете поставщика) */
export async function getCredentials(id: number) {
  const s = await findOrThrow(id);
  return {
    supplierId: s.id,
    loginUrl: s.loginUrl,
    login: decryptOpt(s.authLogin),
    password: decryptOpt(s.authPassword),
    cookies: decryptJson(s.cookies),
    cookiesUpdatedAt: s.cookiesUpdatedAt
  };
}

/** BAS сохраняет cookies после успешной авторизации */
export async function setCookies(id: number, cookies: unknown) {
  await findOrThrow(id);
  await prisma.supplier.update({
    where: { id },
    data: { cookies: encryptJson(cookies), cookiesUpdatedAt: new Date() }
  });
  return { ok: true, cookiesUpdatedAt: new Date() };
}

/** Cookies протухли - BAS сбрасывает их и логинится паролем */
export async function clearCookies(id: number) {
  await findOrThrow(id);
  await prisma.supplier.update({ where: { id }, data: { cookies: null, cookiesUpdatedAt: null } });
}
