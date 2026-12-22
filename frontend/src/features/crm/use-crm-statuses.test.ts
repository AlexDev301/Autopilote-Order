import { describe, expect, it } from 'vitest';

import type { CrmStatusItem } from '@/api/types';

import { crmStatusOptions } from './use-crm-statuses';

describe('crmStatusOptions', () => {
  it('показывает один вариант на ID, сохраняя названия, порядок и исходные роли', () => {
    const items: CrmStatusItem[] = [
      { id: 6, name: 'Принят', roles: ['ON_PLACED'] },
      { id: 3, name: 'Новый', roles: [] },
      { id: 6, name: 'Обработан', roles: ['ON_TTN'] },
      { id: 6, name: 'Принят', roles: [] }
    ];
    const original = structuredClone(items);
    expect(crmStatusOptions({ crmStatuses: { items } })).toEqual([
      { value: '6', label: 'Принят / Обработан (ID 6)' },
      { value: '3', label: 'Новый (ID 3)' }
    ]);
    expect(items).toEqual(original);
  });

  it('пропускает незаданные ID, различает одинаковые названия с разными ID', () => {
    const items = [null, 6, null, 16].map(id => ({ id, name: 'Заказ', roles: [] }));
    expect(crmStatusOptions({ crmStatuses: { items } })).toEqual([
      { value: '6', label: 'Заказ (ID 6)' },
      { value: '16', label: 'Заказ (ID 16)' }
    ]);
    expect(crmStatusOptions({ crmStatuses: { items: [] } })).toEqual([]);
  });
});
