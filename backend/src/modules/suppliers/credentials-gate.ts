import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import * as tickets from '@/modules/tickets/tickets.service';

// Задания поставщика, которому для оформления нужны логин и пароль кабинета, а они не заданы,
// исполнителю не выдаются (ждут в очереди, как у поставщика на паузе). Логин нужен, если в активном
// шаблоне оформления (kind=ORDER) есть шаг с источником credentials.login / credentials.password
// (valueSource или {{credentials.…}} в значении / адресе страницы). Шаблон без входа по логину - не блокирует.
// Доступы задали - задания уходят в работу сами, тикет закрывается.

/**
 * SQL-условие для поставщика с алиасом s: «нужен логин, а его нет». Одно на всех: выдача задания, причина, тикет.
 * Пустые поля в БД хранятся как NULL (зашифрованы при сохранении), '' - на всякий случай.
 */
export const MISSING_CREDENTIALS = Prisma.sql`(
  (COALESCE(s.auth_login, '') = '' OR COALESCE(s.auth_password, '') = '')
  AND EXISTS (
    SELECT 1
      FROM suppliers_templates t
      JOIN suppliers_forms f ON f."supplierTemplateId" = t.id
      JOIN suppliers_forms_selectors fs ON fs."supplierFormId" = f.id
     WHERE t.supplier_id = s.id
       AND t.is_active
       AND t.kind = 'ORDER'::template_kind
       AND (fs.value_source LIKE 'credentials.%' OR fs.value LIKE '%{{credentials.%' OR f.url_pattern LIKE '%{{credentials.%')
  )
)`;

export const NO_CREDENTIALS_REASON =
  'Не заданы логин и пароль кабинета поставщика (шаблон входит по логину): задание ждёт, пока их не укажут в карточке поставщика';

// Список «у кого не хватает доступов» для причины в карточке / списке: короткий кэш, чтобы список заданий
// не делал запрос на каждую строку
const TTL_MS = 10_000;
let cache: { at: number; ids: Set<number> } | null = null;

export async function suppliersMissingCredentials(): Promise<Set<number>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.ids;
  const rows = await prisma.$queryRaw<Array<{ id: number }>>`SELECT s.id FROM supplies s WHERE ${MISSING_CREDENTIALS}`;
  cache = { at: Date.now(), ids: new Set(rows.map(r => r.id)) };
  return cache.ids;
}

/** Сбросить кэш (сохранили доступы или шаблон) */
export function invalidateCredentialsCache() {
  cache = null;
}

const ticketKey = (supplierId: number) => `supplier:${supplierId}:no-credentials`;

/**
 * Тикеты (раз в минуту, watchdog): у поставщика без доступов ждут задания - тикет «укажите логин и пароль»;
 * доступы задали или ждущих заданий нет - тикет закрывается.
 */
export async function alarmMissingCredentials() {
  const rows = await prisma.$queryRaw<Array<{ id: number; name: string | null; waiting: bigint }>>`
    SELECT s.id, s.name, COUNT(o.id) AS waiting
      FROM supplies s
      JOIN orders o ON o.supplier_id = s.id AND o.task_status = 'NEW'::task_status AND o.auto_order = true
     WHERE ${MISSING_CREDENTIALS}
     GROUP BY s.id, s.name`;
  const blocked = new Set<number>();
  for (const r of rows) {
    blocked.add(r.id);
    await tickets.raise({
      title: `Не заданы логин и пароль поставщика «${r.name ?? r.id}» - задания ждут`,
      message:
        `Шаблон оформления этого поставщика входит в кабинет по логину и паролю, а они не заданы. ` +
        `Заданий в очереди: ${r.waiting}. Укажите доступы в карточке поставщика (Поставщики → «Доступы»): ` +
        'задания уйдут исполнителю сами.',
      source: 'BACKEND',
      severity: 'HIGH',
      dedupeKey: ticketKey(r.id)
    });
  }
  // Закрыть тикеты тех, у кого доступы появились (или ждущих заданий больше нет)
  const open = await prisma.ticket.findMany({
    where: { status: { in: ['OPEN', 'PROCESSING'] }, dedupeKey: { startsWith: 'supplier:', endsWith: ':no-credentials' } },
    select: { dedupeKey: true }
  });
  for (const t of open) {
    const id = Number(t.dedupeKey!.split(':')[1]);
    if (!blocked.has(id)) await tickets.resolveByKey(t.dedupeKey!);
  }
  return rows.length;
}
