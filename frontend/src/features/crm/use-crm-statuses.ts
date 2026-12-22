import { useQuery } from '@tanstack/react-query';

import { qk } from '@/api/query-keys';
import { settingsApi } from '@/api/services';
import type { Settings } from '@/api/types';

/** В справочнике несколько записей могут ссылаться на один ID. Для Select это один вариант. */
export function crmStatusOptions({ crmStatuses }: Pick<Settings, 'crmStatuses'>) {
  const namesById = new Map<string, Set<string>>();
  for (const { id, name } of crmStatuses.items) {
    if (id == null) continue;
    const value = String(id);
    const names = namesById.get(value) ?? new Set<string>();
    names.add(name);
    namesById.set(value, names);
  }

  return Array.from(namesById, ([value, names]) => ({
    value,
    label: `${[...names].join(' / ')} (ID ${value})`
  }));
}

/** Статусы заявки CRM из настроек для выпадающих списков */
export function useCrmStatuses() {
  return useQuery({
    queryKey: qk.settings.all,
    queryFn: settingsApi.get,
    select: crmStatusOptions
  });
}
