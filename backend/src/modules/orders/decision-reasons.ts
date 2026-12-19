import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';

/**
 * Почему задание ждёт решения оператора (AWAITING_DECISION). Причин может быть несколько одновременно:
 *   OWN_STOCK  - товар есть на нашем складе (база товаров);
 *   BUYER_RISK - покупатель найден в чёрном списке BlackBox;
 *   SUPPLIER_CHOICE - товары заявки у разных поставщиков (база товаров): оператор выбирает поставщика.
 * Обе проверки работают независимо; задание возвращается в очередь (NEW), только когда причин не осталось
 * или оператор принял решение.
 */
export const DECISION_REASONS = ['OWN_STOCK', 'BUYER_RISK', 'SUPPLIER_CHOICE'] as const;
export type DecisionReason = (typeof DECISION_REASONS)[number];

type Db = Prisma.TransactionClient | typeof prisma;

/**
 * Поставить задание на решение по причине (атомарно, одним UPDATE).
 * Срабатывает только для NEW / AWAITING_DECISION - задание в работе или закрытое не трогаем.
 * Возвращает true, если строка обновлена.
 */
export async function holdForDecision(db: Db, orderId: number, reason: DecisionReason, extra: Prisma.Sql = Prisma.empty): Promise<boolean> {
  const n = await db.$executeRaw`
    UPDATE orders
       SET task_status = 'AWAITING_DECISION'::task_status,
           decision_reasons = CASE WHEN ${reason} = ANY(decision_reasons) THEN decision_reasons
                                   ELSE array_append(decision_reasons, ${reason}) END,
           updated_at = (now() AT TIME ZONE 'UTC')
           ${extra}
     WHERE id = ${orderId} AND task_status IN ('NEW'::task_status, 'AWAITING_DECISION'::task_status)`;
  return n === 1;
}

/**
 * Убрать причину (её проверка устарела - например, изменился состав заявки или телефон).
 * Если задание ждало решения и других причин не осталось - оно возвращается в очередь (NEW).
 */
export async function dropReason(db: Db, orderId: number, reason: DecisionReason): Promise<void> {
  await db.$executeRaw`
    UPDATE orders
       SET decision_reasons = array_remove(decision_reasons, ${reason}),
           task_status = CASE WHEN task_status = 'AWAITING_DECISION'::task_status
                               AND cardinality(array_remove(decision_reasons, ${reason})) = 0
                              THEN 'NEW'::task_status ELSE task_status END,
           updated_at = (now() AT TIME ZONE 'UTC')
     WHERE id = ${orderId} AND ${reason} = ANY(decision_reasons)`;
}

export const reasonTicketKey = (orderId: number, reason: DecisionReason) =>
  reason === 'OWN_STOCK' ? `order:${orderId}:stock` : reason === 'BUYER_RISK' ? `order:${orderId}:buyer` : `order:${orderId}:supplier-choice`;
