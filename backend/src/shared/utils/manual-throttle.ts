import { env } from '@/config/env';
import { HttpError } from '@/shared/errors/http-error';

// Ручные действия, которые тратят лимит SalesDrive (синхронизация, очередь записи, проверка отказов):
// не чаще раза в MANUAL_ACTION_MIN_INTERVAL_SEC. Метка в памяти процесса - для одного инстанса достаточно.
const last = new Map<string, number>();

/** Бросает 429 (с retryAfter в секундах), если действие запускали недавно */
export function assertManualAllowed(action: string) {
  const intervalMs = env.MANUAL_ACTION_MIN_INTERVAL_SEC * 1000;
  const now = Date.now();
  const prev = last.get(action) ?? 0;
  if (now - prev < intervalMs) {
    const retryAfter = Math.ceil((intervalMs - (now - prev)) / 1000);
    throw HttpError.tooManyRequests(`Слишком часто: повторите через ${retryAfter} с`, { retryAfter });
  }
  last.set(action, now);
}
