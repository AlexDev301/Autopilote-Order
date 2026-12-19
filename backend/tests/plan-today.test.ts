import { describe, expect, it } from 'vitest';

const { todayKyiv } = await import('@/modules/templates/plan.service');
const { unknownSources } = await import('@/modules/templates/templates.meta');

describe('Переменные date.today и телефон для адресов', () => {
  it('дата по Киеву, ГГГГ-ММ-ДД (полночь по UTC и по Киеву различаются)', () => {
    // 23:30 UTC 18.12 = 01:30 по Киеву 19.12
    expect(todayKyiv(new Date('2026-12-18T23:30:00Z'))).toBe('2026-12-19');
    expect(todayKyiv(new Date('2026-12-18T10:00:00Z'))).toBe('2026-12-18');
  });
  it('завтра и вчера: через конец месяца и года', () => {
    expect(todayKyiv(new Date('2026-12-31T22:30:00Z'), 1)).toBe('2027-01-02');
    expect(todayKyiv(new Date('2026-12-31T21:30:00Z'), 1)).toBe('2027-01-01');
    expect(todayKyiv(new Date('2026-12-31T10:00:00Z'), 1)).toBe('2027-01-01');
    expect(todayKyiv(new Date('2026-03-01T10:00:00Z'), -1)).toBe('2026-02-28');
  });
  it('переменные известны схеме (можно в urlPattern)', () => {
    const url =
      'https://account.opt-drop.com/orders?filter={%22created_at%22:[%22{{date.today}}%22,%22{{date.today}}%22],%22phone%22:%22{{recipient.phoneLocal}}%22}';
    expect(unknownSources(url, '{{recipient.phoneIntl}}')).toEqual([]);
  });
});
