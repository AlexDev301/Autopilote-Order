import dayjs, { type Dayjs } from 'dayjs';

/** Период аналитики: день, неделя (с понедельника), месяц или свой диапазон */
export type PeriodKind = 'day' | 'week' | 'month' | 'custom';

export interface Period {
  kind: PeriodKind;
  /** Начало (включительно) и конец (не включительно) в часовом поясе браузера */
  from: Dayjs;
  to: Dayjs;
}

/** Часовой пояс оператора: дни в отчёте считаются по нему */
export const browserTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Kyiv';

function startOf(kind: Exclude<PeriodKind, 'custom'>, d: Dayjs): Dayjs {
  if (kind === 'day') return d.startOf('day');
  // Неделя с понедельника, независимо от локали dayjs
  if (kind === 'week') return d.subtract((d.day() + 6) % 7, 'day').startOf('day');
  return d.startOf('month');
}

/** Период, в который попадает дата anchor */
export function periodOf(kind: PeriodKind, anchor: Dayjs, custom?: [Dayjs, Dayjs]): Period {
  if (kind === 'custom' && custom)
    return { kind, from: custom[0].startOf('day'), to: custom[1].add(1, 'day').startOf('day') };
  const k = kind === 'custom' ? 'day' : kind;
  const from = startOf(k, anchor);
  return { kind: k, from, to: from.add(1, k) };
}

/** Соседний период: -1 - предыдущий, 1 - следующий */
export function shift(p: Period, dir: -1 | 1): Period {
  if (p.kind === 'custom') {
    const days = p.to.diff(p.from, 'day');
    return { ...p, from: p.from.add(dir * days, 'day'), to: p.to.add(dir * days, 'day') };
  }
  return periodOf(p.kind, p.from.add(dir, p.kind));
}

const MONTHS = [
  'январь',
  'февраль',
  'март',
  'апрель',
  'май',
  'июнь',
  'июль',
  'август',
  'сентябрь',
  'октябрь',
  'ноябрь',
  'декабрь'
];

/** Подпись периода: «15.12.2026», «14.12 - 20.12.2026», «декабрь 2026» */
export function periodLabel(p: Period): string {
  const last = p.to.subtract(1, 'day');
  if (p.kind === 'day') return p.from.format('DD.MM.YYYY');
  if (p.kind === 'month') return `${MONTHS[p.from.month()]} ${p.from.year()}`;
  return `${p.from.format('DD.MM')} - ${last.format('DD.MM.YYYY')}`;
}

export const isCurrent = (p: Period) => !dayjs().isBefore(p.from) && dayjs().isBefore(p.to);
