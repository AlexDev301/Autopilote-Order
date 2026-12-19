import { useQuery } from '@tanstack/react-query';

import { qk } from '@/api/query-keys';
import { suppliersApi } from '@/api/services';

/** Все поставщики - для фильтров и селектов (список небольшой, кэшируем на минуту) */
export function useSupplierOptions() {
  return useQuery({
    queryKey: qk.suppliers.list(),
    queryFn: () => suppliersApi.list(),
    staleTime: 60_000,
    select: list => list.map(s => ({ value: String(s.id), label: s.code ? `${s.name} (${s.code})` : s.name }))
  });
}
