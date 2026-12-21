import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { publishTicket } from '@/modules/tickets/tickets.service';
import { BUSY, FRESH } from './balance-gate';

type Change = {
  id: number;
  name: string | null;
  balance: Prisma.Decimal | null;
  threshold: Prisma.Decimal | null;
  alerted: boolean;
};

// Keep the episode independent of the ticket status. Manually closing a ticket
// must not cause a new notification while the balance is still low.
export async function syncBalanceAlerts(id?: number) {
  try {
    const created = await prisma.$transaction(async tx => {
      const changes = await tx.$queryRaw<Change[]>`
        SELECT s.id, s.name, s.balance, s.balance_alert_threshold AS threshold,
               (s.balance_alerted_at IS NOT NULL) AS alerted
        FROM supplies s
        WHERE ${id === undefined ? Prisma.empty : Prisma.sql`s.id = ${id} AND`} (
          (s.balance_alerted_at IS NOT NULL AND (NOT s.track_balance OR s.balance_alert_threshold IS NULL OR 'threshold' = ANY(s.muted_balance_alerts)))
          OR (s.track_balance AND s.balance_alert_threshold IS NOT NULL AND NOT ('threshold' = ANY(s.muted_balance_alerts))
              AND ${FRESH} AND NOT ${BUSY}
              AND (s.balance <= s.balance_alert_threshold) <> (s.balance_alerted_at IS NOT NULL))
        )
        ORDER BY s.id FOR NO KEY UPDATE OF s`;
      const notify = [];
      for (const s of changes) {
        const dedupeKey = `supplier:${s.id}:low-balance`;
        const open = { dedupeKey, status: { in: ['OPEN', 'PROCESSING'] } } satisfies Prisma.TicketWhereInput;
        if (s.alerted) {
          await tx.ticket.updateMany({ where: open, data: { status: 'CLOSE', resolvedAt: new Date() } });
        } else if (s.balance !== null && s.threshold !== null && !(await tx.ticket.findFirst({ where: open, select: { id: true } }))) {
          const ticket = await tx.ticket.create({
            data: {
              dedupeKey,
              source: 'BACKEND',
              severity: 'HIGH',
              title: `Низкий баланс · ${s.name || 'Поставщик #' + s.id}`.slice(0, 250),
              massage: `Остаток ${s.balance.toFixed(2)} грн. Порог предупреждения ${s.threshold.toFixed(2)} грн. Пополните баланс поставщика.`
            }
          });
          notify.push(ticket);
        }
        await tx.supplier.update({ where: { id: s.id }, data: { balanceAlertedAt: s.alerted ? null : new Date() } });
      }
      return notify;
    });
    for (const ticket of created) publishTicket(ticket);
  } catch (err) {
    // This is separate from order placement. The watchdog retries on the next tick.
    console.error('[balance-alert] failed to sync', id, err);
  }
}
