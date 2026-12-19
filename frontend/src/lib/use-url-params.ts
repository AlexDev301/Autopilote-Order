import { useCallback } from 'react';
import { useSearchParams } from 'react-router';

/**
 * Фильтры и страница таблицы живут в URL (?taskStatus=FAILED&page=2):
 * ссылку можно отправить коллеге, «назад» в браузере возвращает прежний фильтр,
 * а F5 не сбрасывает выбор.
 */
export function useUrlParams<K extends string>() {
  const [params, setParams] = useSearchParams();

  const get = useCallback((key: K): string | undefined => params.get(key) ?? undefined, [params]);

  /** Обновить несколько параметров; пустые значения удаляются. По умолчанию сбрасывает страницу */
  const set = useCallback(
    (patch: Partial<Record<K, string | number | boolean | null | undefined>>, opts: { resetPage?: boolean } = {}) => {
      setParams(
        prev => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch)) {
            if (v === undefined || v === null || v === '') next.delete(k);
            else next.set(k, String(v));
          }
          if (opts.resetPage !== false && !('page' in patch)) next.delete('page');
          return next;
        },
        { replace: true }
      );
    },
    [setParams]
  );

  const getNumber = useCallback(
    (key: K): number | undefined => {
      const v = params.get(key);
      const n = v ? Number(v) : NaN;
      return Number.isFinite(n) ? n : undefined;
    },
    [params]
  );

  const getBool = useCallback(
    (key: K): boolean | undefined => {
      const v = params.get(key);
      return v === 'true' ? true : v === 'false' ? false : undefined;
    },
    [params]
  );

  return { get, getNumber, getBool, set };
}

export const PAGE_SIZES = [20, 50, 100];
