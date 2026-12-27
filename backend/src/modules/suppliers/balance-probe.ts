import { randomUUID } from 'node:crypto';
import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { HttpError } from '@/shared/errors/http-error';
import { parseAmount } from '@/modules/orders/bas-report';
import { syncBalanceAlerts } from './balance-alert';
import { MISSING_CREDENTIALS } from './credentials-gate';
import { BUSY, COST, NEEDS_PROBE, PROBED, REQUIRES_BALANCE, NOW, QUEUED, TRACKED, WAIT_FOR_FUNDS } from './balance-gate';

const ALERT_ENABLED = Prisma.sql`s.status AND s.track_balance AND s.balance_alert_threshold IS NOT NULL`;

// Only a dedicated, explicitly marked profile form. Never send product, checkout,
// success or TTN steps to a runner that is just polling for a top-up.
export async function claimProbe(apiKeyId: number, supplierId?: number) {
  const token = randomUUID();
  const rows = await prisma.$queryRaw<{ id: number; name: string | null }[]>`
    WITH candidate AS (
      SELECT s.id FROM supplies s
      WHERE s.track_balance AND s.paused_at IS NULL AND NOT ${BUSY}
        -- A live probe keeps its two-minute lease independently of the polling schedule.
        AND (s.balance_probe_token IS NULL OR s.balance_probe_at IS NULL OR s.balance_probe_at <= ${NOW} - interval '2 minutes')
        AND (
          (${TRACKED}
            AND (s.balance_probe_at IS NULL OR s.balance_probe_at <= ${NOW} - make_interval(mins => s.balance_retry_min))
            AND (s.balance_at IS NULL OR s.balance_at <= ${NOW} - make_interval(mins => s.balance_retry_min))
            AND EXISTS (SELECT 1 FROM orders WHERE orders.supplier_id = s.id AND ${QUEUED} AND ${COST} IS NOT NULL AND ${WAIT_FOR_FUNDS}))
          -- Заявку можно было бы выдать по сохранённой сумме. Перед выдачей нужна
          -- отдельная сверка, не ждём интервала пополнения. Неудачные чтения ограничены.
          OR (${TRACKED}
            AND (s.balance_probe_at IS NULL OR s.balance_at >= s.balance_probe_at
              OR s.balance_probe_at <= ${NOW} - make_interval(mins => s.balance_retry_min))
            AND NOT ${PROBED}
            AND EXISTS (SELECT 1 FROM orders WHERE orders.supplier_id = s.id AND ${QUEUED}
              AND s.balance >= ${COST} AND ${REQUIRES_BALANCE} AND ${NEEDS_PROBE}))
          OR (${ALERT_ENABLED} AND NOT ${MISSING_CREDENTIALS}
            AND (s.balance_probe_at IS NULL OR s.balance_probe_at <= ${NOW} - make_interval(mins => s.balance_fresh_min))
            AND (s.balance_at IS NULL OR s.balance_at <= ${NOW} - make_interval(mins => s.balance_fresh_min)))
        )
        AND EXISTS (SELECT 1 FROM suppliers_templates t JOIN suppliers_forms f ON f."supplierTemplateId"=t.id
          JOIN suppliers_forms_selectors fs ON fs."supplierFormId"=f.id
          WHERE t.supplier_id=s.id AND t.is_active AND t.kind='ORDER' AND f.page_type='OTHER'
            AND fs.action='READ' AND fs.options->>'var'='balance' AND fs.options->>'optionalBalancePage'='true')
        ${supplierId ? Prisma.sql`AND s.id=${supplierId}` : Prisma.empty}
      ORDER BY s.balance_probe_at NULLS FIRST,s.id LIMIT 1 FOR UPDATE OF s SKIP LOCKED
    )
    UPDATE supplies SET balance_probe_at=${NOW}, balance_probe_token=${apiKeyId + ':' + token}
      WHERE id IN (SELECT id FROM candidate) RETURNING id,name`;
  const supplier = rows[0];
  if (!supplier) return null;
  const templates = await prisma.supplierTemplate.findMany({
    where: { supplierId: supplier.id, kind: 'ORDER', isActive: true },
    orderBy: { id: 'desc' },
    select: {
      searchStartUrl: true,
      popups: true,
      supplierForms: {
        where: { pageType: { in: ['LOGIN', 'OTHER'] } },
        orderBy: { sortOrder: 'asc' },
        include: { supplierFormSelector: { orderBy: { sortOrder: 'asc' } } }
      }
    }
  });
  for (const t of templates) {
    const login = t.supplierForms.find(f => f.pageType === 'LOGIN');
    const profile = t.supplierForms.find(f => {
      const last = f.supplierFormSelector.at(-1);
      const opts = last?.options as Record<string, unknown> | null;
      return (
        f.pageType === 'OTHER' &&
        last?.action === 'READ' &&
        opts?.optionalBalancePage === true &&
        opts.var === 'balance' &&
        f.supplierFormSelector.every(s => !s.parentId && !s.required && (s === last || s.action === 'CLICK'))
      );
    });
    if (!profile?.urlPattern || !/^https:\/\//i.test(profile.urlPattern) || profile.urlPattern.includes('{{')) continue;
    const entry = login?.urlPattern || t.searchStartUrl || profile.urlPattern;
    if (
      !URL.canParse(entry) ||
      !URL.canParse(profile.urlPattern) ||
      new URL(entry).origin !== new URL(profile.urlPattern).origin ||
      entry.includes('{{')
    )
      continue;
    if (
      login &&
      !login.supplierFormSelector.every(
        s =>
          !s.parentId &&
          (s.action === 'CLICK' ||
            s.action === 'WAIT_FOR' ||
            (s.action === 'FILL' && ['credentials.login', 'credentials.password'].includes(s.valueSource ?? '')))
      )
    )
      continue;
    const pages = (login ? [login, profile] : [profile]).map(f => ({
      name: f.name,
      pageType: f.pageType,
      url: f === login ? entry : profile.urlPattern,
      steps: f.supplierFormSelector.map(s => ({ ...s, screenshot: 'NONE', value: null }))
    }));
    return { supplierId: supplier.id, token, plan: { kind: 'BALANCE', supplier, pages, popups: t.popups } };
  }
  return null;
}

export async function reportProbe(apiKeyId: number, id: number, token: string, raw: string) {
  const amount = parseAmount(raw);
  if (amount === null || Math.abs(amount) >= 1e12 || !/^-?\s*(?:\d{1,3}(?:\s\d{3})+|\d+)(?:[.,]\d{1,2})?\s*(?:грн\.?|₴)?$/iu.test(raw)) {
    throw HttpError.badRequest('Некорректный баланс');
  }
  const changed = await prisma.$executeRaw`
    UPDATE supplies s SET balance=${amount},balance_at=${NOW},balance_probe_token=NULL
      WHERE s.id=${id} AND ((${TRACKED}) OR (${ALERT_ENABLED})) AND NOT ${BUSY} AND s.paused_at IS NULL
        AND s.balance_probe_token=${apiKeyId + ':' + token} AND s.balance_probe_at > ${NOW} - interval '2 minutes'`;
  if (!changed) throw HttpError.conflict('Проверка устарела или баланс уже обновился');
  await syncBalanceAlerts(id);
  return { ok: true };
}
