import { useMutation, useQueryClient } from '@tanstack/react-query';

import { qk } from '@/api/query-keys';
import { settingsApi } from '@/api/services';
import type { SettingsPatch } from '@/api/types';

/** Сохранить часть настроек (PATCH /settings) и перечитать их */
export function useSaveSettings(successMessage: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: SettingsPatch) => settingsApi.update(patch),
    // Перечитываем с сервера, а не кладём ответ PATCH в кэш: формат ответа мутации
    // не обязан совпадать с GET (из-за этого раньше падала страница). Ключ ['settings'] сбросит и чек-лист
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: qk.settings.all }),
        queryClient.invalidateQueries({ queryKey: qk.crm.all })
      ]),
    meta: { successMessage }
  });
}
