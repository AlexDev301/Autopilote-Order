import { useQuery } from '@tanstack/react-query';

import { qk } from '@/api/query-keys';
import { settingsApi } from '@/api/services';

/** Статусы заявки CRM - из настроек (импорт справочников CRM), для выпадающих списков */
export function useCrmStatuses() {
  return useQuery({
    queryKey: qk.settings.all,
    queryFn: settingsApi.get,
    select: s =>
      s.crmStatuses.items
        .filter(i => i.id !== null)
        .map(i => ({ value: String(i.id), label: `${i.name} (ID ${i.id})` }))
  });
}
