// SalesDrive принимает и отдаёт даты как "YYYY-MM-DD HH:mm:ss" в часовом поясе аккаунта.

function partsInZone(date: Date, timeZone: string) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  });
  const p = Object.fromEntries(fmt.formatToParts(date).map(x => [x.type, x.value]));
  return p as Record<'year' | 'month' | 'day' | 'hour' | 'minute' | 'second', string>;
}

/** Date -> "2025-08-25 14:30:00" в часовом поясе CRM */
export function toCrmTime(date: Date, timeZone: string): string {
  const p = partsInZone(date, timeZone);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

/** "2025-08-25 14:30:00" (время CRM) -> Date. Возвращает null для пустых/битых значений. */
export function fromCrmTime(value: unknown, timeZone: string): Date | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const [, y, mo, d, h, mi, s] = m;
  // Сначала трактуем как UTC, потом вычитаем смещение пояса на этот момент
  const asUtc = Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!, +(s ?? 0));
  const p = partsInZone(new Date(asUtc), timeZone);
  const zoneAsUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  const offset = zoneAsUtc - asUtc;
  return new Date(asUtc - offset);
}
